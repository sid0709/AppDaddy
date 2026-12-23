/** One dial per compared application, with its headline readings. */

import { DIAL, P, RULER, dialAngle, known, maximum, polar, rulerX } from "../../core/charts";
import { fmtMem, fmtShort, pct } from "../../core/format";
import type { Model } from "../../core/model";
import { html, type Html } from "../../ui/dom";
import { MONO, card } from "../shared";
import { halo, type Comparison, type Running, type Watched } from "./context";

export function gauges(model: Model, comparison: Comparison): Html {
  const { watched, running } = comparison;
  const scale = Math.max(10, Math.ceil((maximum(running.map((item) => item.peak)) * 1.25) / 5) * 5);
  const memoryScale = Math.max(
    512,
    Math.ceil(maximum(running.map((item) => item.app.mem)) / 512) * 512,
  );
  return html`<div data-key="gauges" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(250px, 100%), 1fr)); gap: 14px">
${watched.map((item) => {
  const live = running.find((entry) => entry.id === item.id) ?? null;
  return gauge(model, comparison, item, live, scale, memoryScale);
})}
</div>`;
}

function dialLabels(scale: number): Html[] {
  return [0.2, 0.4, 0.6, 0.8].map((fraction) => {
    const [x, y] = polar(49, dialAngle(fraction));
    return html`<text x="${P(x)}" y="${P(y + 3)}" text-anchor="middle" style="fill: var(--tx3); ${MONO}; font-size: 8.5px">${Math.round(scale * fraction)}</text>`;
  });
}

interface Stamp {
  text: string;
  color: string;
}

function stampFor(comparison: Comparison, item: Running): Stamp | null {
  const { lowMem, highCpu, lowCpu } = comparison;
  if (item.id === lowMem?.id) return { text: "LOWEST MEM", color: "var(--ok)" };
  if (item.id === highCpu?.id) return { text: "HIGHEST CPU", color: "var(--warn)" };
  if (item.id === lowCpu?.id) return { text: "LOWEST CPU", color: "var(--ok)" };
  return null;
}

function gauge(
  model: Model,
  comparison: Comparison,
  item: Watched,
  live: Running | null,
  scale: number,
  memoryScale: number,
): Html {
  const fraction = live ? Math.min(1, live.app.cpu / scale) : 0;
  const stamp: Stamp | null = live
    ? stampFor(comparison, live)
    : { text: "STANDBY", color: "var(--accTx)" };
  const subtitle = live
    ? `${live.app.procs.length} PROCESSES · PEAK ${pct(live.peak)}`
    : "NOT RUNNING";
  const value = live ? live.app.cpu.toFixed(1) : "—";
  const unit = live ? `% CPU · SCALE 0–${scale}` : "AWAITING LAUNCH";
  const label = live ? `${item.name} CPU ${value} percent` : `${item.name} is not running`;
  const dash = live ? `${P(Math.max(fraction, 0.002) * 100)} 100` : "0 100";
  const opacity = live ? "1" : "0";
  const needle = live ? P(dialAngle(fraction)) : "-135";
  const peak = live ? P(dialAngle(Math.min(1, live.peak / scale))) : "-135";

  // The dial is two stacked drawings: what moves has its own layer, so the ticks
  // under it are not repainted on every frame.
  return html`<article class="rise lift" data-key="gauge-${item.id}" aria-label="${item.name}" style="animation-delay: ${80 + item.position * 70}ms; padding: 16px 16px 14px; display: flex; flex-direction: column; gap: 10px; ${card(28)}">
<div style="display: flex; align-items: center; gap: 10px">
<span aria-hidden="true" style="width: 10px; height: 10px; border-radius: 50%; background: ${item.slot}; box-shadow: 0 0 0 3px ${halo(item.slot)}"></span>
<div style="flex: 1; min-width: 0"><h2 style="margin: 0; font-size: 15px; font-weight: 600">${item.name}</h2><div style="${MONO}; font-size: 11px; letter-spacing: 0.08em; color: var(--tx3)">${subtitle}</div></div>
${stamp ? html`<span style="${MONO}; font-size: 10px; font-weight: 600; letter-spacing: 0.1em; padding: 4px 8px; border: 1px solid ${stamp.color}; border-radius: 6px; color: ${stamp.color}">${stamp.text}</span>` : null}
</div>
<div style="position: relative">
<svg viewBox="0 0 200 172" width="100%" role="img" aria-label="${label}" style="display: block; max-height: 210px">
<path d="${DIAL.track}" fill="none" style="stroke: var(--tickSoft)" stroke-width="1.5"></path>
<path d="${DIAL.red}" fill="none" style="stroke: var(--warn)" stroke-width="2" opacity="0.8"></path>
<path d="${DIAL.minor}" style="stroke: var(--tickSoft)" stroke-width="1"></path>
<path d="${DIAL.major}" style="stroke: var(--tick)" stroke-width="1.4"></path>
${dialLabels(scale)}
</svg>
<svg class="layer" viewBox="0 0 200 172" width="100%" aria-hidden="true" style="position: absolute; inset: 0; height: 100%">
<path d="${DIAL.track}" pathLength="100" fill="none" style="stroke: ${item.slot}; stroke-dasharray: ${dash}; opacity: ${opacity}; transition: stroke-dasharray 0.9s cubic-bezier(.34,1.3,.5,1)" stroke-width="4" stroke-linecap="round"></path>
<g style="transform: rotate(${peak}deg); transform-origin: 100px 96px; opacity: ${opacity}; transition: transform 0.9s ease"><path d="M100 15 L100 5" style="stroke: var(--acc)" stroke-width="3" stroke-linecap="round"></path></g>
<g style="transform: rotate(${needle}deg); transform-origin: 100px 96px; transition: transform 0.95s cubic-bezier(.34,1.45,.5,1)"><path d="M100 104 L100 34" style="stroke: var(--tx)" stroke-width="2" stroke-linecap="round"></path><path d="M100 34 L100 26" style="stroke: var(--acc)" stroke-width="2" stroke-linecap="round"></path></g>
<circle cx="100" cy="96" r="5.5" style="fill: var(--card2); stroke: var(--tx)" stroke-width="1.5"></circle>
<text x="100" y="148" text-anchor="middle" style="fill: var(--tx); font-family: Inter, sans-serif; font-weight: 300; font-size: 30px; letter-spacing: -0.02em">${value}</text>
<text x="100" y="164" text-anchor="middle" style="fill: var(--tx3); ${MONO}; font-size: 9px; letter-spacing: 0.14em">${unit}</text>
</svg>
</div>
${live ? readings(model, comparison, live, memoryScale) : html`<div data-key="standby" style="padding: 12px; border: 1px dashed var(--line2); border-radius: 16px; font-size: 12px; line-height: 1.5; color: var(--tx2); text-align: center">Standing by. Tracking starts the moment it launches.</div>`}
<button data-key="remove" data-act="watch" data-arg="${item.id}" style="align-self: flex-start; min-height: 32px; padding: 0 4px; border: none; background: none; font-size: 12px; color: var(--tx3)">Remove</button>
</article>`;
}

function readings(model: Model, comparison: Comparison, live: Running, memoryScale: number): Html[] {
  const { lowMem, highMem } = comparison;
  const app = live.app;
  const rows = [
    {
      label: "MEMORY",
      value: fmtMem(app.mem),
      color:
        live.id === lowMem?.id
          ? "var(--ok)"
          : live.id === highMem?.id
            ? "var(--warn)"
            : "var(--tx)",
    },
    {
      label: "PER PROCESS",
      value: fmtMem(app.mem / Math.max(1, app.procs.length)),
      color: "var(--tx)",
    },
    {
      label: "NET ↓ / ↑",
      value: model.netOff ? "n/a" : `${fmtShort(app.down)} / ${fmtShort(app.up)}`,
      color: model.netOff ? "var(--warn)" : "var(--tx)",
    },
    {
      label: "DISK R / W",
      value: `${fmtShort(app.read)} / ${fmtShort(app.write)}`,
      color: "var(--tx)",
    },
  ];

  const bars = app.spark;
  const barPeak = maximum(known(bars), 1e-6);

  return [
    html`<div data-key="reads" style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 14px; padding: 12px 4px 0; border-top: 1px solid var(--line)">
${rows.map(
  (row) =>
    html`<div style="display: flex; flex-direction: column; gap: 3px; min-width: 0"><span style="${MONO}; font-size: 10.5px; letter-spacing: 0.12em; color: var(--tx3)">${row.label}</span><span style="${MONO}; font-size: 14px; font-weight: 500; color: ${row.color}; white-space: nowrap">${row.value}</span></div>`,
)}
</div>`,
    html`<div data-key="bars" style="display: flex; flex-direction: column; gap: 5px; padding: 0 4px">
<div style="display: flex; justify-content: space-between; ${MONO}; font-size: 10px; letter-spacing: 0.1em; color: var(--tx3)"><span>CPU · LAST 30s</span><span>MAX ${pct(barPeak)}</span></div>
<div class="layer" aria-hidden="true" style="height: 30px; display: flex; align-items: flex-end; gap: 2px; contain: strict">
${bars.map((value, index) => {
  const height = value === null ? "0px" : `${P(Math.max(2, (value / barPeak) * 30))}px`;
  const strength = index === bars.length - 1 ? 1 : 0.35 + 0.45 * (index / bars.length);
  return html`<span style="flex: 1; height: ${height}; background: ${live.slot}; opacity: ${strength}; border-radius: 2px 2px 0 0; transition: height 0.6s ease"></span>`;
})}
</div>
</div>`,
    html`<div data-key="ruler" style="display: flex; flex-direction: column; gap: 4px; padding: 0 4px">
<svg viewBox="0 0 200 16" width="100%" height="16" preserveAspectRatio="none" aria-hidden="true"><path d="${RULER.minor}" style="stroke: var(--tickSoft)" stroke-width="1" vector-effect="non-scaling-stroke"></path><path d="${RULER.major}" style="stroke: var(--tick)" stroke-width="1" vector-effect="non-scaling-stroke"></path><g style="transform: translateX(${rulerX(app.mem / memoryScale)}px); transition: transform 0.8s ease"><path d="M0 0 V16" style="stroke: var(--acc)" stroke-width="2.5" vector-effect="non-scaling-stroke"></path></g></svg>
<div style="display: flex; justify-content: space-between; ${MONO}; font-size: 10px; color: var(--tx3)"><span>MEM 0</span><span>${fmtMem(memoryScale)}</span></div>
</div>`,
  ];
}
