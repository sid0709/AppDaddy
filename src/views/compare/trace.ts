/** The main chart: every compared application over the selected range. */

import { P, TIME_TICKS, VALUE_TICKS, average, chart, known, maximum } from "../../core/charts";
import { fmtDuration } from "../../core/format";
import { METRIC_KEYS, POINTS, metrics, type Model } from "../../core/model";
import type { State, TraceMode } from "../../core/state";
import type { Values } from "../../core/types";
import { html, type Html } from "../../ui/dom";
import { EYEBROW, MONO, card, rangeButtons, segment } from "../shared";
import type { Comparison, Running } from "./context";

const WIDTH = 1000;
const HEIGHT = 280;
const LAST = POINTS - 1;
const TAG_GAP = 21;

const MODES: [TraceMode, string][] = [
  ["lines", "Lines"],
  ["stack", "Stacked"],
  ["share", "Share %"],
];

export const timeLabels = (step: number): string[] =>
  [0, 1, 2, 3, 4, 5, 6].map((index) =>
    index === 6 ? "NOW" : `−${fmtDuration(step * LAST * (1 - index / 6))}`,
  );

/** How long ago a history bucket is, as the charts label it. */
export const age = (index: number, step: number): string =>
  index === LAST ? "now" : `T−${fmtDuration((LAST - index) * step)}`;

const height = (value: number, max: number): number => HEIGHT - 2 - (value / max) * (HEIGHT - 4);

interface Plot {
  areas: Html[];
  lines: Html[];
  /** What each application's marker and tag sit on. */
  heights: Values[];
  max: number;
}

function area(path: string, fill: string, opacity: string): Html {
  return html`<path d="${path}" data-tween="950" style="d: path('${path}'); fill: ${fill}; fill-opacity: ${opacity}; transition: d 0.95s linear, fill-opacity 0.4s"></path>`;
}

function line(path: string, average: string, color: string, averageOpacity: string): Html[] {
  return [
    html`<path d="${average}" fill="none" style="stroke: ${color}; opacity: ${averageOpacity}; transition: opacity 0.4s" stroke-width="1" stroke-dasharray="5 6" vector-effect="non-scaling-stroke"></path>`,
    html`<path d="${path}" data-tween="950" fill="none" style="d: path('${path}'); stroke: ${color}; transition: d 0.95s linear" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"></path>`,
  ];
}

function linePlot(running: Running[]): Plot {
  const max = maximum(running.flatMap((item) => known(item.values)), 1e-6) * 1.12;
  const paths = running.map((item) => chart(item.values, WIDTH, HEIGHT, max));
  return {
    areas: running.map((item, index) =>
      area(paths[index].area, `url(#trg${item.position + 1})`, "1"),
    ),
    lines: running.flatMap((item, index) => {
      const mean = P(height(average(known(item.values)), max));
      return line(paths[index].line, `M0 ${mean} H${WIDTH}`, item.slot, "0.6");
    }),
    heights: running.map((item) => item.values),
    max,
  };
}

/** Bands piled on each other, either as amounts or as shares of the whole. */
function stackedPlot(running: Running[], share: boolean): Plot {
  const totals = Array.from({ length: POINTS }, (_, index) =>
    running.reduce((sum, item) => sum + (item.values[index] ?? 0), 0),
  );
  const starts = running.map((item) => item.values.findIndex((value) => value !== null));
  const start = Math.min(LAST, ...starts.filter((index) => index >= 0));
  const max = share ? 100 : maximum(totals, 1e-6) * 1.08;

  const point = (values: number[], index: number) => {
    const at = Math.max(index, start);
    return `${P((at / LAST) * WIDTH)},${P(height(values[at], max))}`;
  };

  const plot: Plot = { areas: [], lines: [], heights: [], max };
  let base = Array<number>(POINTS).fill(0);
  for (const item of running) {
    const top = base.map((floor, index) => {
      const value = item.values[index] ?? 0;
      return floor + (share ? (totals[index] > 0 ? (value / totals[index]) * 100 : 0) : value);
    });
    const upper = top.map((_, index) => point(top, index));
    const lower = base.map((_, index) => point(base, index)).reverse();
    plot.areas.push(area(`M${upper.join(" L")} L${lower.join(" L")} Z`, item.slot, "0.42"));
    plot.lines.push(...line(`M${upper.join(" L")}`, "M0 0", item.slot, "0"));
    plot.heights.push(top.map((value, index) => (index < start ? null : value)));
    base = top;
  }
  return plot;
}

export function trace(model: Model, state: State, comparison: Comparison): Html {
  const { metric, unavailable } = comparison;
  const info = metrics(model.dedupe);

  const modes = MODES.map(([mode, label]) => {
    const option = segment(state.traceMode === mode);
    return html`<button data-act="traceMode" data-arg="${mode}" aria-pressed="${option.pressed}" style="min-height: 32px; padding: 0 12px; border: none; border-radius: 99px; font-size: 12.5px; font-weight: 500; background: ${option.bg}; color: ${option.fg}; transition: background 0.25s, color 0.25s">${label}</button>`;
  });
  const choices = METRIC_KEYS.map((key) => {
    const option = segment(state.compareMetric === key);
    return html`<button data-act="compareMetric" data-arg="${key}" aria-pressed="${option.pressed}" style="min-height: 32px; padding: 0 12px; border: none; border-radius: 99px; font-size: 12.5px; font-weight: 500; background: ${option.bg}; color: ${option.fg}; transition: background 0.25s, color 0.25s">${info[key].label}</button>`;
  });
  const group = "display: flex; padding: 4px; gap: 2px; background: var(--card2); border: 1px solid var(--line); border-radius: 99px";

  return html`<section class="rise" data-key="trace" aria-label="Comparison trace" style="flex: 999 1 600px; min-width: 0; padding: 18px 20px; display: flex; flex-direction: column; gap: 12px; ${card(30)}">
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px">
<div style="flex: 1 1 200px"><div style="${EYEBROW}">Trace · ${metric.unit}</div><h2 style="margin: 2px 0 0; font-size: 17px; font-weight: 600">${metric.label} · last ${comparison.range}</h2></div>
<div role="group" aria-label="Chart mode" style="${group}">${modes}</div>
<div role="group" aria-label="Metric to compare" style="${group}">${choices}</div>
<div role="group" aria-label="Time range" style="${group}">${rangeButtons({ selected: state.range, size: "min-height: 32px; min-width: 40px; font-size: 12px", padding: "0 9px" })}</div>
</div>
${
  unavailable
    ? html`<div data-key="unavailable" style="height: 300px; display: flex; align-items: center; justify-content: center; text-align: center; border: 1px dashed var(--line2); border-radius: 20px; font-size: 13px; color: var(--tx2); padding: 0 24px">${unavailable}</div>`
    : plotted(model, state, comparison)
}
</section>`;
}

function plotted(model: Model, state: State, comparison: Comparison): Html[] {
  const { running, metric } = comparison;
  const mode = state.traceMode;
  const step = model.step;
  const plot = mode === "lines" ? linePlot(running) : stackedPlot(running, mode === "share");
  const hover = state.hover ?? LAST;
  const hoverX = `${P((hover / LAST) * 100)}%`;

  const shareAt = (position: number, index: number): number => {
    const total = running.reduce((sum, item) => sum + (item.values[index] ?? 0), 0);
    return total > 0 ? ((running[position].values[index] ?? 0) / total) * 100 : 0;
  };

  const markers = running.flatMap((item, position) => {
    const value = plot.heights[position][hover];
    if (value === null) return [];
    const top = P((height(value, plot.max) / HEIGHT) * 100);
    return [
      html`<span aria-hidden="true" style="position: absolute; left: ${hoverX}; top: ${top}%; width: 9px; height: 9px; margin: -6.5px 0 0 -6.5px; border-radius: 50%; background: var(--card); border: 2px solid ${item.slot}; transition: top 0.9s ease"></span>`,
    ];
  });

  // Tags on the right edge, spread so that close values stay readable.
  const tags = running
    .flatMap((item, position) => {
      const value = plot.heights[position][LAST];
      return value === null ? [] : [{ item, position, y: height(value, plot.max) }];
    })
    .sort((a, b) => a.y - b.y);
  for (let index = 1; index < tags.length; index++) {
    tags[index].y = Math.max(tags[index].y, tags[index - 1].y + TAG_GAP);
  }
  for (let index = tags.length - 1; index >= 0; index--) {
    const limit = index === tags.length - 1 ? HEIGHT - 4 : tags[index + 1].y - TAG_GAP;
    tags[index].y = Math.max(8, Math.min(tags[index].y, limit));
  }

  const events = running.flatMap((item) => {
    const counts = model.frame?.series[item.id]?.count ?? [];
    const marks: Html[] = [];
    for (let index = 1; index < POINTS; index++) {
      const now = counts[index];
      const before = counts[index - 1];
      if (now == null || before == null || now === before) continue;
      const change = Math.round(now - before);
      if (change === 0) continue;
      const count = Math.abs(change);
      const what = `${count} process${count > 1 ? "es" : ""} ${change > 0 ? "started" : "exited"}`;
      const title = `${item.name}: ${what} (${age(index, step)})`;
      marks.push(
        html`<span title="${title}" style="position: absolute; left: ${P((index / LAST) * 100)}%; top: 5px; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 1px; ${MONO}; font-size: 9.5px; color: var(--tx2); transition: left 0.95s linear"><span aria-hidden="true" style="width: 7px; height: 7px; border-radius: 2px; transform: rotate(45deg); background: ${item.slot}; opacity: 0.9"></span></span>`,
      );
    }
    return marks;
  });

  const readout = running
    .map((item, position) => ({ item, position, value: item.values[hover] }))
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1))
    .map(({ item, position, value }) => {
      const text =
        value === null
          ? "—"
          : mode === "share"
            ? `${shareAt(position, hover).toFixed(1)}% · ${metric.format(value)}`
            : metric.format(value);
      return html`<span style="display: inline-flex; align-items: center; gap: 8px; font-size: 12.5px"><span aria-hidden="true" style="width: 8px; height: 8px; border-radius: 50%; background: ${item.slot}"></span><span style="color: var(--tx2)">${item.name}</span><span style="${MONO}; font-weight: 500">${text}</span></span>`;
    });

  const yLabels = [1, 0.75, 0.5, 0.25, 0].map((fraction) =>
    fraction === 0
      ? "0"
      : mode === "share"
        ? `${Math.round(100 * fraction)}%`
        : metric.format(plot.max * fraction),
  );

  const when = hover === LAST ? "NOW" : age(hover, step);
  const corner = (position: string, borders: string) =>
    html`<span aria-hidden="true" style="position: absolute; ${position}; width: 14px; height: 14px; ${borders}"></span>`;
  const edge = "1.5px solid var(--tick)";

  return [
    html`<div data-key="readout" style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; min-height: 40px; padding: 8px 14px; background: var(--card2); border: 1px solid var(--line); border-radius: 14px">
<span style="${MONO}; font-size: 11px; font-weight: 600; letter-spacing: 0.12em; color: var(--accTx); min-width: 130px">${when} · ${metric.label.toUpperCase()}</span>
${readout}
<span style="flex: 1"></span>
<span class="hide-sm" style="font-size: 11.5px; color: var(--tx3)">Hover the trace to scrub</span>
</div>`,
    html`<div data-key="plot" style="display: flex; gap: 10px; margin-top: 8px">
<div class="ylab" aria-hidden="true" style="flex: none; width: 60px; height: 280px; display: flex; flex-direction: column; justify-content: space-between; ${MONO}; font-size: 10.5px; color: var(--tx3); text-align: right; margin: -6px 0">
${yLabels.map((label) => html`<span>${label}</span>`)}
</div>
<div data-trace style="position: relative; flex: 1; min-width: 0; height: 280px; margin-right: 78px; cursor: crosshair">
${corner("left: -6px; top: -6px", `border-left: ${edge}; border-top: ${edge}`)}
${corner("right: -6px; top: -6px", `border-right: ${edge}; border-top: ${edge}`)}
${corner("left: -6px; bottom: -6px", `border-left: ${edge}; border-bottom: ${edge}`)}
${corner("right: -6px; bottom: -6px", `border-right: ${edge}; border-bottom: ${edge}`)}
<div aria-hidden="true" style="position: absolute; inset: 0; overflow: hidden; pointer-events: none"><div class="scan" style="position: absolute; inset: 0"><div style="position: absolute; top: 0; bottom: 0; left: 0; width: 90px; background: linear-gradient(90deg, transparent, var(--accSoft))"></div></div></div>
<svg class="layer" viewBox="0 0 1000 280" width="100%" height="280" preserveAspectRatio="none" role="img" aria-label="${metric.label} · last ${comparison.range}" style="position: relative; display: block; overflow: visible">
<defs>${[1, 2, 3, 4, 5, 6].map(
      (slot) =>
        html`<linearGradient id="trg${slot}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color: var(--s${slot}); stop-opacity: 0.32"></stop><stop offset="1" style="stop-color: var(--s${slot}); stop-opacity: 0"></stop></linearGradient>`,
    )}</defs>
<path d="M0 70 H1000 M0 140 H1000 M0 210 H1000" style="stroke: var(--tickSoft)" stroke-width="1" stroke-dasharray="2 6" vector-effect="non-scaling-stroke"></path>
<path d="${VALUE_TICKS}" style="stroke: var(--tick)" stroke-width="1" vector-effect="non-scaling-stroke"></path>
<g>${plot.areas}</g>
<g>${plot.lines}</g>
</svg>
<div aria-hidden="true" style="position: absolute; top: -6px; bottom: -6px; left: ${hoverX}; width: 0; border-left: 1px solid var(--acc)"></div>
<div aria-hidden="true" style="position: absolute; top: -12px; left: ${hoverX}; transform: translateX(-50%); width: 0; height: 0; border-left: 5px solid transparent; border-right: 5px solid transparent; border-top: 7px solid var(--acc)"></div>
${markers}
${tags.map(
      ({ item, position, y }) =>
        html`<div style="position: absolute; left: calc(100% + 10px); top: ${P(y)}px; transform: translateY(-50%); display: flex; align-items: center; gap: 6px; padding: 2px 8px 2px 6px; background: var(--card2); border: 1px solid var(--line2); border-radius: 6px; ${MONO}; font-size: 10.5px; white-space: nowrap; transition: top 0.9s ease"><span aria-hidden="true" style="width: 6px; height: 6px; border-radius: 50%; background: ${item.slot}"></span>${mode === "share" ? `${shareAt(position, LAST).toFixed(0)}%` : metric.format(item.values[LAST] ?? 0)}</div>`,
    )}
</div>
</div>`,
    html`<div data-key="events" style="display: flex; gap: 10px; align-items: stretch">
<div class="ylab" title="Each marker is a process starting or exiting inside a compared app" style="flex: none; width: 60px; text-align: right; ${MONO}; font-size: 9.5px; letter-spacing: 0.1em; color: var(--tx3); padding-top: 9px">PROCESS<br>EVENTS</div>
<div style="position: relative; flex: 1; min-width: 0; height: 30px; margin-right: 78px; border-top: 1px dashed var(--line2)">${events}</div>
</div>`,
    html`<div data-key="time" style="padding: 0 78px 0 70px; display: flex; flex-direction: column; gap: 4px">
<svg viewBox="0 0 600 10" width="100%" height="10" preserveAspectRatio="none" aria-hidden="true"><path d="${TIME_TICKS.minor}" style="stroke: var(--tickSoft)" stroke-width="1" vector-effect="non-scaling-stroke"></path><path d="${TIME_TICKS.major}" style="stroke: var(--tick)" stroke-width="1" vector-effect="non-scaling-stroke"></path></svg>
<div style="display: flex; justify-content: space-between; ${MONO}; font-size: 10.5px; color: var(--tx3)">${timeLabels(step).map((label) => html`<span>${label}</span>`)}</div>
</div>`,
  ];
}
