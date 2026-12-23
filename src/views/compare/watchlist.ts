/** The chips of compared applications and the picker that fills them. */

import { QUICK_SETS, appColor, initial } from "../../core/catalog";
import { fmtMem, pct } from "../../core/format";
import { tint, type Model } from "../../core/model";
import type { State } from "../../core/state";
import type { InstalledApp } from "../../core/types";
import { flag, html, type Html } from "../../ui/dom";
import { MONO, card } from "../shared";
import { WATCH_LIMIT, halo, type Comparison } from "./context";

/** Installed applications listed before the user has to search. */
const IDLE_LIMIT = 12;

export function watchlist(
  model: Model,
  state: State,
  comparison: Comparison,
  installed: InstalledApp[],
): Html {
  const { watched, metric } = comparison;
  const open = state.pickOpen;
  return html`<section class="rise" data-key="watchlist" aria-label="Watchlist" style="animation-delay: 60ms; padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; ${card(28)}">
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px">
<div style="${MONO}; font-size: 11px; font-weight: 500; letter-spacing: 0.14em; text-transform: uppercase; color: var(--tx3); padding: 0 6px 0 8px">Watchlist ${watched.length}/${WATCH_LIMIT}</div>
${watched.map((item) => {
  const value = !item.app
    ? "Not running"
    : state.compareMetric === "net" && model.netOff
      ? "network unavailable"
      : metric.format(metric.now(item.app));
  return html`<div class="chip" style="display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 6px 0 14px; background: var(--card2); border: 1px solid var(--line); border-radius: 99px">
<span aria-hidden="true" style="width: 10px; height: 10px; border-radius: 50%; background: ${item.slot}; box-shadow: 0 0 0 3px ${halo(item.slot)}"></span>
<span style="font-size: 13px; font-weight: 600">${item.name}</span>
<span style="${MONO}; font-size: 12px; color: ${item.app ? "var(--tx2)" : "var(--accTx)"}">${value}</span>
<button data-act="watch" data-arg="${item.id}" aria-label="Remove ${item.name} from comparison" style="width: 32px; height: 32px; border: none; border-radius: 50%; background: transparent; color: var(--tx3); display: flex; align-items: center; justify-content: center"><svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2 2l8 8 M10 2l-8 8"></path></svg></button>
</div>`;
})}
<button data-act="picker" aria-expanded="${open ? "true" : "false"}" style="display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 18px; border: 1px dashed var(--line2); border-radius: 99px; background: ${open ? "var(--card2)" : "transparent"}; color: var(--tx); font-size: 13px; font-weight: 600"><svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M7 2v10 M2 7h10"></path></svg>${open ? "Close picker" : "Add applications"}</button>
</div>
${open ? picker(model, state, installed) : null}
</section>`;
}

interface Entry {
  id: string;
  name: string;
  running: boolean;
  status: string;
}

/** Running applications first, then installed ones that are not running. */
export function candidates(model: Model, installed: InstalledApp[]): Entry[] {
  const running: Entry[] = model.apps
    .filter((app) => app.kind !== "orphan" && app.kind !== "system")
    .map((app) => ({
      id: app.id,
      name: app.name,
      running: true,
      status: `${pct(app.cpu)} CPU · ${fmtMem(app.mem)}`,
    }));
  const taken = new Set(running.flatMap((entry) => [entry.id, entry.name.toLowerCase()]));
  const idle: Entry[] = installed
    .filter((app) => !taken.has(app.id) && !taken.has(app.name.toLowerCase()))
    .map((app) => ({ id: app.id, name: app.name, running: false, status: "" }));
  return [...running, ...idle];
}

function picker(model: Model, state: State, installed: InstalledApp[]): Html {
  const watch = state.watch ?? [];
  const chosen = new Set(watch.map((entry) => entry.id));
  const full = watch.length >= WATCH_LIMIT;
  const all = candidates(model, installed);
  // Something watched but uninstalled must still be possible to untick.
  for (const entry of watch) {
    if (!all.some((candidate) => candidate.id === entry.id)) {
      all.push({ id: entry.id, name: entry.name, running: false, status: "" });
    }
  }

  const query = state.pickQuery.trim().toLowerCase();
  const matching = all.filter((entry) => !query || entry.name.toLowerCase().includes(query));
  const running = matching.filter((entry) => entry.running);
  let idle = matching.filter((entry) => !entry.running);
  const hasIdle = idle.length > 0;
  let hidden = 0;
  if (!query && idle.length > IDLE_LIMIT) {
    idle = [...idle].sort((a, b) => Number(chosen.has(b.id)) - Number(chosen.has(a.id)));
    hidden = idle.length - IDLE_LIMIT;
    idle = idle.slice(0, IDLE_LIMIT);
  }

  const item = (entry: Entry): Html => {
    const on = chosen.has(entry.id);
    const color = model.byId.get(entry.id)?.color ?? appColor(entry.id, entry.name, "bundle");
    const note = entry.running
      ? html`<span style="${MONO}; font-size: 11px; color: var(--tx3)">${entry.status}</span>`
      : html`<span style="font-size: 11px; color: var(--accTx)">Tracking starts when it launches</span>`;
    return html`<label style="display: flex; align-items: center; gap: 10px; min-height: 52px; padding: 0 14px; background: ${on ? "var(--card2)" : "transparent"}; border: 1px ${entry.running ? "solid" : "dashed"} ${on ? "var(--sel)" : "var(--line)"}; border-radius: 18px; cursor: pointer; opacity: ${!on && full ? "0.5" : "1"}">
<input type="checkbox" data-change="watch" data-arg="${entry.id}"${flag("checked", on)}${flag("disabled", !on && full)} style="width: 18px; height: 18px; margin: 0; accent-color: var(--sel)">
<span aria-hidden="true" style="flex: none; width: 28px; height: 28px; border-radius: 9px; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 12px; background: ${tint(color)}; color: var(--tx)">${initial(entry.name, "bundle")}</span>
<span style="flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.3"><span style="font-size: 13px; font-weight: 600">${entry.name}</span>${note}</span>
</label>`;
  };

  const grid = "display: grid; grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr)); gap: 8px";
  const heading = `${MONO}; font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--tx3)`;
  return html`<div class="rise" data-key="picker" style="animation-duration: 0.45s; border-top: 1px solid var(--line); padding-top: 14px; display: flex; flex-direction: column; gap: 12px">
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px">
<label for="pq" style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0)">Find an application</label>
<input id="pq" value="${state.pickQuery}" data-input="pickQuery" placeholder="Find an application" autocomplete="off" spellcheck="false" style="flex: 1 1 220px; min-height: 42px; box-sizing: border-box; padding: 0 16px; background: var(--input); border: 1px solid var(--line); border-radius: 99px; color: var(--tx); font-size: 13px">
<span style="${MONO}; font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--tx3); margin-left: 6px">Quick sets</span>
${QUICK_SETS.map(
  (set, index) =>
    html`<button data-act="quickSet" data-arg="${index}" style="min-height: 38px; padding: 0 14px; border: 1px solid var(--line2); border-radius: 99px; background: var(--card2); font-size: 12px; font-weight: 600; color: var(--tx)">${set.label}</button>`,
)}
</div>
<div style="${heading}">Running now</div>
<div style="${grid}">${running.map(item)}</div>
${
  hasIdle
    ? html`<div data-key="idle-heading" style="${heading}">Installed, not running</div>
<div data-key="idle-grid" style="${grid}">${idle.map(item)}</div>`
    : null
}
${hidden > 0 ? html`<div data-key="idle-more" style="font-size: 12px; color: var(--tx3)">Search to find ${hidden} more installed applications.</div>` : null}
<div data-key="picker-footer" style="display: flex; flex-wrap: wrap; align-items: center; gap: 12px">
<div style="flex: 1 1 300px; font-size: 12px; color: var(--tx2)">Up to ${WATCH_LIMIT} applications. Each one is measured with all of its helper, renderer and GPU processes.</div>
<button data-act="picker" style="min-height: 42px; padding: 0 22px; border: none; border-radius: 99px; background: var(--sel); color: var(--selTx); font-size: 13px; font-weight: 600">Done</button>
</div>
</div>`;
}
