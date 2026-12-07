// FlousPay v12.0 — app.js
// Application composition root: IndexedDB open + pre-upgrade snapshot -> v11.1 migration -> E2EE lock gate ->
// Finance ledger load -> recurring catchup -> Voice + Bottom Nav + Text Menu + Firebase sync + Service Worker.
import { DEFAULT_QUICK_BUTTONS } from "./constants.js";
import { openDb } from "./db.js";
import { migrateLegacy } from "./migrate.js";
import { kvGet, kvSet, isSyncEnabled } from "./store.js";
import {
  loadLedger, autoFixed, ensureCarryForward, addTransaction, allCategories, todayStr, monthOf,
} from "./finance.js";
import { isUnlocked, isLockEnabled } from "./crypto.js";
import { initLock } from "./lock.js";
import { parseVoiceItems, guessCategory } from "./voice.js";
import { initSync, startSync, syncNow, getSyncStatus } from "./sync.js";

import {
  loadLocales, initLangFromDb, syncI18nContext, t, catName, fmt, esc,
  applyDomI18n, getLangMeta,
} from "./ui/i18n.js";
import { icon } from "./ui/icons.js";
import { toast, wireCommonDialogs } from "./ui/modals.js";
import { wireAccountsHandlers } from "./ui/accounts.js";
import { renderDashboard, wireDashboardHandlers } from "./ui/dashboard.js";
import { renderDebtsTab, wireDebtsHandlers } from "./ui/debts.js";
import { renderFixedTab, wireFixedHandlers } from "./ui/fixed.js";
import { renderGoalsTab, wireGoalsHandlers } from "./ui/goals.js";
import { renderCalendarTab, wireCalendarHandlers } from "./ui/calendar.js";
import { renderSettingsTab, renderCloudPanel, wireSettingsHandlers } from "./ui/settings.js";
import { wireConflictsHandlers, refreshConflictBadge, renderConflictsDialog } from "./ui/conflicts.js";
import { maybeRunOnboarding } from "./ui/onboarding.js";

const $ = (id) => document.getElementById(id);

let ledger = null;
let selectedMonth = monthOf(todayStr());
let autoNotice = "";
let uiPrefs = {};
let activeTab = "b";
let prevNonSettingsTab = "b";
let xgSubTab = "x";

let lastSyncStatus = "idle";
let lastConflictCount = 0;

function renderSyncButton() {
  const btn = $("syn");
  if (!btn) return;
  const hasActiveSync = lastSyncStatus && !["idle", "stopped", "signed-out"].includes(lastSyncStatus);
  const show = hasActiveSync || lastConflictCount > 0;
  btn.hidden = !show;
  if (!show) return;

  const lblKey = {
    ok: "cl_ok",
    syncing: "cl_sy",
    offline: "cl_off",
    error: "cl_err",
    "signed-in": "cl_idle",
    listening: "cl_idle",
    "account-mismatch": "cl_err",
  }[lastSyncStatus] || "cl_paused";

  let stateCls = "st-off";
  if (lastConflictCount > 0 || lastSyncStatus === "account-mismatch") stateCls = "st-warn";
  else if (lastSyncStatus === "error") stateCls = "st-err";
  else if (lastSyncStatus === "syncing") stateCls = "st-sync";
  else if (lastSyncStatus === "ok" || lastSyncStatus === "listening" || lastSyncStatus === "signed-in") stateCls = "st-ok";

  btn.className = `ic syn-btn ${stateCls}`;
  btn.innerHTML =
    `${icon("cloud", "svg-ic", 16)}` +
    `<span class="syn-dot" aria-hidden="true"></span>` +
    `<span>${esc(t(lblKey))}</span>` +
    (lastConflictCount > 0 ? `<span class="syn-conf">${lastConflictCount}</span>` : "");
}

function updateSyncBadge(status) {
  lastSyncStatus = status || "idle";
  renderSyncButton();
}

function updateConflictCount(count) {
  lastConflictCount = Math.max(0, +count || 0);
  renderSyncButton();
}

function switchTab(tabId) {
  if (!tabId) return;
  if (tabId !== "s") prevNonSettingsTab = tabId;
  activeTab = tabId;

  document.querySelectorAll("#tabs button[data-t]").forEach((b) => {
    b.classList.toggle("on", b.dataset.t === tabId);
  });

  const xgBar = $("xgBar");
  if (xgBar) {
    xgBar.hidden = tabId !== "xg";
    xgBar.querySelectorAll("[data-xg]").forEach((b) => b.classList.toggle("on", b.dataset.xg === xgSubTab));
  }

  document.querySelectorAll(".sec").forEach((s) => {
    const on = tabId === "xg" ? s.id === `s-${xgSubTab}` : s.id === `s-${tabId}`;
    s.classList.toggle("on", on);
  });

  if (typeof window !== "undefined" && window.scrollTo) {
    window.scrollTo({ top: 0, behavior: "instant" });
  }
}

async function updateThemeAndEyeUi() {
  document.body.classList.toggle("hide", !!uiPrefs.hide);
  if (uiPrefs.theme) document.documentElement.dataset.theme = uiPrefs.theme;
  else delete document.documentElement.dataset.theme;

  if ($("bEye")) $("bEye").innerHTML = icon(uiPrefs.hide ? "eyeOff" : "eye", "svg-ic", 19);
  if ($("bFabAdd")) $("bFabAdd").innerHTML = icon("plus", "svg-ic", 22);
  if ($("bMic")) $("bMic").innerHTML = icon("mic", "svg-ic", 20);

  const setThemeSel = $("setThemeSel");
  if (setThemeSel) setThemeSel.value = uiPrefs.theme || "auto";
}

const SETTINGS_SECTION_KEYS = {
  detApp: "setApp",
  detAcc: "setAcc",
  detBud: "setBud",
  detSec: "setSec",
  detCld: "setCld",
};

function openSettingsSection(secId) {
  const validId = SETTINGS_SECTION_KEYS[secId] ? secId : "detApp";
  const key = SETTINGS_SECTION_KEYS[validId];
  document.querySelectorAll("#s-s .set-panel").forEach((el) => {
    el.hidden = el.id !== validId;
  });
  const titleEl = $("setSecTitle");
  if (titleEl) {
    titleEl.dataset.i = key;
    titleEl.textContent = t(key);
  }
  if (validId === "detCld" && $("cldReportMon")) {
    $("cldReportMon").value = selectedMonth || todayStr().slice(0, 7);
  }
  switchTab("s");
}

function renderNotices() {
  const el = $("nt");
  if (!el) return;
  let html = "";
  if (autoNotice) {
    html += `<div class="al ok">${esc(autoNotice)}<button type="button" class="ic" data-dism="1" aria-label="close">✕</button></div>`;
  }
  if (ledger) {
    const hasData = ledger.tx.length || ledger.debts.length || ledger.lent.length || ledger.goals.length || ledger.fixed.length;
    const baseDay = uiPrefs.lastBak || uiPrefs.since || todayStr();
    const diffDays = Math.round((new Date(todayStr()) - new Date(baseDay)) / 864e5);
    if (hasData && diffDays >= 7 && uiPrefs.snz !== todayStr()) {
      html += `<div class="al">${esc(t("bkMsg").replace("#", diffDays))}<div class="mi"><button type="button" class="btn" data-bk="1">${esc(t("bkNow"))}</button><button type="button" class="btn g" data-bkl="1">${esc(t("bkLater"))}</button></div></div>`;
    }
  }
  el.innerHTML = html;
}

export async function refreshApp() {
  if (!isUnlocked() && (await isLockEnabled())) return;
  ledger = await loadLedger();
  const quick = await kvGet("quick", null);
  ledger._quick = Array.isArray(quick) ? quick : DEFAULT_QUICK_BUTTONS.map((q) => ({ ...q }));
  syncI18nContext({ currency: ledger.main, custom: ledger.custom });

  renderDashboard(ledger, selectedMonth, { quickButtons: ledger._quick });
  renderDebtsTab(ledger);
  renderFixedTab(ledger);
  renderGoalsTab(ledger);
  renderCalendarTab(ledger, selectedMonth);
  await renderSettingsTab(ledger);
  renderNotices();
  await updateThemeAndEyeUi();
  await refreshConflictBadge();
}

function handleHashShortcut() {
  const h = location.hash.slice(1);
  if (h !== "add" && h !== "voice") return;
  try { history.replaceState(null, "", location.pathname + location.search); } catch { /* ignore */ }
  if (!$("lock")?.hidden || !$("ob")?.hidden) return;
  switchTab("b");
  if (h === "add") {
    $("bNew")?.click();
    setTimeout(() => $("eA")?.focus(), 180);
  } else {
    setTimeout(() => $("bMic")?.click(), 250);
  }
}

function closeHeaderMenus() {
  if ($("menuList")) $("menuList").hidden = true;
  $("bMenu")?.setAttribute("aria-expanded", "false");
}

function wireGlobalControls() {
  // Bottom navigation tabs (closest() handles SVG/span children)
  $("tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-t]");
    if (!btn) return;
    switchTab(btn.dataset.t);
  });

  // Combined Goals & Fixed switcher (#xgBar)
  $("xgBar")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-xg]");
    if (!btn) return;
    xgSubTab = btn.dataset.xg === "g" ? "g" : "x";
    switchTab("xg");
  });

  // Header pure-text overflow menu (⋮)
  $("bMenu")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const ml = $("menuList");
    if (!ml) return;
    const willOpen = ml.hidden;
    closeHeaderMenus();
    if (willOpen) {
      ml.hidden = false;
      $("bMenu")?.setAttribute("aria-expanded", "true");
    }
  });

  $("menuList")?.addEventListener("click", (e) => {
    const secBtn = e.target.closest("[data-setsec]");
    if (!secBtn) return;
    closeHeaderMenus();
    openSettingsSection(secBtn.dataset.setsec);
  });

  $("mHelp")?.addEventListener("click", () => {
    closeHeaderMenus();
    $("dHelp")?.showModal();
  });

  $("mPrivacy")?.addEventListener("click", () => {
    closeHeaderMenus();
    $("dPrivacy")?.showModal();
  });

  $("mCopyright")?.addEventListener("click", () => {
    closeHeaderMenus();
    $("dCopyright")?.showModal();
  });

  $("bSetBack")?.addEventListener("click", () => {
    switchTab(prevNonSettingsTab || "b");
  });

  $("detVoiceTest")?.addEventListener("click", () => {
    switchTab("b");
    $("bMic")?.click();
  });

  $("detQuickEdit")?.addEventListener("click", () => {
    switchTab("b");
    $("bQE")?.click();
  });

  [
    ["dPrivacyX", "dPrivacy"],
    ["dPrivacyClose", "dPrivacy"],
    ["dHelpX", "dHelp"],
    ["dHelpClose", "dHelp"],
    ["dCopyrightX", "dCopyright"],
    ["dCopyrightClose", "dCopyright"],
  ].forEach(([btnId, dlgId]) => {
    $(btnId)?.addEventListener("click", () => $(dlgId)?.close());
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".lm")) closeHeaderMenus();
  });

  // Eye privacy blur
  $("bEye")?.addEventListener("click", async () => {
    uiPrefs = { ...((await kvGet("ui", {})) || {}), hide: !uiPrefs.hide };
    await kvSet("ui", uiPrefs);
    await updateThemeAndEyeUi();
  });

  // Settings app appearance hooks
  window.addEventListener("flouspay:ui-pref", async (e) => {
    uiPrefs = e.detail || ((await kvGet("ui", {})) || {});
    await updateThemeAndEyeUi();
  });

  // Notices dismiss / backup shortcut
  $("nt")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-dism],[data-bk],[data-bkl]");
    if (!btn) return;
    if (btn.dataset.dism) { autoNotice = ""; renderNotices(); }
    else if (btn.dataset.bk) $("bBak")?.click();
    else if (btn.dataset.bkl) {
      uiPrefs = { ...((await kvGet("ui", {})) || {}), snz: todayStr() };
      await kvSet("ui", uiPrefs);
      renderNotices();
    }
  });

  // Quick Add FAB (+)
  $("bFabAdd")?.addEventListener("click", () => $("bNew")?.click());

  // Voice FAB (🎙️)
  let activeRec = null;
  $("bMic")?.addEventListener("click", () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast(t("vNo")); return; }
    if (activeRec) { activeRec.stop(); return; }
    const rec = new SR();
    activeRec = rec;
    rec.lang = getLangMeta().speechLoc;
    rec.interimResults = false;
    rec.maxAlternatives = 3;
    $("bMic").classList.add("on");
    toast(t("vListen"));

    rec.onresult = async (e) => {
      const alts = Array.from(e.results[0]);
      let items = [], rawTxt = alts[0].transcript;
      for (const alt of alts) {
        const parsed = parseVoiceItems(alt.transcript);
        if (parsed.length) { items = parsed; rawTxt = alt.transcript; break; }
      }
      if (!items.length) { toast(`${t("vNoAmt")} (${rawTxt})`); return; }
      const cats = allCategories(ledger);
      const createdIds = [];
      let estimated = false;
      const summary = [];
      for (const it of items) {
        const g = guessCategory(it.txt, cats, catName);
        const cat = g || cats[0].key;
        if (!g) estimated = true;
        const tx = await addTransaction({
          type: "expense",
          amount: it.amount,
          cat,
          date: selectedMonth === monthOf(todayStr()) ? todayStr() : `${selectedMonth}-01`,
          note: it.txt.trim(),
        });
        createdIds.push(tx.id);
        summary.push(`${fmt(it.amount)} · ${catName(cat)}${g ? "" : "*"}`);
      }
      await refreshApp();
      toast(`✅ ${summary.join(" | ")}${estimated ? " * " + t("vGuess") : ""}`, {
        actionLabel: t("vUndo"),
        onAction: async () => {
          const { deleteTransaction } = await import("./finance.js");
          for (const id of createdIds) await deleteTransaction(id);
          await refreshApp();
        },
      });
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech") toast(t("vNoAmt"));
      else if (e.error !== "aborted") toast(`${t("vErr")} (${e.error})`);
    };
    rec.onend = () => { $("bMic")?.classList.remove("on"); activeRec = null; };
    try { rec.start(); } catch { $("bMic")?.classList.remove("on"); activeRec = null; }
  });

  // Unified Cloud + Conflict action
  $("syn")?.addEventListener("click", async () => {
    if (lastConflictCount > 0) {
      await renderConflictsDialog();
      $("dConf")?.showModal();
      return;
    }
    syncNow({ full: true }).catch(() => {});
  });

  window.addEventListener("flouspay:conflicts", (e) => {
    updateConflictCount(e.detail?.count ?? 0);
  });

  window.addEventListener("hashchange", handleHashShortcut);
  window.addEventListener("flouspay:local-write", () => {
    refreshConflictBadge().catch(() => {});
  });

  // Backdrop click dismissal on non-critical dialogs
  const nonBackdropDismiss = new Set(["dRec", "dLegacyPin", "dRecover"]);
  document.querySelectorAll("dialog").forEach((dlg) => {
    if (nonBackdropDismiss.has(dlg.id)) return;
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.close();
    });
  });
}

async function onUnlockedStartup() {
  try {
    if (typeof navigator !== "undefined" && navigator.storage && typeof navigator.storage.persist === "function") {
      navigator.storage.persist().catch(() => false);
    }
  } catch { /* ignore */ }
  uiPrefs = (await kvGet("ui", {})) || {};
  if (!uiPrefs.since) {
    uiPrefs = { ...uiPrefs, since: todayStr() };
    await kvSet("ui", uiPrefs);
  }
  await updateThemeAndEyeUi();

  await ensureCarryForward().catch(() => {});
  const autoRes = await autoFixed().catch(() => ({ names: [] }));
  if (autoRes.names && autoRes.names.length) {
    autoNotice = `${t("afN").replace("#", autoRes.names.length)} ${autoRes.names.join(", ")}`;
  }

  await refreshApp();
  await maybeRunOnboarding({ L: ledger, onComplete: refreshApp });
  handleHashShortcut();

  if (await isSyncEnabled()) {
    startSync().catch(() => {});
  }
}

export async function boot() {
  if ($("mon")) $("mon").value = selectedMonth;
  if ($("eD")) $("eD").value = todayStr();

  await openDb();
  await migrateLegacy();
  await loadLocales("./locales.json");
  await initLangFromDb();
  uiPrefs = (await kvGet("ui", {})) || {};
  applyDomI18n();
  await updateThemeAndEyeUi();

  wireGlobalControls();
  wireCommonDialogs({ getLedger: () => ledger, onRefresh: refreshApp });
  wireAccountsHandlers({ getLedger: () => ledger, onRefresh: refreshApp });
  wireDashboardHandlers({
    getLedger: () => ledger,
    getMonth: () => selectedMonth,
    setMonth: (m) => { selectedMonth = m; },
    onRefresh: refreshApp,
  });
  wireDebtsHandlers({ getLedger: () => ledger, onRefresh: refreshApp });
  wireFixedHandlers({ getLedger: () => ledger, getMonth: () => selectedMonth, onRefresh: refreshApp });
  wireGoalsHandlers({ onRefresh: refreshApp });
  wireCalendarHandlers({
    getMonth: () => selectedMonth,
    setMonth: (m) => { selectedMonth = m; },
    onRefresh: refreshApp,
  });
  wireConflictsHandlers({ onRefresh: refreshApp });
  wireSettingsHandlers({ getLedger: () => ledger, getMonth: () => selectedMonth, onRefresh: refreshApp, afterDataReset: onUnlockedStartup });

  const lockRes = await initLock({ t, toast, onUnlocked: onUnlockedStartup });
  if (!lockRes.locked) {
    await onUnlockedStartup();
  }

  if (typeof navigator === "undefined" || navigator.onLine !== false) {
    initSync({
      onStatus: (s) => {
        updateSyncBadge(s);
        if (s === "signed-in" || s === "signed-out" || s === "account-mismatch") {
          renderCloudPanel().catch(() => {});
        }
      },
      onEvent: (ev) => {
        if (ev.type === "cycle" && (ev.pulled > 0 || ev.conflicts > 0)) {
          refreshApp().catch(() => {});
        }
        if (ev.type === "conflict" || ev.type === "conflict-resolved") {
          refreshConflictBadge().catch(() => {});
        }
      },
    }).then(async () => {
      const st = await getSyncStatus().catch(() => null);
      if (st) updateSyncBadge(st.status);
    }).catch(() => {});
  }

  if (typeof navigator !== "undefined" && "serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
  }
}

if (typeof window !== "undefined" && !window.__FLOUSPAY_NO_AUTOBOOT__) {
  boot().catch((e) => console.error("[FlousPay boot error]", e));
}
