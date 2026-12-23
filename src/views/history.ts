/** The History view: one line per application over the selected range. */

import { average, chart, known, maximum } from "../core/charts";
import { METRIC_KEYS, RANGE_LABELS, history, metrics, type Model } from "../core/model";
import type { State } from "../core/state";
import { html, type Html } from "../ui/dom";
import { MONO, EYEBROW, card, rangeButtons, segment } from "./shared";

/** More lines than this stop being readable, so the rest start switched off. */
const LINE_LIMIT = 12;
const BUSIEST = 10;

/** The applications drawn until the user chooses otherwise. */
export function defaultLines(model: Model, state: State): Set<string> {
  if (model.apps.length <= LINE_LIMIT) return new Set(model.apps.map((app) => app.id));
  const ranked = model.apps
    .map((app) => ({
      id: app.id,
      average: average(known(history(model.frame?.series[app.id], state.metric, model.dedupe))),
    }))
    .sort((a, b) => b.average - a.average);
  return new Set(ranked.slice(0, BUSIEST).map((entry) => entry.id));
}

/** Lets a long name such as "CoreDeviceExtensions" wrap between its words. */
function breakable(name: string): string {
  return name.replace(/(\p{Ll})(\p{Lu})/gu, "$1\u200b$2");
}

export function isLineHidden(state: State, shown: Set<string>, id: string): boolean {
  return state.hidden[id] ?? !shown.has(id);
}

export function historyView(model: Model, state: State, shown: Set<string>): Html {
  const info = metrics(model.dedupe);
  const metric = info[state.metric];
  const range = RANGE_LABELS[state.range];
  const unavailable = state.metric === "net" && model.netOff;

  const lines = model.apps.map((app) => ({
    app,
    values: history(model.frame?.series[app.id], state.metric, model.dedupe),
    hidden: isLineHidden(state, shown, app.id),
  }));
  const visible = lines.filter((entry) => !entry.hidden);
  const scale = maximum(visible.flatMap((entry) => known(entry.values)), 1e-6) * 1.1;
  const paths = visible.map((entry) => {
    const path = chart(entry.values, 1000, 300, scale).line;
    return html`<path d="${path}" data-tween="950" fill="none" style="d: path('${path}'); stroke: ${entry.app.color}; transition: d 0.95s linear" stroke-width="1.8" vector-effect="non-scaling-stroke" stroke-linejoin="round"></path>`;
  });

  const group = "display: flex; padding: 4px; gap: 2px; background: var(--card2); border: 1px solid var(--line); border-radius: 99px";

  return html`<div data-key="view-history" style="display: flex; flex-direction: column; gap: 14px">
<section class="rise" style="padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; ${card(30)}">
<div style="display: flex; flex-wrap: wrap; gap: 10px; align-items: center">
<div style="flex: 1 1 220px"><div style="${EYEBROW}">All applications · peak ${metric.format(scale / 1.1)}</div><h2 style="margin: 2px 0 0; font-size: 17px; font-weight: 600">${metric.label} by application, last ${range}</h2></div>
<div role="group" aria-label="Metric" style="${group}">
${METRIC_KEYS.map((key) => {
  const option = segment(state.metric === key);
  return html`<button data-act="metric" data-arg="${key}" aria-pressed="${option.pressed}" style="min-height: 34px; padding: 0 14px; border: none; border-radius: 99px; font-size: 13px; font-weight: 500; background: ${option.bg}; color: ${option.fg}; transition: background 0.25s, color 0.25s">${info[key].label}</button>`;
})}
</div>
<div role="group" aria-label="Time range" style="${group}">
${rangeButtons({ selected: state.range, size: "min-height: 34px; min-width: 44px; font-size: 12px", padding: "0 10px" })}
</div>
</div>
<svg class="layer" viewBox="0 0 1000 300" width="100%" height="300" preserveAspectRatio="none" role="img" aria-label="Usage over time per application">
<path d="M0 75 H1000 M0 150 H1000 M0 225 H1000" style="stroke: var(--tickSoft)" stroke-dasharray="2 6" vector-effect="non-scaling-stroke"></path>
<g>${paths}</g>
</svg>
<div style="display: flex; justify-content: space-between; ${MONO}; font-size: 10.5px; color: var(--tx3)"><span>−${range}</span><span>NOW</span></div>
</section>
<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); gap: 10px">
${lines.map(
  ({ app, values, hidden }) => html`<button data-key="line-${app.id}" data-act="line" data-arg="${app.id}" aria-pressed="${hidden ? "false" : "true"}" style="min-width: 0; display: flex; align-items: center; gap: 10px; min-height: 52px; padding: 0 16px; border: 1px solid var(--line); border-radius: 20px; background: var(--card); text-align: left; opacity: ${hidden ? "0.45" : "1"}; transition: opacity 0.3s">
<span aria-hidden="true" style="width: 16px; height: 3px; border-radius: 2px; background: ${app.color}"></span>
<span style="flex: 1; min-width: 0; overflow-wrap: anywhere; font-size: 13px; font-weight: 600">${breakable(app.name)}</span>
<span style="${MONO}; font-size: 11.5px; color: var(--tx2)">avg ${unavailable ? "n/a" : metric.format(average(known(values)))}</span>
</button>`,
)}
</div>
</div>`;
}
