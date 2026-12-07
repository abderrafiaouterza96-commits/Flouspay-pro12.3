// FlousPay v12.0 — ui/onboarding.js
// Simplified 4-step first-run onboarding wizard (Language, Currency, Budget Mode, Monthly Income).
import { CURRENCIES, BUDGET_MODES, DEFAULT_ACCOUNT_IDS } from "../constants.js";
import { updateSettings, setBudgetMode, addIncome, loadLedger, todayStr } from "../finance.js";
import { kvGet, kvSet } from "../store.js";
import { SUPPORTED_LANGS, getLang, setLang, t, curLabel, esc } from "./i18n.js";

const $ = (id) => document.getElementById(id);

export async function maybeRunOnboarding({ L, onComplete }) {
  const ui = (await kvGet("ui", {})) || {};
  const hasData = L.tx.length || L.debts.length || L.lent.length || L.goals.length || L.fixed.length || L.legacyIncome > 0;
  if (ui.ob || hasData) {
    if (!ui.ob && hasData) await kvSet("ui", { ...ui, ob: 1 });
    return false;
  }

  const ob = $("ob");
  if (!ob) return false;
  let step = 0;
  let chosenCur = L.main || "MAD";
  let chosenChoice = L.cfg?.mode === BUDGET_MODES.envelope ? "envelope" : "smart60";
  let obCustomSplit = [50, 25, 25];

  const draw = () => {
    let title = "";
    let body = "";
    if (step === 0) {
      title = `${esc(t("obT"))}<br>${esc(t("obQ0"))}`;
      const cur = getLang();
      body = `<div class="lb">${SUPPORTED_LANGS.map((l) => `<button type="button" data-olg="${l.code}" class="${l.code === cur ? "on" : ""}">${esc(l.name)}</button>`).join("")}</div>`;
    } else if (step === 1) {
      title = esc(t("obQ1"));
      body = `<select id="obCur">${CURRENCIES.map((c) => `<option value="${c.code}"${c.code === chosenCur ? " selected" : ""}>${c.code} (${esc(c.symbol)})</option>`).join("")}</select>`;
    } else if (step === 2) {
      title = esc(t("obModeQ"));
      const spSum = obCustomSplit[0] + obCustomSplit[1] + obCustomSplit[2];
      body = `
        <div class="ob-choices">
          <button type="button" class="ob-choice${chosenChoice === "smart60" ? " on" : ""}" data-obmode="smart60">
            <b>${esc(t("modeSmart60Title"))}</b>
            <span>${esc(t("modeSmart60Desc"))}</span>
          </button>
          <button type="button" class="ob-choice${chosenChoice === "custom" ? " on" : ""}" data-obmode="custom">
            <b>${esc(t("modeCustomTitle"))} (${obCustomSplit.join("/")})</b>
            <span>${esc(t("modeCustomDesc"))}</span>
          </button>
          <button type="button" class="ob-choice${chosenChoice === "envelope" ? " on" : ""}" data-obmode="envelope">
            <b>${esc(t("modeEnvTitle"))}</b>
            <span>${esc(t("modeEnvDesc"))}</span>
          </button>
        </div>
        ${chosenChoice === "custom" ? `
          <div class="split-presets" style="justify-content:center;width:min(100%,340px);margin:4px auto 6px">
            <button type="button" data-obpreset="50,25,25" class="${obCustomSplit[0] === 50 && obCustomSplit[1] === 25 && obCustomSplit[2] === 25 ? "on" : ""}">50/25/25</button>
            <button type="button" data-obpreset="50,30,20" class="${obCustomSplit[0] === 50 && obCustomSplit[1] === 30 && obCustomSplit[2] === 20 ? "on" : ""}">50/30/20</button>
            <button type="button" data-obpreset="50,35,15" class="${obCustomSplit[0] === 50 && obCustomSplit[1] === 35 && obCustomSplit[2] === 15 ? "on" : ""}">50/35/15</button>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;width:min(100%,340px);margin:4px auto">
            <label style="font-size:.76rem">${esc(t("r1"))}<input id="obSp0" type="number" min="0" max="100" value="${obCustomSplit[0]}" style="width:100%;margin-top:2px"></label>
            <label style="font-size:.76rem">${esc(t("r2"))}<input id="obSp1" type="number" min="0" max="100" value="${obCustomSplit[1]}" style="width:100%;margin-top:2px"></label>
            <label style="font-size:.76rem">${esc(t("r3"))}<input id="obSp2" type="number" min="0" max="100" value="${obCustomSplit[2]}" style="width:100%;margin-top:2px"></label>
          </div>
          <div class="mu" id="obSpTot" style="color:${spSum === 100 ? "var(--ok)" : "var(--er)"}">${esc(t("total"))}: ${spSum}%</div>
        ` : ""}
        <div class="mu">${esc(t("obTip"))}</div>
      `;
    } else {
      title = esc(t("obQ3"));
      body = `
        <input id="obInc" type="number" min="0" step="1" inputmode="decimal" placeholder="0" value="${L.legacyIncome || ""}">
        <div class="mu">${esc(curLabel(chosenCur))}</div>
      `;
    }

    ob.innerHTML = `
      <img src="icon-192.png" width="64" height="64" alt="" style="border-radius:16px">
      <h2>${title}</h2>
      ${body}
      <div class="dots">${[0, 1, 2, 3].map((i) => `<i class="${i <= step ? "on" : ""}"></i>`).join("")}</div>
      <div class="mi">
        <button type="button" class="btn" data-onx="1">${esc(t(step === 3 ? "obS" : "obN"))}</button>
        <button type="button" class="btn g" data-osk="1">${esc(t("obK"))}</button>
      </div>
    `;
    ob.hidden = false;
  };

  const finish = async () => {
    const nextUi = (await kvGet("ui", {})) || {};
    await kvSet("ui", { ...nextUi, ob: 1 });
    ob.hidden = true;
    await onComplete();
  };

  ob.oninput = (e) => {
    if (e.target && /^obSp[012]$/.test(e.target.id)) {
      obCustomSplit = [0, 1, 2].map((i) => Math.max(0, Math.min(100, Math.round(+($(`obSp${i}`)?.value || 0)))));
      const s = obCustomSplit[0] + obCustomSplit[1] + obCustomSplit[2];
      if ($("obSpTot")) {
        $("obSpTot").textContent = `${t("total")}: ${s}%`;
        $("obSpTot").style.color = s === 100 ? "var(--ok)" : "var(--er)";
      }
      ob.querySelectorAll("[data-obpreset]").forEach((btn) => {
        const p = btn.dataset.obpreset.split(",").map(Number);
        btn.classList.toggle("on", p[0] === obCustomSplit[0] && p[1] === obCustomSplit[1] && p[2] === obCustomSplit[2]);
      });
    }
  };

  ob.onclick = async (e) => {
    const olg = e.target.closest("[data-olg]");
    if (olg) {
      await setLang(olg.dataset.olg);
      draw();
      return;
    }
    const modeBtn = e.target.closest("[data-obmode]");
    if (modeBtn) {
      chosenChoice = modeBtn.dataset.obmode || "smart60";
      draw();
      return;
    }
    const presetBtn = e.target.closest("[data-obpreset]");
    if (presetBtn) {
      const p = presetBtn.dataset.obpreset.split(",").map(Number);
      if (p.length === 3 && p.reduce((a, b) => a + b, 0) === 100) {
        obCustomSplit = p;
        draw();
      }
      return;
    }
    if (e.target.closest("[data-onx]")) {
      if (step === 1) {
        chosenCur = $("obCur")?.value || "MAD";
        await updateSettings({ cur: chosenCur });
      }
      if (step === 2) {
        if (chosenChoice === "envelope") {
          await setBudgetMode(BUDGET_MODES.envelope);
        } else if (chosenChoice === "custom") {
          if (obCustomSplit.reduce((a, b) => a + b, 0) !== 100) {
            alert(t("spErr"));
            return;
          }
          await setBudgetMode(BUDGET_MODES.split);
          await updateSettings({ split: [...obCustomSplit] });
        } else {
          await setBudgetMode(BUDGET_MODES.split);
          await updateSettings({ split: [60, 20, 20] });
        }
      }
      if (step === 3) {
        const inc = +($("obInc")?.value || 0);
        if (inc > 0) {
          const curL = await loadLedger();
          const targetAcc = curL.accounts.find((a) => a.id === DEFAULT_ACCOUNT_IDS.bank && !a.archived)
            || curL.accounts.find((a) => !a.archived);
          await addIncome({
            amount: inc,
            account: targetAcc?.id,
            date: todayStr(),
            note: t("txIncome"),
            carry: true,
          });
        }
        await finish();
        return;
      }
      step++;
      draw();
      return;
    }
    if (e.target.closest("[data-osk]")) {
      await finish();
    }
  };

  draw();
  return true;
}
