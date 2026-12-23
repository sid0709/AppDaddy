/** The side-by-side table and the composition of each app's memory. */

import { fmtMem, fmtRate, pct } from "../../core/format";
import type { Model } from "../../core/model";
import { html, type Html } from "../../ui/dom";
import { EYEBROW, MONO, card } from "../shared";
import type { Comparison, Running, Watched } from "./context";

const HEAD = `${MONO}; font-size: 10.5px; font-weight: 500; letter-spacing: 0.12em; color: var(--tx3); border-top: 1px solid var(--line)`;

const COLUMNS: [string, string, string][] = [
  ["APPLICATION", "24%", "text-align: left; padding: 10px 22px"],
  ["AVG CPU", "12%", "text-align: right; padding: 10px 14px"],
  ["PEAK CPU", "11%", "text-align: right; padding: 10px 14px"],
  ["MEMORY", "13%", "text-align: right; padding: 10px 14px"],
  ["PER PROCESS", "12%", "text-align: right; padding: 10px 14px"],
  ["NETWORK", "14%", "text-align: right; padding: 10px 14px"],
  ["DISK", "14%", "text-align: right; padding: 10px 22px"],
];

interface Rank {
  tag: string;
  color: string;
}

function rank(item: Running, lowest: Running | null, highest: Running | null): Rank {
  if (item.id === lowest?.id) return { tag: "LOWEST", color: "var(--ok)" };
  if (item.id === highest?.id) return { tag: "HIGHEST", color: "var(--warn)" };
  return { tag: "", color: "var(--tx)" };
}

function row(model: Model, comparison: Comparison, item: Watched): Html {
  const live = comparison.running.find((entry) => entry.id === item.id);
  const cpu: Rank = live
    ? rank(live, comparison.lowCpu, comparison.highCpu)
    : { tag: "", color: "var(--tx3)" };
  const memory: Rank = live
    ? rank(live, comparison.lowMem, comparison.highMem)
    : { tag: "", color: "var(--tx3)" };
  const app = live?.app;
  const number = `${MONO}`;
  const traffic = "text-align: right; white-space: nowrap; font-size: 12px; line-height: 1.5";

  const network = !app ? "—" : model.netOff ? "Unavailable" : `↓ ${fmtRate(app.down)}`;
  const upload = !app || model.netOff ? "" : `↑ ${fmtRate(app.up)}`;

  return html`<tr data-key="compare-${item.id}">
<th scope="row" style="text-align: left; padding: 12px 22px; font-weight: 500">
<div style="display: flex; align-items: center; gap: 10px"><span aria-hidden="true" style="flex: none; width: 10px; height: 10px; border-radius: 50%; background: ${item.slot}"></span><div style="display: flex; flex-direction: column; line-height: 1.3"><span style="font-size: 14px; font-weight: 600">${item.name}</span><span style="font-size: 12px; color: ${app ? "var(--tx3)" : "var(--accTx)"}">${app ? `${app.procs.length} processes` : "Not running · tracking starts at launch"}</span></div></div>
</th>
<td style="text-align: right; padding: 12px 14px; ${number}"><div style="color: ${cpu.color}">${live ? pct(live.avg) : "—"}</div><div style="font-size: 10px; letter-spacing: 0.1em; color: ${cpu.color}">${cpu.tag}</div></td>
<td style="text-align: right; padding: 12px 14px; ${number}">${live ? pct(live.peak) : "—"}</td>
<td style="text-align: right; padding: 12px 14px; ${number}"><div style="color: ${memory.color}">${app ? fmtMem(app.mem) : "—"}</div><div style="font-size: 10px; letter-spacing: 0.1em; color: ${memory.color}">${memory.tag}</div></td>
<td style="text-align: right; padding: 12px 14px; ${number}">${app ? fmtMem(app.mem / Math.max(1, app.procs.length)) : "—"}</td>
<td style="${traffic}; padding: 12px 14px; ${number}"><div>${network}</div><div style="color: var(--tx3)">${upload}</div></td>
<td style="${traffic}; padding: 12px 22px; ${number}"><div>${app ? `R ${fmtRate(app.read)}` : "—"}</div><div style="color: var(--tx3)">${app ? `W ${fmtRate(app.write)}` : ""}</div></td>
</tr>`;
}

export function table(model: Model, comparison: Comparison): Html {
  return html`<section class="rise" data-key="table" aria-label="Side by side" style="${card(30)}; overflow: hidden">
<div style="padding: 16px 22px 12px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 10px"><div><div style="${EYEBROW}">Side by side</div><h2 style="margin: 2px 0 0; font-size: 17px; font-weight: 600">Every metric, every app</h2></div><span style="font-size: 12px; color: var(--tx2)">Averages and peaks over the last ${comparison.range}; memory, network and disk right now</span></div>
<div style="overflow-x: auto">
<table class="t" style="min-width: 760px; font-size: 13px">
<thead>
<tr>${COLUMNS.map(
    ([label, width, layout]) =>
      html`<th scope="col" style="width: ${width}; ${layout}; ${HEAD}">${label}</th>`,
  )}</tr>
</thead>
<tbody>${comparison.watched.map((item) => row(model, comparison, item))}</tbody>
</table>
</div>
</section>`;
}

const CATEGORIES: { label: string; roles: string[] }[] = [
  { label: "Main process", roles: ["Browser", "Main"] },
  { label: "Renderers and tabs", roles: ["Renderer"] },
  { label: "GPU", roles: ["GPU"] },
  { label: "Network and utility", roles: ["Utility", "Network", "Helper", "Service"] },
  { label: "Other children", roles: ["Ext host", "Child", "VM", "Orphan", "Unknown"] },
];

/** Each category is a lighter shade of the application's colour. */
const SHADES = ["1", "0.78", "0.58", "0.4", "0.26"];

export function composition(model: Model, comparison: Comparison): Html {
  const { running } = comparison;
  const widest = running.reduce((high, item) => Math.max(high, item.app.mem), 1);

  const rows = running.map((item) => {
    const listed = item.app.procs.reduce((sum, process) => sum + process.mem, 0);
    const share = listed > 0 ? item.app.mem / listed : 1;
    const parts = CATEGORIES.map((category, index) => {
      const value =
        item.app.procs
          .filter((process) => category.roles.includes(process.role))
          .reduce((sum, process) => sum + process.mem, 0) * share;
      return { value, label: category.label, shade: SHADES[index] };
    }).filter((part) => part.value > 0);

    return html`<div data-key="parts-${item.id}" style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px">
<div class="boxname" style="flex: none; width: 150px; display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600"><span aria-hidden="true" style="width: 10px; height: 10px; border-radius: 50%; background: ${item.slot}"></span>${item.name}</div>
<div style="flex: 1 1 200px; min-width: 0; height: 24px; display: flex; gap: 3px; padding: 3px; box-sizing: border-box; background: var(--card2); border: 1px solid var(--line); border-radius: 99px; overflow: hidden">
${parts.map(
  (part) =>
    html`<div title="${item.name} · ${part.label}: ${fmtMem(part.value)}" style="width: ${((part.value / widest) * 100).toFixed(2)}%; background: ${item.slot}; opacity: ${part.shade}; border-radius: 99px; transition: width 0.8s cubic-bezier(.2,.8,.2,1)"></div>`,
)}
</div>
<div style="flex: none; width: 80px; text-align: right; ${MONO}; font-size: 12.5px">${fmtMem(item.app.mem)}</div>
</div>`;
  });

  return html`<section class="rise" data-key="composition" aria-label="Where the memory goes" style="padding: 18px 22px; display: flex; flex-direction: column; gap: 14px; ${card(30)}">
<div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 10px">
<div><div style="${EYEBROW}">Composition</div><h2 style="margin: 2px 0 0; font-size: 17px; font-weight: 600">Where the memory goes</h2></div>
<div style="display: flex; flex-wrap: wrap; gap: 14px">
${CATEGORIES.map(
  (category, index) =>
    html`<span style="display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tx2)"><span aria-hidden="true" style="width: 10px; height: 10px; border-radius: 3px; background: var(--tx); opacity: ${SHADES[index]}"></span>${category.label}</span>`,
)}
</div>
</div>
${rows}
<div data-key="footnote" style="font-size: 12px; color: var(--tx2)">Bars share one scale. Shared pages are counted once per app${model.dedupe ? "" : " (deduplication is off in Settings)"}.</div>
</section>`;
}
