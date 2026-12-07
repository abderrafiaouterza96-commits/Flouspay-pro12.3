// FlousPay v12.0 — ui/settings.js
// Dedicated 5-section Settings panels + Custom Split Organizer modal + Safe CSV Importer.
// Zero window.prompt(): all sensitive inputs use #dPrompt masked/text modal dialogs.
import { CURRENCIES, BUDGET_MODES, CAPS_EXCLUDED_CATEGORIES, DEFAULT_CATEGORIES } from "../constants.js";
import {
  allCategories, accountsView, addTransaction, updateSettings, setCategoryCap, setBudgetMode,
  setRollover, transactionsToCsv, resetAllLocalData, monthIncome, todayStr, r2, isDate, normalizeText,
} from "../finance.js";
import { exportAll, importAll, createBackup, listBackups, restoreBackup, kvGet, kvSet } from "../store.js";
import { isValidSecret, nd, verifyRecoveryKey } from "../crypto.js";
import {
  getSecurityPanelState, activateVaultLock, deactivateVaultLock, changeSecret,
  bioRegister, bioRemove, promptRecoverySetup, showLockScreen,
} from "../lock.js";
import {
  getAuthState, getSyncStatus, signIn, signOutUser, enableSync, joinDevice, disableSync,
  syncNow, confirmAccountSwitch, importLegacyV11, deleteCloudVault, getConflicts,
  SWITCH_ACCOUNT_CONFIRMATION, WIPE_CLOUD_CONFIRMATION,
} from "../sync.js";
import { t, catName, curLabel, esc, setLang, getLang, fmt } from "./i18n.js";
import { toast, downloadOrCopy } from "./modals.js";
import { renderRatesSettings, saveRatesFromInputs, fetchLiveRates } from "./accounts.js";
import { renderConflictsDialog, refreshConflictBadge } from "./conflicts.js";
import { downloadMonthlyReport, openReport } from "./report.js";

const $ = (id) => document.getElementById(id);

let customEditorOpen = false;
let csVals = [50, 25, 25];

function renderInlineCustomSplitUI(L) {
  const sum = csVals[0] + csVals[1] + csVals[2];
  [0, 1, 2].forEach((i) => {
    if ($(`csS${i}`)) $(`csS${i}`).value = csVals[i];
    const numEl = $(`csN${i}`);
    if (numEl && document.activeElement !== numEl) {
      numEl.value = csVals[i];
    }
    if ($(`csBar${i}`)) $(`csBar${i}`).style.width = `${Math.max(0, Math.min(100, csVals[i]))}%`;
  });
  if ($("budActiveSplitTxt")) $("budActiveSplitTxt").textContent = csVals.map((x) => `${x}%`).join(" / ");
  if ($("budCustomBadge")) $("budCustomBadge").textContent = csVals.join("/");
  if ($("csSum")) {
    $("csSum").textContent = `${sum}%`;
    $("csSum").style.color = sum === 100 ? "var(--ok)" : "var(--er)";
  }
  if ($("csSave")) $("csSave").disabled = sum !== 100;

  document.querySelectorAll("#csPresets [data-preset]").forEach((btn) => {
    const p = btn.dataset.preset.split(",").map(Number);
    btn.classList.toggle("on", p[0] === csVals[0] && p[1] === csVals[1] && p[2] === csVals[2]);
  });

  const liveBox = $("csLiveBox");
  if (liveBox && L) {
    const curMon = todayStr().slice(0, 7);
    const inc = monthIncome(L, curMon);
    if (!(inc > 0)) {
      liveBox.innerHTML = `<div class="mu">${esc(t("customSplitNoInc"))}</div>`;
    } else {
      const labels = [t("r1"), t("r2"), t("r3")];
      liveBox.innerHTML = labels.map((lbl, i) => `
        <div class="row" style="padding:4px 0">
          <span>${esc(lbl)} (${csVals[i]}%)</span>
          <b class="nm">${esc(fmt((inc * csVals[i]) / 100, L.main))}</b>
        </div>
      `).join("");
    }
  }
}

function syncBudgetSplitPanel(L) {
  const st = L.settings || {};
  const sp = (st.split && st.split.length === 3) ? st.split : [60, 20, 20];
  const isEnv = L.cfg?.mode === BUDGET_MODES.envelope;
  const isSmart60 = !isEnv && sp[0] === 60 && sp[1] === 20 && sp[2] === 20;
  const isCustomSplit = !isEnv && !isSmart60;
  const showCustom = customEditorOpen || isCustomSplit;

  if ($("bModeSmart60")) $("bModeSmart60").classList.toggle("on", !showCustom && isSmart60);
  if ($("bModeCustomSplit")) $("bModeCustomSplit").classList.toggle("on", showCustom);
  if ($("bModeEnv")) $("bModeEnv").classList.toggle("on", !showCustom && isEnv);

  if ($("budSmartSummaryBox")) $("budSmartSummaryBox").hidden = showCustom || isEnv;
  if ($("budCustomPanel")) $("budCustomPanel").hidden = !showCustom;
  if ($("budEnvOptionsBox")) $("budEnvOptionsBox").hidden = showCustom || !isEnv;
  if ($("envRollover")) $("envRollover").checked = L.cfg?.rollover !== false;

  if (!customEditorOpen) {
    csVals = isCustomSplit
      ? sp.map((x) => Math.max(0, Math.min(100, Math.round(+x || 0))))
      : [50, 25, 25];
  }
  if ($("budCustomBadge")) {
    $("budCustomBadge").textContent = showCustom ? csVals.join("/") : (isCustomSplit ? sp.join("/") : "50/25/25");
  }
  if (showCustom) {
    renderInlineCustomSplitUI(L);
  }
}

function openModalPrompt({ title = "", message = "", masked = false, dir = "", placeholder = "" } = {}) {
  return new Promise((resolve) => {
    const dlg = $("dPrompt");
    const form = $("fPrompt");
    const inp = $("prIn");
    const cancelBtn = $("prX");
    if (!dlg || !form || !inp || !cancelBtn) {
      resolve(null);
      return;
    }

    if ($("prTitle")) $("prTitle").textContent = title;
    if ($("prMsg")) $("prMsg").textContent = message;
    inp.type = masked ? "password" : "text";
    inp.dir = dir || (masked ? "" : "auto");
    inp.placeholder = placeholder || "";
    inp.value = "";

    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      form.removeEventListener("submit", onSubmit);
      cancelBtn.removeEventListener("click", onCancel);
      dlg.removeEventListener("close", onClose);
      if (dlg.open) dlg.close();
      resolve(val);
    };
    const onSubmit = (e) => {
      e.preventDefault();
      finish(inp.value);
    };
    const onCancel = () => finish(null);
    const onClose = () => finish(null);

    form.addEventListener("submit", onSubmit);
    cancelBtn.addEventListener("click", onCancel);
    dlg.addEventListener("close", onClose);
    dlg.showModal();
    setTimeout(() => inp.focus(), 60);
  });
}

export async function renderSettingsTab(L) {
  const st = L.settings;
  const codes = CURRENCIES.map((c) => c.code);

  // Appearance & Language controls
  const ui = (await kvGet("ui", {})) || {};
  if ($("setLangSel")) $("setLangSel").value = getLang();
  const themeSel = $("setThemeSel");
  if (themeSel) {
    themeSel.innerHTML = [
      { v: "auto", k: "themeAuto" },
      { v: "light", k: "mThemeLight" },
      { v: "dark", k: "mThemeDark" },
    ].map((o) => `<option value="${o.v}">${esc(t(o.k))}</option>`).join("");
    themeSel.value = ui.theme || "auto";
  }

  // Main currency selector
  if ($("sCur")) {
    $("sCur").innerHTML = codes.map((c) => `<option value="${c}">${c}</option>`).join("") + `<option value="custom">${esc(t("sCurO"))}</option>`;
    const known = codes.includes(st.cur);
    $("sCur").value = known ? st.cur : "custom";
    if ($("sCurX")) $("sCurX").value = known ? "" : st.cur;
  }

  // Exchange rates
  renderRatesSettings($("ratesBox"), L);

  // Unified 3-choice Budget Division (Smart 60/20/20 | Custom Split | Envelopes)
  syncBudgetSplitPanel(L);

  // Salary day
  if ($("sPd")) {
    if (!$("sPd").options.length) {
      $("sPd").innerHTML = Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
    }
    $("sPd").value = String(st.pd || 1);
  }

  // Category caps
  const capL = $("capL");
  if (capL) {
    const capCats = allCategories(L).filter((c) => !CAPS_EXCLUDED_CATEGORIES.includes(c.key));
    const caps = st.caps || {};
    capL.innerHTML = capCats.map((c) => `
      <div class="row">
        <span>${esc(catName(c.key))}</span>
        <span class="mi" style="margin:0">
          <input type="number" min="0" step="1" inputmode="decimal" data-cap="${esc(c.key)}" value="${caps[c.key] > 0 ? caps[c.key] : ""}" placeholder="0" style="width:100px">
          <span class="mu">${esc(curLabel(L.main))}</span>
        </span>
      </div>
    `).join("");
  }

  // Security & Cloud panels
  if ($("cldReportMon") && !$("cldReportMon").value) {
    $("cldReportMon").value = todayStr().slice(0, 7);
  }
  await renderSecurityPanel();
  await renderCloudPanel();
  await renderStorageStatus();
  await renderBackupsList();
}

async function renderSecurityPanel() {
  const sec = await getSecurityPanelState();
  if ($("pinS")) $("pinS").textContent = sec.lockedOn ? t("pinIs") : "";
  if ($("pCurW")) $("pCurW").hidden = !sec.lockedOn;
  if ($("pOn")) $("pOn").hidden = sec.lockedOn;
  if ($("pChg")) $("pChg").hidden = !sec.lockedOn;
  if ($("pOff")) $("pOff").hidden = !sec.lockedOn;
  if ($("recActions")) $("recActions").hidden = !sec.lockedOn;
  if ($("recVerifyBadge")) {
    $("recVerifyBadge").textContent = sec.recVerified ? t("recVerified") : (sec.recHas ? "⚠️" : "");
  }
  if ($("bioW")) $("bioW").hidden = !(sec.lockedOn && sec.bioSup);
  if ($("bioCk")) $("bioCk").checked = !!sec.bioSt.registered;
  const badge = $("bioModeBadge");
  if (badge) {
    if (sec.lockedOn && sec.bioSup && sec.bioSt?.registered) {
      badge.hidden = false;
      badge.textContent = sec.bioSt.mode === "prf" ? t("bioModePrf") : t("bioModeGate");
    } else {
      badge.hidden = true;
    }
  }
}

export async function renderCloudPanel() {
  const box = $("clB");
  if (!box) return;
  const [auth, sync, openConfs] = await Promise.all([
    getAuthState().catch(() => ({ user: null, status: "idle" })),
    getSyncStatus().catch(() => ({ syncEnabled: false })),
    getConflicts({ status: "open" }).catch(() => []),
  ]);

  const mismatch = !!(auth.user && auth.bound && auth.bound.uid !== auth.user.uid);

  let html = "";
  if (!auth.user) {
    html += `<button type="button" class="btn" data-cl="in" style="width:100%">${esc(t("cl_in"))}</button>`;
  } else {
    html += `
      <div class="row" style="border:0;padding:0 0 8px;justify-content:flex-start;gap:10px">
        <div style="min-width:0">
          <b>${esc(auth.user.displayName || "Google Account")}</b>
          <div class="mu" dir="ltr" style="word-break:break-all">${esc(auth.user.email || auth.user.uid)}</div>
        </div>
      </div>
    `;
    if (mismatch) {
      html += `
        <div class="al late">
          ${esc(t("cl_mismatch"))}
          <div class="mi"><button type="button" class="btn" data-cl="switch">${esc(t("cl_switchConfirm"))}</button></div>
        </div>
      `;
    } else if (!sync.syncEnabled) {
      html += `
        <div class="bar" style="margin:0 0 8px">
          <button type="button" class="btn" data-cl="enable">${esc(t("cl_enableSync"))}</button>
          <button type="button" class="btn g" data-cl="join">${esc(t("cl_joinDevice"))}</button>
        </div>
      `;
    } else {
      html += `
        <div class="bar" style="margin:0 0 8px">
          <button type="button" class="btn" data-cl="now">${esc(t("cl_now"))}</button>
          <button type="button" class="btn g" data-cl="disable">${esc(t("cl_disableSync"))}</button>
          <button type="button" class="btn g" id="bOpenConflicts" data-cl="conflicts">${esc(t("confH"))} (${openConfs.length})</button>
        </div>
      `;
    }
    html += `
      <div class="bar" style="margin:0">
        <button type="button" class="btn g" data-cl="legacy">${esc(t("cl_importLegacy"))}</button>
        <button type="button" class="btn g" data-cl="out">${esc(t("cl_out"))}</button>
        <button type="button" class="btn d" data-cl="wipe">${esc(t("cl_deleteVault"))}</button>
      </div>
    `;
  }
  box.innerHTML = html;
}

async function renderStorageStatus() {
  const box = $("storageStatusBox");
  if (!box) return;
  const [persisted, sync] = await Promise.all([
    typeof navigator !== "undefined" && navigator.storage?.persisted ? navigator.storage.persisted().catch(() => false) : false,
    getSyncStatus().catch(() => ({ syncEnabled: false })),
  ]);
  box.innerHTML = `
    <div class="storage-box">
      <div class="row" style="border:0;padding:0">
        <b>${esc(t("storH"))}</b>
        <span class="storage-pill">${esc(t(persisted ? "storPersistOk" : "storPersistStd"))}</span>
      </div>
      ${!sync.syncEnabled ? `<div class="mu" style="margin-top:4px;font-size:.78rem">${esc(t("storCloudOff"))}</div>` : ""}
    </div>
  `;
}

async function renderBackupsList() {
  const el = $("bkList");
  const list = await listBackups();
  if ($("bkCountBadge")) $("bkCountBadge").textContent = String(list.length);
  if (!el) return;
  el.innerHTML = list.slice(0, 6).map((b) => `
    <div class="row">
      <div>
        <b>${esc(b.reason || b.kind)}</b>
        <div class="mu">${esc(new Date(b.createdAt).toLocaleString())} · ${(b.bytes / 1024).toFixed(1)} KB</div>
      </div>
      ${b.kind !== "legacy" ? `<button type="button" class="btn g" data-bkid="${b.id}">${esc(t("bkRestore"))}</button>` : ""}
    </div>
  `).join("") || `<span class="mu">${esc(t("none"))}</span>`;
}

export function wireSettingsHandlers({ getLedger, getMonth, onRefresh, afterDataReset }) {
  // App language & theme inside Settings
  $("setLangSel")?.addEventListener("change", async (e) => {
    await setLang(e.target.value);
    await onRefresh();
  });
  $("setThemeSel")?.addEventListener("change", async (e) => {
    const val = e.target.value;
    const prev = (await kvGet("ui", {})) || {};
    const next = { ...prev };
    if (val === "auto") delete next.theme;
    else next.theme = val;
    await kvSet("ui", next);
    window.dispatchEvent(new CustomEvent("flouspay:ui-pref", { detail: next }));
  });

  $("sCur")?.addEventListener("change", async (e) => {
    if (e.target.value !== "custom") {
      await updateSettings({ cur: e.target.value });
      await onRefresh();
    } else $("sCurX")?.focus();
  });
  $("sCurX")?.addEventListener("change", async (e) => {
    const v = e.target.value.trim().slice(0, 6);
    if (!v) return;
    await updateSettings({ cur: v });
    await onRefresh();
  });

  $("ratesBox")?.addEventListener("click", async (e) => {
    const saveBtn = e.target.closest("#bSaveRates");
    if (saveBtn) {
      await saveRatesFromInputs(getLedger());
      await onRefresh();
      return;
    }
    const fetchBtn = e.target.closest("#bFetchRates");
    if (fetchBtn) {
      fetchBtn.disabled = true;
      try {
        await fetchLiveRates(getLedger());
        await onRefresh();
      } catch {
        toast(t("ratesLiveErr"));
      } finally {
        fetchBtn.disabled = false;
      }
    }
  });

  // Unified 3-choice Budget Division & Inline Custom Split Organizer
  const setCustomSplitIndex = (idx, rawVal, keepActiveInput = false) => {
    const val = Math.max(0, Math.min(100, Math.round(+rawVal || 0)));
    const autoBal = $("csAutoBal")?.checked !== false;
    csVals[idx] = val;
    if (autoBal) {
      const rem = 100 - val;
      const others = [0, 1, 2].filter((i) => i !== idx);
      const oSum = csVals[others[0]] + csVals[others[1]];
      if (oSum <= 0) {
        const first = Math.floor(rem / 2);
        csVals[others[0]] = first;
        csVals[others[1]] = rem - first;
      } else {
        const first = Math.round((csVals[others[0]] / oSum) * rem);
        csVals[others[0]] = Math.max(0, Math.min(rem, first));
        csVals[others[1]] = rem - csVals[others[0]];
      }
    }
    renderInlineCustomSplitUI(getLedger());
    if (!keepActiveInput && $(`csN${idx}`)) {
      $(`csN${idx}`).value = csVals[idx];
    }
  };

  const openInlineCustomSplit = () => {
    const L = getLedger();
    const cur = (L?.settings?.split && L.settings.split.length === 3) ? L.settings.split : [60, 20, 20];
    const isEnv = L?.cfg?.mode === BUDGET_MODES.envelope;
    const isDefault = isEnv || (cur[0] === 60 && cur[1] === 20 && cur[2] === 20);
    if (!customEditorOpen) {
      csVals = isDefault ? [50, 25, 25] : cur.map((x) => Math.max(0, Math.min(100, Math.round(+x || 0))));
    }
    customEditorOpen = true;
    syncBudgetSplitPanel(L);
    $("budCustomPanel")?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  };

  $("bModeSmart60")?.addEventListener("click", async () => {
    customEditorOpen = false;
    await setBudgetMode(BUDGET_MODES.split);
    await updateSettings({ split: [60, 20, 20] });
    toast(t("budSmartSetOk"));
    await onRefresh();
  });

  $("bModeCustomSplit")?.addEventListener("click", openInlineCustomSplit);

  $("bModeEnv")?.addEventListener("click", async () => {
    customEditorOpen = false;
    await setBudgetMode(BUDGET_MODES.envelope);
    toast(t("budEnvSetOk"));
    await onRefresh();
  });

  $("bOpenEnvelopesDash")?.addEventListener("click", () => {
    document.querySelector('#tabs button[data-t="b"]')?.click();
  });

  $("envRollover")?.addEventListener("change", async (e) => {
    await setRollover(e.target.checked);
    await onRefresh();
  });

  [0, 1, 2].forEach((i) => {
    $(`csS${i}`)?.addEventListener("input", (e) => setCustomSplitIndex(i, e.target.value, false));
    $(`csN${i}`)?.addEventListener("input", (e) => setCustomSplitIndex(i, e.target.value, true));
    $(`csN${i}`)?.addEventListener("change", (e) => {
      setCustomSplitIndex(i, e.target.value, false);
      if ($(`csN${i}`)) $(`csN${i}`).value = csVals[i];
    });
  });

  $("csPresets")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-preset]");
    if (!btn) return;
    const p = btn.dataset.preset.split(",").map(Number);
    if (p.length === 3 && p.reduce((a, b) => a + b, 0) === 100) {
      csVals = p;
      [0, 1, 2].forEach((i) => { if ($(`csN${i}`)) $(`csN${i}`).value = csVals[i]; });
      renderInlineCustomSplitUI(getLedger());
    }
  });

  $("csAutoBal")?.addEventListener("change", () => {
    renderInlineCustomSplitUI(getLedger());
  });

  $("csCancel")?.addEventListener("click", () => {
    customEditorOpen = false;
    syncBudgetSplitPanel(getLedger());
  });

  $("csSave")?.addEventListener("click", async () => {
    if (csVals.reduce((a, b) => a + b, 0) !== 100) { alert(t("spErr")); return; }
    const saved = [...csVals];
    customEditorOpen = !(saved[0] === 60 && saved[1] === 20 && saved[2] === 20);
    await setBudgetMode(BUDGET_MODES.split);
    await updateSettings({ split: saved });
    toast(t("spOk"));
    await onRefresh();
  });

  $("sPd")?.addEventListener("change", async (e) => {
    await updateSettings({ pd: +e.target.value || 1 });
    await onRefresh();
  });

  $("capL")?.addEventListener("change", async (e) => {
    const cat = e.target.dataset.cap;
    if (!cat) return;
    await setCategoryCap(cat, Math.max(0, +e.target.value || 0));
    await onRefresh();
  });

  // Security & Lock actions
  $("pOn")?.addEventListener("click", async () => {
    const s1 = nd($("pN")?.value || "");
    const s2 = nd($("pC")?.value || "");
    if (!isValidSecret(s1)) { alert(t("pinBad")); return; }
    if (s1 !== s2) { alert(t("pinMis")); return; }
    const btn = $("pOn");
    if (btn) btn.disabled = true;
    try {
      await activateVaultLock(s1);
      ["pCur", "pN", "pC"].forEach((id) => { if ($(id)) $(id).value = ""; });
      toast(t("pinSet"));
      await promptRecoverySetup(s1);
      await renderSecurityPanel();
      await onRefresh();
    } catch (err) {
      alert(err?.code || err?.message || "Error");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("pChg")?.addEventListener("click", async () => {
    const oldS = nd($("pCur")?.value || "");
    const s1 = nd($("pN")?.value || "");
    const s2 = nd($("pC")?.value || "");
    if (!isValidSecret(s1)) { alert(t("pinBad")); return; }
    if (s1 !== s2) { alert(t("pinMis")); return; }
    const btn = $("pChg");
    if (btn) btn.disabled = true;
    try {
      await changeSecret(oldS, s1);
      ["pCur", "pN", "pC"].forEach((id) => { if ($(id)) $(id).value = ""; });
      toast(t("pinSet"));
      await renderSecurityPanel();
    } catch {
      alert(t("pinWrong"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("pOff")?.addEventListener("click", async () => {
    const cur = nd($("pCur")?.value || "");
    const btn = $("pOff");
    if (btn) btn.disabled = true;
    try {
      await deactivateVaultLock(cur);
      ["pCur", "pN", "pC"].forEach((id) => { if ($(id)) $(id).value = ""; });
      toast(t("pinGone"));
      await renderSecurityPanel();
      await onRefresh();
    } catch (err) {
      if (err?.code === "SYNC_ACTIVE") alert("Disable cloud sync first.");
      else alert(t("pinWrong"));
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("bLockNow")?.addEventListener("click", async () => {
    const { lockSession } = await import("../crypto.js");
    lockSession();
    await showLockScreen({ tryBio: false });
  });

  $("bGenRec")?.addEventListener("click", async () => {
    const cur = await openModalPrompt({ title: t("recNew"), message: t("pinCur"), masked: true });
    if (!cur) return;
    try {
      await promptRecoverySetup(cur);
      await renderSecurityPanel();
    } catch {
      alert(t("pinWrong"));
    }
  });

  $("bioCk")?.addEventListener("change", async (e) => {
    const chk = e.target;
    if (!chk.checked) {
      await bioRemove();
      toast(t("bioOff"));
      await renderSecurityPanel();
      return;
    }
    const cur = await openModalPrompt({ title: t("bioL"), message: t("pinCur"), masked: true });
    if (!cur) { chk.checked = false; return; }
    try {
      await bioRegister(cur, { allowGate: true });
      toast(t("bioOn"));
      await renderSecurityPanel();
    } catch (err) {
      chk.checked = false;
      alert(err?.code === "BAD_PIN" ? t("pinWrong") : t("bioErr"));
    }
  });

  // Cloud actions (zero window.prompt())
  $("clB")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-cl]");
    if (!btn) return;
    const act = btn.dataset.cl;
    btn.disabled = true;
    try {
      if (act === "in") await signIn();
      else if (act === "out") await signOutUser();
      else if (act === "now") { await syncNow({ full: true }); toast("✅"); }
      else if (act === "disable") { await disableSync(); toast("✅"); }
      else if (act === "conflicts") { await renderConflictsDialog(); $("dConf")?.showModal(); }
      else if (act === "enable") {
        const rk = await openModalPrompt({ title: t("cl_enableSync"), message: t("recVerifyPrompt"), masked: true, dir: "ltr" });
        if (!rk) return;
        await verifyRecoveryKey(rk);
        await enableSync({ recoveryKey: rk });
        toast("✅");
      } else if (act === "join") {
        const rk = await openModalPrompt({ title: t("cl_joinDevice"), message: t("recEnterHint"), masked: true, dir: "ltr" });
        if (!rk) return;
        const sec = await openModalPrompt({ title: t("cl_joinDevice"), message: t("pinNew"), masked: true });
        if (!sec) return;
        await joinDevice({ recoveryKey: rk, newSecret: sec });
        toast("✅");
      } else if (act === "switch") {
        const ack = await openModalPrompt({ title: t("cl_h"), message: t("cl_switchConfirm"), dir: "ltr" });
        if (ack !== SWITCH_ACCOUNT_CONFIRMATION) return;
        const rk = await openModalPrompt({ title: t("cl_h"), message: t("recEnterHint"), masked: true, dir: "ltr" });
        if (!rk) return;
        await confirmAccountSwitch({ acknowledge: ack, recoveryKey: rk });
        toast("✅");
      } else if (act === "legacy") {
        const rep = await importLegacyV11({ confirm: true });
        toast(`Imported ${rep.imported?.expenses || 0} expenses`);
      } else if (act === "wipe") {
        const typed = await openModalPrompt({ title: t("cl_deleteVault"), message: t("cl_deleteVaultPrompt"), dir: "ltr" });
        if (typed !== WIPE_CLOUD_CONFIRMATION) return;
        await deleteCloudVault({ confirm: typed });
        toast("✅");
      }
      await renderCloudPanel();
      await refreshConflictBadge();
      await onRefresh();
    } catch (err) {
      alert(err?.code || err?.message || "Sync error");
    } finally {
      btn.disabled = false;
    }
  });

  // Monthly report download & print from Cloud & Backup
  $("bCldReportDl")?.addEventListener("click", () => {
    const mon = $("cldReportMon")?.value || (typeof getMonth === "function" ? getMonth() : "") || todayStr().slice(0, 7);
    const ok = downloadMonthlyReport(getLedger(), mon);
    if (ok) toast(t("cldReportSaved"));
  });

  $("bCldReportPrint")?.addEventListener("click", () => {
    const mon = $("cldReportMon")?.value || (typeof getMonth === "function" ? getMonth() : "") || todayStr().slice(0, 7);
    openReport(getLedger(), mon);
  });

  // Data export / import / backup / reset
  $("bCsv")?.addEventListener("click", () => {
    const csv = transactionsToCsv(getLedger(), undefined, { header: t("csvH"), translateCat: catName });
    downloadOrCopy(`flouspay-expenses-${todayStr()}.csv`, csv, "text/csv");
  });

  $("bBak")?.addEventListener("click", async () => {
    const data = await exportAll();
    downloadOrCopy(`flouspay-backup-${todayStr()}.json`, JSON.stringify(data, null, 1), "application/json");
    const ui = (await kvGet("ui", {})) || {};
    await kvSet("ui", { ...ui, lastBak: todayStr() });
    await onRefresh();
  });

  $("bRes")?.addEventListener("click", () => $("fRes")?.click());
  $("fRes")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const txt = await file.text();
      const obj = JSON.parse(txt);
      if (!confirm(t("restQ"))) return;
      if (obj && obj.app === "FlousPay" && obj.data) {
        await importAll(obj);
      } else if (obj && Array.isArray(obj.exp) && Array.isArray(obj.debts)) {
        const legacyWrap = {
          app: "FlousPay",
          format: 1,
          data: {
            expenses: obj.exp || [],
            debts: obj.debts || [],
            lent: obj.lent || [],
            fixed: obj.fixed || [],
            goals: obj.goals || [],
            withdrawals: obj.wd || [],
            archive: obj.archive || [],
            kv: [
              { key: "income", value: obj.income || 0 },
              { key: "settings", value: obj.settings || {} },
              { key: "custom", value: obj.custom || [] },
              { key: "quick", value: obj.quick || [] },
              { key: "applied", value: obj.applied || {} },
            ],
          },
        };
        await importAll(legacyWrap);
      } else {
        throw new Error("bad");
      }
      toast("✅");
      await onRefresh();
    } catch {
      alert(t("bad"));
    }
  });

  $("bCreateBak")?.addEventListener("click", async () => {
    await createBackup("manual-user", "manual");
    toast("✅");
    await renderBackupsList();
  });

  $("bkList")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-bkid]");
    if (!btn) return;
    if (!confirm(t("restQ"))) return;
    await restoreBackup(+btn.dataset.bkid);
    toast("✅");
    await onRefresh();
  });

  $("bRst")?.addEventListener("click", async () => {
    if (!confirm(t("rstQ")) || !confirm(t("rstQ2"))) return;
    await resetAllLocalData();
    toast(t("rstD"));
    if (typeof afterDataReset === "function") await afterDataReset();
    else await onRefresh();
  });

  // Safe CSV Statement Importer
  let csvRawRows = [];
  let csvSkippedCount = 0;

  const parseCsvRows = (text) => {
    const clean = String(text || "").replace(/^\uFEFF/, "");
    const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (!lines.length) return [];
    const h = lines[0];
    const sep = (h.split(";").length > h.split(",").length) ? ";" : (h.split("\t").length > h.split(",").length ? "\t" : ",");
    const splitLine = (line) => {
      const cells = [];
      let cur = "", inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
          else inQ = !inQ;
        } else if (ch === sep && !inQ) {
          cells.push(cur.trim());
          cur = "";
        } else {
          cur += ch;
        }
      }
      cells.push(cur.trim());
      return cells;
    };
    return lines.map(splitLine);
  };

  const parseCsvDate = (raw) => {
    const s = String(raw || "").trim().slice(0, 10);
    if (/^\d{4}[-/]\d{2}[-/]\d{2}$/.test(s)) {
      const d = s.replace(/\//g, "-");
      return isDate(d) ? d : null;
    }
    const m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
    if (m) {
      const d = `${m[3]}-${m[2]}-${m[1]}`;
      return isDate(d) ? d : null;
    }
    return null;
  };

  const parseCsvNum = (raw) => {
    let s = String(raw ?? "").trim().replace(/[^\d.,-]/g, "");
    if (!s) return NaN;
    if (s.includes(",") && s.includes(".")) {
      if (s.lastIndexOf(",") > s.lastIndexOf(".")) s = s.replace(/\./g, "").replace(",", ".");
      else s = s.replace(/,/g, "");
    } else if (s.includes(",") && !s.includes(".")) {
      const parts = s.split(",");
      if (parts[1] && parts[1].length <= 2) s = s.replace(",", ".");
      else s = s.replace(/,/g, "");
    }
    return Number(s);
  };

  const buildEffectiveCsvRows = () => {
    const L = getLedger();
    const posAsExp = $("csvImpPosExp")?.checked !== false;
    const dedup = $("csvImpDedup")?.checked !== false;
    const defCat = $("csvImpCat")?.value || DEFAULT_CATEGORIES[0].key;
    const existingSet = new Set(
      (L.tx || []).map((x) => `${x.date}|${x.type || "expense"}|${r2(x.amount)}|${normalizeText(x.note || "")}`)
    );
    const out = [];
    let dupSkipped = 0;
    for (const r of csvRawRows) {
      let type = r.explicitType;
      let amount = r.rawAmount;
      if (!type) {
        if (amount < 0) { type = "expense"; amount = Math.abs(amount); }
        else { type = posAsExp ? "expense" : "income"; }
      }
      amount = r2(Math.abs(amount));
      if (!(amount > 0)) continue;
      const cat = type === "expense" ? (r.catKey || defCat) : undefined;
      const sig = `${r.date}|${type}|${amount}|${normalizeText(r.note || "")}`;
      if (dedup && existingSet.has(sig)) {
        dupSkipped++;
        continue;
      }
      out.push({ date: r.date, type, amount, cat, note: r.note || "" });
    }
    return { rows: out, dupSkipped };
  };

  const refreshCsvPreview = () => {
    const L = getLedger();
    const { rows, dupSkipped } = buildEffectiveCsvRows();
    const totalSkip = csvSkippedCount + dupSkipped;
    if ($("csvImpSummary")) $("csvImpSummary").textContent = t("csvImpSummary").replace("#", rows.length);
    if ($("csvImpSkip")) $("csvImpSkip").textContent = totalSkip > 0 ? t("csvImpSkip").replace("#", totalSkip) : "";
    if ($("csvImpOk")) {
      $("csvImpOk").textContent = t("csvImpOk").replace("#", rows.length);
      $("csvImpOk").disabled = rows.length === 0;
    }
    const prevWrap = $("csvImpPreviewWrap");
    if (prevWrap) {
      if (!rows.length) {
        prevWrap.innerHTML = `<div class="mu" style="padding:10px">${esc(t("csvImpEmpty"))}</div>`;
      } else {
        prevWrap.innerHTML = `
          <table class="csv-prev-tbl">
            <thead><tr><th>${esc(t("date"))}</th><th>${esc(t("txType"))}</th><th>${esc(t("amtS"))}</th><th>${esc(t("cat"))}</th><th>${esc(t("nt"))}</th></tr></thead>
            <tbody>
              ${rows.slice(0, 5).map((r) => `
                <tr>
                  <td>${esc(r.date)}</td>
                  <td>${esc(t(r.type === "income" ? "txIncome" : "txExpense"))}</td>
                  <td class="nm">${esc(fmt(r.amount, L.main))}</td>
                  <td>${r.cat ? esc(catName(r.cat)) : "—"}</td>
                  <td>${esc((r.note || "").slice(0, 28))}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        `;
      }
    }
  };

  $("bImportCsv")?.addEventListener("click", () => $("fCsvIn")?.click());
  $("fCsvIn")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const table = parseCsvRows(await file.text());
      if (table.length < 2) { toast(t("csvImpEmpty")); return; }
      const headers = table[0].map((h) => normalizeText(h));
      const findCol = (re) => headers.findIndex((h) => re.test(h));
      let iDate = findCol(/date|تاريخ|fecha|datum|日期/);
      let iType = findCol(/^type$|نوع|tipo|类型/);
      let iCat = findCol(/cat|فئ|categor|类别/);
      let iAmt = findCol(/amount|montant|مبلغ|importe|val|金额/);
      const iDebit = findCol(/debit|مدين|سحب/);
      const iCredit = findCol(/credit|دائن|ايداع/);
      let iNote = findCol(/note|desc|libel|memo|ملاحظ|remark|备注/);

      if (iDate < 0) iDate = 0;
      if (iAmt < 0 && iDebit < 0 && iCredit < 0) iAmt = Math.min(3, table[0].length - 1);
      if (iNote < 0 && table[0].length > 1) iNote = table[0].length - 1;

      const L = getLedger();
      const cats = allCategories(L);
      const matchCat = (raw) => {
        const norm = normalizeText(raw || "").trim();
        if (!norm) return null;
        const found = cats.find((c) =>
          normalizeText(c.key) === norm ||
          normalizeText(catName(c.key)) === norm ||
          normalizeText(c.ar || "") === norm ||
          normalizeText(c.fr || "") === norm ||
          normalizeText(c.en || "") === norm
        );
        return found ? found.key : null;
      };

      csvRawRows = [];
      csvSkippedCount = 0;
      for (let i = 1; i < table.length && csvRawRows.length < 500; i++) {
        const row = table[i];
        const date = parseCsvDate(row[iDate]);
        let rawAmount = iAmt >= 0 ? parseCsvNum(row[iAmt]) : NaN;
        let explicitType = null;
        if ((!Number.isFinite(rawAmount) || rawAmount === 0) && (iDebit >= 0 || iCredit >= 0)) {
          const deb = iDebit >= 0 ? parseCsvNum(row[iDebit]) : 0;
          const cred = iCredit >= 0 ? parseCsvNum(row[iCredit]) : 0;
          if (deb > 0) { rawAmount = deb; explicitType = "expense"; }
          else if (cred > 0) { rawAmount = cred; explicitType = "income"; }
        }
        if (!date || !Number.isFinite(rawAmount) || rawAmount === 0) {
          csvSkippedCount++;
          continue;
        }
        if (iType >= 0 && row[iType]) {
          const tv = normalizeText(row[iType]);
          if (/income|دخل|revenu|ingreso|收入/.test(tv)) explicitType = "income";
          else if (/expense|مصروف|depense|gasto|支出/.test(tv)) explicitType = "expense";
          else if (/transfer|تحويل|virement/.test(tv)) { csvSkippedCount++; continue; }
        }
        csvRawRows.push({
          date,
          rawAmount,
          explicitType,
          catKey: iCat >= 0 ? matchCat(row[iCat]) : null,
          note: iNote >= 0 && iNote !== iDate && iNote !== iAmt ? String(row[iNote] || "").trim().slice(0, 120) : "",
        });
      }
      if (!csvRawRows.length) { toast(t("csvImpEmpty")); return; }

      const accSel = $("csvImpAcc");
      if (accSel) {
        const accs = accountsView(L).filter((a) => !a.archived);
        accSel.innerHTML = accs.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (${esc(a.currency)})</option>`).join("");
      }
      const catSel = $("csvImpCat");
      if (catSel) {
        catSel.innerHTML = cats.map((c) => `<option value="${esc(c.key)}">${esc(catName(c.key))}</option>`).join("");
      }
      refreshCsvPreview();
      $("dCsvImport")?.showModal();
    } catch {
      toast(t("bad"));
    }
  });

  $("csvImpPosExp")?.addEventListener("change", refreshCsvPreview);
  $("csvImpDedup")?.addEventListener("change", refreshCsvPreview);
  $("csvImpCat")?.addEventListener("change", refreshCsvPreview);
  $("csvImpX")?.addEventListener("click", () => $("dCsvImport")?.close());
  $("csvImpCancel")?.addEventListener("click", () => $("dCsvImport")?.close());

  $("fCsvImport")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const { rows } = buildEffectiveCsvRows();
    if (!rows.length) return;
    const btn = $("csvImpOk");
    if (btn) btn.disabled = true;
    try {
      await createBackup("pre-csv-import", "auto").catch(() => {});
      const account = $("csvImpAcc")?.value;
      let imported = 0;
      for (const r of rows) {
        await addTransaction({
          type: r.type,
          amount: r.amount,
          cat: r.type === "expense" ? r.cat : undefined,
          account,
          date: r.date,
          note: r.note,
        });
        imported++;
      }
      $("dCsvImport")?.close();
      toast(t("csvImpDone").replace("#", imported));
      await onRefresh();
    } catch (err) {
      alert(err?.message || err?.code || "Import error");
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}
