/** Resource footprint radar, distribution box plots and the activity heatmap. */

import { BOX_TICKS, P, average, known, maximum } from "../../core/charts";
import { fmtMem, pct } from "../../core/format";
import { history, type Model } from "../../core/model";
import { html, type Html } from "../../ui/dom";
import { EYEBROW, MONO, card } from "../shared";
import type { Comparison, Running } from "./context";
import { age, timeLabels } from "./trace";

const CENTER_X = 170;
const CENTER_Y = 150;
const RADIUS = 100;

/** A point on axis `axis` of six, `reach` of the way out. */
function spoke(axis: number, reach: number): [number, number] {
  const angle = ((-90 + axis * 60) * Math.PI) / 180;
  return [
    CENTER_X + RADIUS * reach * Math.cos(angle),
    CENTER_Y + RADIUS * reach * Math.sin(angle),
  ];
}

function hexagon(reach: number): string {
  let path = "";
  for (let axis = 0; axis < 6; axis++) {
    const [x, y] = spoke(axis, reach);
    path += `${axis ? " L" : "M"}${P(x)} ${P(y)}`;
  }
  return `${path} Z`;
}

const GRID = (() => {
  let spokes = "";
  let ticks = "";
  for (let axis = 0; axis < 6; axis++) {
    const [x, y] = spoke(axis, 1);
    spokes += `M${CENTER_X} ${CENTER_Y} L${P(x)} ${P(y)} `;
    const across = ((-90 + axis * 60 + 90) * Math.PI) / 180;
    for (let step = 1; step < 10; step++) {
      const [tickX, tickY] = spoke(axis, step / 10);
      const half = step % 5 === 0 ? 4 : 2;
      const dx = half * Math.cos(across);
      const dy = half * Math.sin(across);
      ticks += `M${P(tickX - dx)} ${P(tickY - dy)} L${P(tickX + dx)} ${P(tickY + dy)} `;
    }
  }
  return {
    rings: `${hexagon(0.25)} ${hexagon(0.5)} ${hexagon(0.75)}`,
    outer: hexagon(1),
    spokes,
    ticks,
  };
})();

function radar(model: Model, comparison: Comparison): Html {
  const { running } = comparison;
  const over = (item: Running, key: "net" | "disk"): number =>
    average(known(history(model.frame?.series[item.id], key, model.dedupe)));
  const axes: [string, (item: Running) => number][] = [
    ["AVG CPU", (item) => item.avg],
    ["PEAK CPU", (item) => item.peak],
    ["MEMORY", (item) => item.app.mem],
    ["NETWORK", (item) => (model.netOff ? 0 : over(item, "net"))],
    ["DISK", (item) => over(item, "disk")],
    ["PROCESSES", (item) => item.app.procs.length],
  ];
  const limits = axes.map(([, value]) => maximum(running.map(value), 1e-6));

  const shapes = running.map((item) => {
    const points = axes.map(([, value], axis) =>
      spoke(axis, Math.max(0.04, value(item) / limits[axis])),
    );
    return {
      name: item.name,
      color: item.slot,
      path: `M${points.map(([x, y]) => `${P(x)} ${P(y)}`).join(" L")} Z`,
      title: `${item.name} — avg CPU ${pct(item.avg)}, peak ${pct(item.peak)}, memory ${fmtMem(item.app.mem)}, ${item.app.procs.length} processes`,
    };
  });

  return html`<section class="rise lift" data-key="radar" aria-label="Resource profile" style="flex: 1 1 340px; min-width: 0; padding: 18px 20px; display: flex; flex-direction: column; gap: 10px; ${card(30)}">
<div><div style="${EYEBROW}">Profile · 1.0 = highest in set</div><h2 style="margin: 2px 0 0; font-size: 17px; font-weight: 600">Resource footprint</h2></div>
<svg class="layer" viewBox="0 0 340 300" width="100%" role="img" aria-label="Relative resource footprint of ${running.map((item) => item.name).join(", ")}" style="display: block; max-height: 330px; overflow: visible">
<path d="${GRID.rings}" fill="none" style="stroke: var(--tickSoft)" stroke-width="1"></path>
<path d="${GRID.outer}" fill="none" style="stroke: var(--tick)" stroke-width="1"></path>
<path d="${GRID.spokes}" style="stroke: var(--tickSoft)" stroke-width="1"></path>
<path d="${GRID.ticks}" style="stroke: var(--tick)" stroke-width="1"></path>
<g>${shapes.map(
    (shape) =>
      html`<path d="${shape.path}" data-tween="900" data-ease=".3,1.3,.5,1" style="d: path('${shape.path}'); fill: ${shape.color}; fill-opacity: 0.12; stroke: ${shape.color}; transition: d 0.9s cubic-bezier(.3,1.3,.5,1)" stroke-width="2" stroke-linejoin="round"><title>${shape.title}</title></path>`,
  )}</g>
${axes.map(([name], axis) => {
  const [x, y] = spoke(axis, 1.17);
  const dx = x - CENTER_X;
  const anchor = Math.abs(dx) < 8 ? "middle" : dx > 0 ? "start" : "end";
  return html`<text x="${P(x)}" y="${P(y + 3)}" text-anchor="${anchor}" style="fill: var(--tx2); ${MONO}; font-size: 9.5px; letter-spacing: 0.08em">${axis === 3 && model.netOff ? `${name} (N/A)` : name}</text>`;
})}
<text x="170" y="154" text-anchor="middle" style="fill: var(--tx3); ${MONO}; font-size: 8px">0</text>
</svg>
<div style="display: flex; flex-wrap: wrap; gap: 8px 16px">
${shapes.map(
  (shape) =>
    html`<span style="display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tx2)"><span aria-hidden="true" style="width: 14px; height: 3px; border-radius: 2px; background: ${shape.color}"></span>${shape.name}</span>`,
)}
</div>
</section>`;
}

/** Linear interpolation between the sorted values around quantile `q`. */
function quantile(sorted: number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

function distribution(comparison: Comparison): Html {
  const { running, metric, range } = comparison;
  const scale = maximum(running.flatMap((item) => known(item.values)), 1e-6) * 1.08;
  const left = (value: number) => `${P(Math.min(100, (value / scale) * 100))}%`;

  const rows = running.map((item) => {
    const present = known(item.values);
    const sorted = [...present].sort((a, b) => a - b);
    const mean = average(sorted);
    const deviation = Math.sqrt(average(sorted.map((value) => (value - mean) * (value - mean))));
    const low = sorted[0];
    const high = sorted[sorted.length - 1];
    const first = quantile(sorted, 0.25);
    const third = quantile(sorted, 0.75);
    const median = quantile(sorted, 0.5);
    const now = present[present.length - 1];
    const title = `${item.name}: min ${metric.format(low)}, Q1 ${metric.format(first)}, median ${metric.format(median)}, Q3 ${metric.format(third)}, max ${metric.format(high)}, now ${metric.format(now)}`;
    const whisker = (at: number) =>
      html`<span aria-hidden="true" style="position: absolute; left: ${left(at)}; top: 9px; bottom: 9px; width: 0; border-left: 1.5px solid var(--tx2); transition: left 0.8s ease"></span>`;

    return html`<div style="display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center">
<div class="boxname" style="flex: none; width: 140px; display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600"><span aria-hidden="true" style="width: 10px; height: 10px; border-radius: 50%; background: ${item.slot}"></span>${item.name}</div>
<div title="${title}" style="position: relative; flex: 1 1 200px; min-width: 0; height: 34px">
<span aria-hidden="true" style="position: absolute; left: 0; right: 0; top: 50%; border-top: 1px dashed var(--line2)"></span>
<span aria-hidden="true" style="position: absolute; left: ${left(low)}; width: ${P(((high - low) / scale) * 100)}%; top: 50%; height: 0; border-top: 1.5px solid var(--tx2); transition: left 0.8s ease, width 0.8s ease"></span>
${whisker(low)}
${whisker(high)}
<span aria-hidden="true" style="position: absolute; left: ${left(first)}; width: ${P(Math.max(0.6, ((third - first) / scale) * 100))}%; top: 4px; bottom: 4px; box-sizing: border-box; background: color-mix(in srgb, ${item.slot} 20%, transparent); border: 1.5px solid ${item.slot}; border-radius: 6px; transition: left 0.8s ease, width 0.8s ease"></span>
<span aria-hidden="true" style="position: absolute; left: ${left(median)}; top: 2px; bottom: 2px; width: 2px; margin-left: -1px; background: var(--tx); transition: left 0.8s ease"></span>
<span aria-hidden="true" style="position: absolute; left: ${left(now)}; top: 50%; width: 9px; height: 9px; margin: -6.5px 0 0 -6.5px; transform: rotate(45deg); background: var(--acc); border: 2px solid var(--card); transition: left 0.8s ease"></span>
</div>
<div class="boxstat" style="flex: none; width: 128px; ${MONO}; font-size: 11px; line-height: 1.45; color: var(--tx2)"><div>MED ${metric.format(median)}</div><div>σ ${metric.format(deviation)} · ${mean > 0 ? Math.round((deviation / mean) * 100) : 0}%</div></div>
</div>`;
  });

  const axis = [0, 0.25, 0.5, 0.75, 1].map((fraction) =>
    fraction === 0 ? "0" : metric.format(scale * fraction),
  );

  return html`<section class="rise lift" data-key="distribution" aria-label="Distribution" style="flex: 999 1 460px; min-width: 0; padding: 18px 20px; display: flex; flex-direction: column; gap: 12px; ${card(30)}">
<div><div style="${EYEBROW}">Distribution · ${metric.label.toUpperCase()} · last ${range}</div><h2 style="margin: 2px 0 0; font-size: 17px; font-weight: 600">How steady is each app?</h2></div>
<div style="display: flex; gap: 12px; align-items: flex-end">
<div class="boxname" style="flex: none; width: 140px"></div>
<div style="flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px">
<div style="display: flex; justify-content: space-between; ${MONO}; font-size: 10px; color: var(--tx3)">${axis.map((label) => html`<span>${label}</span>`)}</div>
<svg viewBox="0 0 400 8" width="100%" height="8" preserveAspectRatio="none" aria-hidden="true"><path d="${BOX_TICKS.minor}" style="stroke: var(--tickSoft)" vector-effect="non-scaling-stroke"></path><path d="${BOX_TICKS.major}" style="stroke: var(--tick)" vector-effect="non-scaling-stroke"></path></svg>
</div>
<div class="boxstat" style="flex: none; width: 128px"></div>
</div>
${rows}
<div style="display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 11.5px; color: var(--tx2); padding-top: 4px; border-top: 1px solid var(--line)"><span>Box: middle 50%</span><span>Bar: median</span><span>Whiskers: min to max</span><span style="display: inline-flex; align-items: center; gap: 6px"><span aria-hidden="true" style="width: 8px; height: 8px; transform: rotate(45deg); background: var(--acc)"></span>Now</span><span>σ: spread, % of mean</span></div>
</section>`;
}

function heatmap(model: Model, comparison: Comparison): Html {
  const { running, metric, range } = comparison;
  const high = maximum(running.flatMap((item) => known(item.values)), 1e-6);
  const low = running
    .flatMap((item) => known(item.values))
    .reduce((least, value) => Math.min(least, value), high);
  const span = Math.max(1e-6, high - low);
  const step = model.step;

  return html`<section class="rise lift" data-key="heat" aria-label="Activity heatmap" style="padding: 18px 20px; display: flex; flex-direction: column; gap: 10px; ${card(30)}">
<div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 10px">
<div><div style="${EYEBROW}">Activity · ${metric.label.toUpperCase()} · last ${range}</div><h2 style="margin: 2px 0 0; font-size: 17px; font-weight: 600">When each app was busy</h2></div>
<div style="display: flex; align-items: center; gap: 8px; ${MONO}; font-size: 10.5px; color: var(--tx3)"><span>${metric.format(low)}</span><span aria-hidden="true" style="width: 120px; height: 8px; border-radius: 99px; background: linear-gradient(90deg, color-mix(in srgb, var(--heat) 8%, var(--card2)), var(--heat))"></span><span>${metric.format(high)}</span></div>
</div>
${running.map(
  (item) => html`<div data-key="heat-${item.id}" style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px">
<div class="boxname" style="flex: none; width: 140px; display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600"><span aria-hidden="true" style="width: 10px; height: 10px; border-radius: 50%; background: ${item.slot}"></span>${item.name}</div>
<div style="flex: 1 1 260px; min-width: 0; display: grid; grid-template-columns: repeat(60, minmax(0, 1fr)); gap: 2px">
${item.values.map((value, index) => {
  const when = age(index, step);
  if (value === null) {
    return html`<span title="${item.name} · ${when} · no data" style="height: 22px; border-radius: 3px; background: var(--card2); transition: background 0.6s"></span>`;
  }
  const heat = Math.round(8 + 92 * Math.pow(Math.max(0, value - low) / span, 1.1));
  return html`<span title="${item.name} · ${when} · ${metric.format(value)}" style="height: 22px; border-radius: 3px; background: color-mix(in srgb, var(--heat) ${heat}%, var(--card2)); transition: background 0.6s"></span>`;
})}
</div>
</div>`,
)}
<div data-key="heat-axis" style="display: flex; gap: 12px"><div class="boxname" style="flex: none; width: 140px"></div><div style="flex: 1; display: flex; justify-content: space-between; ${MONO}; font-size: 10.5px; color: var(--tx3)">${timeLabels(step).map((label) => html`<span>${label}</span>`)}</div></div>
</section>`;
}

export function analytics(model: Model, comparison: Comparison): Html[] {
  return [
    html`<div data-key="profile-row" style="display: flex; flex-wrap: wrap; gap: 14px; align-items: stretch">
${radar(model, comparison)}
${distribution(comparison)}
</div>`,
    heatmap(model, comparison),
  ];
}
