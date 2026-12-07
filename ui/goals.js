// FlousPay v12.0 — ui/goals.js
// Savings goals / jars with circular SVG progress rings, linked savings accounts, opId contributions, and empty-state CTA.
import { addGoal, contributeToGoal, removeRecord, goalProgress, newOpId, todayStr } from "../finance.js";
import { t, esc, fmt } from "./i18n.js";
import { celebrate, toast } from "./modals.js";

const $ = (id) => document.getElementById(id);
const RING_R = 21;
const RING_C = 2 * Math.PI * RING_R;

function progressRing(pct, color) {
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = RING_C * (1 - clamped / 100);
  return `
    <svg class="ring-svg" viewBox="0 0 52 52" aria-hidden="true">
      <circle class="ring-bg" cx="26" cy="26" r="${RING_R}"/>
      <circle class="ring-arc" cx="26" cy="26" r="${RING_R}" stroke="${color}" stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/>
    </svg>
  `;
}

export function renderGoalsTab(L) {
  const savAccs = L.accounts.filter((a) => !a.archived);
  if ($("gAcc")) {
    const prev = $("gAcc").value;
    $("gAcc").innerHTML = `<option value="">—</option>` + savAccs.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} (${esc(a.currency)})</option>`).join("");
    if (prev) $("gAcc").value = prev;
  }

  const gl = $("gl");
  if (!gl) return;
  gl.innerHTML = L.goals.length ? L.goals.map((g) => {
    const p = goalProgress(g);
    const linked = g.account ? L.accById.get(g.account) : null;
    const ringCol = p.pct >= 100 ? "var(--ok)" : "var(--pr)";
    return `
      <div class="card">
        <div class="ring-row">
          ${progressRing(p.pct, ringCol)}
          <div style="flex:1;min-width:0">
            <div class="row" style="border:0;padding:0">
              <b>${esc(g.name)}${linked ? ` <span class="mu">(${esc(linked.name)})</span>` : ""}</b>
              <button type="button" class="btn d" data-xg="${esc(g.id)}">${esc(t("del"))}</button>
            </div>
            <div class="row" style="border:0;padding:2px 0 0">
              <span class="nm">${esc(fmt(p.saved))} / ${esc(fmt(p.target))}</span>
              <span class="mu nm">${p.pct.toFixed(0)}%</span>
            </div>
          </div>
        </div>
        <div class="mi">
          <input type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="${esc(t("amtPh"))}" id="g${esc(g.id)}">
          <button type="button" class="btn" data-dep="${esc(g.id)}">${esc(t("dep"))}</button>
        </div>
      </div>
    `;
  }).join("") : `
    <div class="card empty-card">
      <p>${esc(t("noG"))}</p>
      <button type="button" class="btn g" data-focus-goal="1">${esc(t("emptyGoalCta"))}</button>
    </div>
  `;
}

export function wireGoalsHandlers({ onRefresh }) {
  $("fg")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("gN")?.value.trim() || "";
    const target = +($("gT")?.value || 0);
    const saved = +($("gS")?.value || 0);
    const account = $("gAcc")?.value || undefined;
    if (!name || !(target > 0)) return;
    const btn = e.target.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await addGoal({ name, target, saved, account });
      e.target.reset();
      await onRefresh();
    } catch (err) {
      alert(err?.message || err?.code || "Error");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $("s-g")?.addEventListener("click", async (e) => {
    if (e.target.closest("[data-focus-goal]")) {
      $("gN")?.focus();
      return;
    }

    const xg = e.target.closest("[data-xg]");
    if (xg) {
      if (!confirm(t("delG"))) return;
      await removeRecord("goal", xg.dataset.xg);
      await onRefresh();
      return;
    }

    const dep = e.target.closest("[data-dep]");
    if (dep) {
      const id = dep.dataset.dep;
      const inp = $("g" + id);
      const v = +(inp?.value || 0);
      if (!(v > 0)) { inp?.focus(); toast(t("enter")); return; }
      dep.disabled = true;
      try {
        const res = await contributeToGoal(id, v, { date: todayStr(), opId: newOpId() });
        const p = goalProgress(res.goal);
        if (p.pct >= 100) celebrate("🎉 " + res.goal.name);
        else toast("✅");
        await onRefresh();
      } catch (err) {
        alert(err?.message || err?.code || "Error");
      } finally {
        dep.disabled = false;
      }
    }
  });
}
