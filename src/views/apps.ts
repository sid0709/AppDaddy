/** The Apps view: totals, the grouped table and one application in detail. */

import { P, RULER, chart, known, maximum, rulerX } from "../core/charts";
import { fmtBytes, fmtMem, fmtRate, pct } from "../core/format";
import { history, type AppView, type Model } from "../core/model";
import type { SortKey, State } from "../core/state";
import type { Values } from "../core/types";
import { Html, flag, html } from "../ui/dom";
import { MONO, card, rangeButtons, segment } from "./shared";
import { WATCH_LIMIT } from "./compare/context";

const ROLE_COLORS: Record<string, string> = {
  Browser: "#60A5FA",
  Main: "#60A5FA",
  GPU: "#A78BFA",
  Renderer: "#34D399",
  Utility: "#94A3B8",
  Helper: "#94A3B8",
  "Ext host": "#FBBF24",
  Child: "#FBBF24",
  Service: "#34D399",
  Network: "#60A5FA",
  VM: "#14B8A6",
  Orphan: "#F59E0B",
  Unknown: "#EF4444",
};

/** The application shown in the detail panel. */
export function selectedApp(model: Model, state: State): AppView | null {
  const chosen = state.selected ? model.byId.get(state.selected) : undefined;
  if (chosen) return chosen;
  const watched = state.watch?.find((entry) => model.byId.has(entry.id));
  if (watched) return model.byId.get(watched.id) ?? null;
  const applications = model.apps.filter((app) => app.kind !== "system" && app.kind !== "orphan");
  return (
    applications.sort((a, b) => b.mem - a.mem)[0] ??
    model.apps[0] ??
    null
  );
}

export function appsView(model: Model, state: State): Html {
  const selected = selectedApp(model, state);
  return html`<div data-key="view-overview" style="display: flex; flex-direction: column; gap: 14px">
${totals(model)}
<div style="display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-start">
${list(model, state, selected)}
${selected ? detail(model, state, selected) : null}
</div>
</div>`;
}

function totals(model: Model): Html {
  const { total, netOff, cpus } = model;
  const memory = Math.round(model.totalMemory / 1024);
  const cpu = total.cpu / cpus;
  const count = total.processes;
  const countScale = count <= 100 ? 100 : 10 ** Math.ceil(Math.log10(count));
  const shared =
    total.saved >= 1
      ? `${fmtMem(total.saved)} shared not double-counted`
      : "shared pages counted once";
  // A Mac's footprints include compressed and swapped pages, so together they
  // can exceed the memory installed.
  const installed =
    total.mem > model.totalMemory
      ? `${memory} GB installed · the rest is compressed or swapped`
      : null;

  const cards = [
    {
      label: "CPU, all apps",
      value: pct(cpu),
      sub: `of ${cpus} cores · ${pct(total.cpu)} of one core`,
      color: "var(--tx)",
      at: rulerX(cpu / 100),
    },
    {
      label: "Memory",
      value: fmtMem(total.mem),
      sub:
        installed ??
        (model.dedupe
          ? `of ${memory} GB · ${shared}`
          : `of ${memory} GB · shared pages counted twice`),
      color: "var(--tx)",
      at: rulerX(model.totalMemory ? total.mem / model.totalMemory : 0),
    },
    {
      label: "Network ↓ / ↑",
      value: netOff ? "—" : fmtRate(total.down),
      sub: netOff
        ? model.win
          ? "Needs elevated ETW session"
          : "Network statistics unavailable"
        : `↑ ${fmtRate(total.up)} · scale 10 MB/s`,
      color: netOff ? "var(--warn)" : "var(--tx)",
      at: rulerX(netOff ? 0 : (total.down + total.up) / 10240),
    },
    {
      label: "Disk read / write",
      value: fmtRate(total.read),
      sub: `write ${fmtRate(total.write)} · scale 10 MB/s`,
      color: "var(--tx)",
      at: rulerX((total.read + total.write) / 10240),
    },
    {
      label: "Tracked",
      value: `${model.apps.length} apps`,
      sub: `${count} processes`,
      color: "var(--tx)",
      at: rulerX(count / countScale),
    },
  ];

  return html`<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr)); gap: 14px">
${cards.map(
  (item, index) => html`<div class="rise lift" style="animation-delay: ${60 + index * 50}ms; padding: 16px 18px 14px; display: flex; flex-direction: column; gap: 6px; ${card(26)}">
<div style="${MONO}; font-size: 10.5px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--tx3)">${item.label}</div>
<div style="font-size: 32px; font-weight: 300; letter-spacing: -0.02em; color: ${item.color}">${item.value}</div>
<svg viewBox="0 0 200 16" width="100%" height="14" preserveAspectRatio="none" aria-hidden="true"><path d="${RULER.minor}" style="stroke: var(--tickSoft)" stroke-width="1" vector-effect="non-scaling-stroke"></path><path d="${RULER.major}" style="stroke: var(--tick)" stroke-width="1" vector-effect="non-scaling-stroke"></path><g style="transform: translateX(${item.at}px); transition: transform 0.8s ease"><path d="M0 0 V16" style="stroke: var(--acc)" stroke-width="2.5" vector-effect="non-scaling-stroke"></path></g></svg>
<div style="font-size: 12px; color: var(--tx2)">${item.sub}</div>
</div>`,
)}
</div>`;
}

const SORT_VALUES: Record<SortKey, (app: AppView) => number | string> = {
  name: (app) => app.name.toLowerCase(),
  cpu: (app) => app.cpu,
  mem: (app) => app.mem,
  net: (app) => app.down + app.up,
  disk: (app) => app.read + app.write,
};

function sortedRows(model: Model, state: State, query: string): AppView[] {
  const value = SORT_VALUES[state.sort];
  // Names read best A to Z, where the largest figures are wanted first.
  const direction = state.sort === "name" ? -state.dir : state.dir;
  return model.apps
    .filter(
      (app) =>
        !query ||
        app.name.toLowerCase().includes(query) ||
        app.procs.some((process) => process.name.toLowerCase().includes(query)),
    )
    .sort((a, b) => {
      const left = value(a);
      const right = value(b);
      return (left < right ? -1 : left > right ? 1 : 0) * direction;
    });
}

function list(model: Model, state: State, selected: AppView | null): Html {
  const query = state.q.trim().toLowerCase();
  const byApp = state.group === "app";
  const rows = sortedRows(model, state, query);
  const processes = model.apps
    .flatMap((app) => app.procs.map((process) => ({ process, app })))
    .filter(
      ({ process, app }) =>
        !query ||
        process.name.toLowerCase().includes(query) ||
        app.name.toLowerCase().includes(query),
    )
    .sort((a, b) => b.process.cpu - a.process.cpu);
  const groupings: [State["group"], string][] = [
    ["app", "Applications"],
    ["proc", "Processes"],
  ];

  return html`<section class="rise" aria-label="Monitored items" style="animation-delay: 120ms; flex: 999 1 560px; min-width: 0; ${card(30)}; overflow: hidden">
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 14px 16px">
<div role="group" aria-label="Grouping" style="display: flex; padding: 4px; gap: 2px; background: var(--card2); border: 1px solid var(--line); border-radius: 99px">
${groupings.map(([group, label]) => {
  const option = segment(state.group === group);
  return html`<button data-act="group" data-arg="${group}" aria-pressed="${option.pressed}" style="min-height: 34px; padding: 0 14px; border: none; border-radius: 99px; font-size: 13px; font-weight: 500; background: ${option.bg}; color: ${option.fg}">${label}</button>`;
})}
</div>
<label for="q" style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0)">Filter</label>
<input id="q" value="${state.q}" data-input="q" placeholder="Filter applications or processes" autocomplete="off" spellcheck="false" style="flex: 1 1 200px; min-height: 42px; box-sizing: border-box; padding: 0 16px; background: var(--input); border: 1px solid var(--line); border-radius: 99px; color: var(--tx); font-size: 13px">
<div style="${MONO}; font-size: 11.5px; color: var(--tx3)">${byApp ? `${rows.length} apps · ${model.total.processes} processes` : `${processes.length} processes`}</div>
</div>
${byApp ? appTable(model, state, rows, selected) : processTable(model, processes)}
</section>`;
}

const HEAD = "padding: 10px 14px; font-size: 12px; font-weight: 500; color: var(--tx3); border-top: 1px solid var(--line)";

function appTable(model: Model, state: State, rows: AppView[], selected: AppView | null): Html {
  const watched = new Set((state.watch ?? []).map((entry) => entry.id));
  const full = watched.size >= WATCH_LIMIT;
  const arrow = (key: SortKey) => (state.sort === key ? (state.dir < 0 ? "↓" : "↑") : "");
  const sorter = (key: SortKey, label: string, width: string, layout: string) =>
    html`<th scope="col" style="width: ${width}; ${layout}; ${HEAD}"><button data-act="sort" data-arg="${key}" style="border: none; background: none; padding: 4px 0; ${MONO}; font-size: 10.5px; letter-spacing: 0.12em; color: var(--tx3)">${label} ${arrow(key)}</button></th>`;

  const row = (app: AppView): Html => {
    const current = app.id === selected?.id;
    const on = watched.has(app.id);
    const background = current ? "var(--accSoft)" : "transparent";
    const comparable = app.kind !== "system" && app.kind !== "orphan";
    const network = model.netOff ? "Unavailable" : `↓ ${fmtRate(app.down)}`;
    const upload = model.netOff
      ? model.win
        ? "needs ETW"
        : "no data"
      : `↑ ${fmtRate(app.up)}`;
    return html`<tr data-key="row-${app.id}">
<td style="text-align: center; padding: 6px 6px 6px 16px; background: ${background}"><input type="checkbox" aria-label="Compare ${app.name}" data-change="watch" data-arg="${app.id}"${flag("checked", on)}${flag("disabled", !comparable || (!on && full))} style="width: 18px; height: 18px; margin: 0; accent-color: var(--sel); cursor: pointer"></td>
<th scope="row" style="text-align: left; padding: 6px 14px; font-weight: 500; background: ${background}">
<button data-act="select" data-arg="${app.id}" aria-pressed="${current ? "true" : "false"}" style="display: flex; align-items: center; gap: 10px; width: 100%; min-height: 48px; border: none; background: none; padding: 0; text-align: left">
<span aria-hidden="true" style="flex: none; width: 30px; height: 30px; border-radius: 10px; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 13px; background: ${app.tint}; color: var(--tx); box-shadow: ${current ? "0 0 0 2px var(--acc)" : "none"}">${app.initial}</span>
<span style="display: flex; flex-direction: column; min-width: 0"><span style="font-size: 14px; font-weight: 600; color: var(--tx)">${app.name}</span><span style="font-size: 12px; color: var(--tx3)">${app.procs.length} ${app.procs.length === 1 ? "process" : "processes"}</span></span>
${app.flag ? html`<span style="${MONO}; font-size: 10px; font-weight: 600; letter-spacing: 0.08em; padding: 3px 7px; border: 1px solid var(--warn); border-radius: 6px; color: var(--warn)">${app.flag}</span>` : null}
</button>
</th>
<td style="text-align: right; padding: 6px 14px; background: ${background}">
<div style="display: flex; align-items: center; justify-content: flex-end; gap: 10px">
<svg width="52" height="22" viewBox="0 0 64 22" preserveAspectRatio="none" aria-hidden="true"><path d="${chart(app.spark, 64, 22).line}" fill="none" stroke="${app.color}" stroke-width="1.5"></path></svg>
<span style="${MONO}; min-width: 48px; color: ${app.cpu > 20 ? "var(--warn)" : "var(--tx)"}">${pct(app.cpu)}</span>
</div>
</td>
<td style="text-align: right; padding: 6px 14px; white-space: nowrap; ${MONO}; background: ${background}">${fmtMem(app.mem)}</td>
<td style="text-align: right; padding: 6px 14px; white-space: nowrap; font-size: 12px; line-height: 1.5; ${MONO}; background: ${background}; color: ${model.netOff ? "var(--warn)" : "var(--tx)"}"><div>${network}</div><div style="color: var(--tx3)">${upload}</div></td>
<td style="text-align: right; padding: 6px 16px; white-space: nowrap; font-size: 12px; line-height: 1.5; ${MONO}; background: ${background}"><div>R ${fmtRate(app.read)}</div><div style="color: var(--tx3)">W ${fmtRate(app.write)}</div></td>
</tr>`;
  };

  return html`<div data-key="apps" style="overflow-x: auto">
<table class="t" style="min-width: 640px; font-size: 13px">
<thead>
<tr>
<th scope="col" style="width: 8%; text-align: center; padding: 10px 6px 10px 16px; ${MONO}; font-size: 10.5px; font-weight: 500; letter-spacing: 0.1em; color: var(--tx3); border-top: 1px solid var(--line)">CMP</th>
${sorter("name", "APPLICATION", "30%", "text-align: left")}
${sorter("cpu", "CPU", "18%", "text-align: right")}
${sorter("mem", "MEMORY", "13%", "text-align: right")}
${sorter("net", "NETWORK", "15%", "text-align: right")}
<th scope="col" style="width: 16%; text-align: right; padding: 10px 16px; font-size: 12px; font-weight: 500; color: var(--tx3); border-top: 1px solid var(--line)"><button data-act="sort" data-arg="disk" style="border: none; background: none; padding: 4px 0; ${MONO}; font-size: 10.5px; letter-spacing: 0.12em; color: var(--tx3)">DISK ${arrow("disk")}</button></th>
</tr>
</thead>
<tbody>${rows.map(row)}</tbody>
</table>
</div>`;
}

function processTable(
  model: Model,
  processes: { process: AppView["procs"][number]; app: AppView }[],
): Html {
  const head = (label: string, width: string, align: string, side: string) =>
    html`<th scope="col" style="width: ${width}; text-align: ${align}; padding: 10px ${side}; ${MONO}; font-size: 10.5px; font-weight: 500; letter-spacing: 0.12em; color: var(--tx3); border-top: 1px solid var(--line)">${label}</th>`;
  return html`<div data-key="banner" style="margin: 0 16px 12px; padding: 10px 14px; font-size: 12px; color: var(--warn); background: var(--warnSoft); border-radius: 14px">Process view: the same workload as ${model.total.processes} separate rows. Switch back to Applications to see it grouped.</div>
<div data-key="processes" style="overflow-x: auto; max-height: 640px; overflow-y: auto">
<table class="t" style="min-width: 680px; font-size: 13px">
<thead>
<tr>
${head("PROCESS", "42%", "left", "16px")}
${head("PID", "10%", "right", "14px")}
${head("BELONGS TO", "22%", "left", "14px")}
${head("CPU", "12%", "right", "14px")}
${head("MEMORY", "14%", "right", "16px")}
</tr>
</thead>
<tbody>
${processes.map(
  ({ process, app }) => html`<tr>
<th scope="row" style="text-align: left; padding: 10px 16px; font-weight: 500; ${MONO}; font-size: 12px">${process.name}</th>
<td style="text-align: right; padding: 10px 14px; ${MONO}; color: var(--tx3)">${process.pid}</td>
<td style="padding: 10px 14px"><span style="display: inline-flex; align-items: center; gap: 6px"><span aria-hidden="true" style="width: 8px; height: 8px; border-radius: 50%; background: ${app.color}"></span>${app.name}</span></td>
<td style="text-align: right; padding: 10px 14px; ${MONO}">${pct(process.cpu)}</td>
<td style="text-align: right; padding: 10px 16px; ${MONO}">${fmtMem(process.mem)}</td>
</tr>`,
)}
</tbody>
</table>
</div>`;
}

function identityLabel(app: AppView): { text: string; color: string } {
  const score = app.confidence.toFixed(2);
  if (app.kind === "orphan") return { text: `Ambiguous · ${score}`, color: "var(--warn)" };
  if (app.kind === "system") return { text: `Shared · ${score}`, color: "var(--accTx)" };
  if (app.confidence >= 0.9) return { text: `High · ${score}`, color: "var(--ok)" };
  return { text: `Medium · ${score}`, color: "var(--accTx)" };
}

interface DetailChart {
  label: string;
  value: string;
  first: Values;
  second: Values | null;
  legendFirst: string;
  legendSecond: string;
  unavailable: string | null;
}

function detailChart(item: DetailChart): Html {
  const peak =
    maximum([...known(item.first), ...known(item.second ?? [])], 1e-6) * 1.15;
  const first = chart(item.first, 200, 54, peak);
  const second = item.second ? chart(item.second, 200, 54, peak).line : "";
  return html`<div style="padding: 12px 14px; background: var(--card2); border: 1px solid var(--line); border-radius: 18px; display: flex; flex-direction: column; gap: 6px">
<div style="display: flex; justify-content: space-between; align-items: baseline; gap: 6px">
<span style="${MONO}; font-size: 10.5px; letter-spacing: 0.12em; color: var(--tx3)">${item.label}</span>
<span style="${MONO}; font-size: 13px; font-weight: 500">${item.value}</span>
</div>
${
  item.unavailable
    ? html`<div data-key="unavailable" style="height: 54px; display: flex; align-items: center; justify-content: center; text-align: center; padding: 0 6px; border: 1px dashed var(--line2); border-radius: 10px; font-size: 11px; color: var(--tx2)">${item.unavailable}</div>`
    : [
        html`<svg data-key="plot" viewBox="0 0 200 54" width="100%" height="54" preserveAspectRatio="none" aria-hidden="true"><path d="M0 18 H200 M0 36 H200" style="stroke: var(--tickSoft)" stroke-dasharray="2 5" vector-effect="non-scaling-stroke"></path><path d="${first.area}" fill="#3B82F6" fill-opacity="0.12"></path><path d="${first.line}" fill="none" stroke="#3B82F6" stroke-width="1.6" vector-effect="non-scaling-stroke"></path><path d="${second}" fill="none" stroke="#F59E0B" stroke-width="1.6" vector-effect="non-scaling-stroke"></path></svg>`,
        html`<div data-key="legend" style="display: flex; gap: 10px; ${MONO}; font-size: 10.5px; color: var(--tx2)"><span>${item.legendFirst}</span><span>${item.legendSecond}</span></div>`,
      ]
}
</div>`;
}

/** Values of a single raw series, such as download without upload. */
function single(values: Values | undefined, unit: number): Values {
  return Array.from({ length: 60 }, (_, index) => {
    const value = values?.[index] ?? null;
    return value === null ? null : value / unit;
  });
}

function detail(model: Model, state: State, app: AppView): Html {
  const series = model.frame?.series[app.id];
  const identity = identityLabel(app);
  const watched = state.watch?.some((entry) => entry.id === app.id) ?? false;
  const full = (state.watch?.length ?? 0) >= WATCH_LIMIT;
  const comparable = app.kind !== "system" && app.kind !== "orphan";

  const charts: DetailChart[] = [
    {
      label: "CPU",
      value: pct(app.cpu),
      first: history(series, "cpu", model.dedupe),
      second: null,
      legendFirst: "",
      legendSecond: "",
      unavailable: null,
    },
    {
      label: "Memory",
      value: fmtMem(app.mem),
      first: history(series, "mem", model.dedupe),
      second: null,
      legendFirst: model.dedupe ? "deduplicated" : "sum of RSS",
      legendSecond: "",
      unavailable: null,
    },
    {
      label: "Network",
      value: model.netOff ? "—" : fmtRate(app.down + app.up),
      first: single(series?.rx, 1024),
      second: single(series?.tx, 1024),
      legendFirst: `↓ ${fmtRate(app.down)}`,
      legendSecond: `↑ ${fmtRate(app.up)}`,
      unavailable: model.netOff
        ? model.win
          ? "Unavailable: run AppDaddy as administrator to see per-app network"
          : "Unavailable: per-app network statistics could not be read"
        : null,
    },
    {
      label: "Disk",
      value: fmtRate(app.read + app.write),
      first: single(series?.read, 1024),
      second: single(series?.write, 1024),
      legendFirst: `R ${fmtRate(app.read)}`,
      legendSecond: `W ${fmtRate(app.write)}`,
      unavailable: null,
    },
  ];

  const tree = app.procs.map((process, index) => {
    const next = app.procs[index + 1];
    const last = !next || next.depth < process.depth;
    const branch = process.depth === 0 ? "●" : last ? "└" : "├";
    return html`<div style="display: flex; align-items: center; gap: 8px; padding: 5px 14px 5px ${12 + Math.max(0, process.depth - 1) * 16}px; font-size: 12px">
<span aria-hidden="true" style="color: var(--tx3); ${MONO}">${branch}</span>
<span style="flex: 1; min-width: 0; ${MONO}; font-size: 11.5px; overflow-wrap: anywhere">${process.name}</span>
<span style="flex: none; display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; font-weight: 600; color: var(--tx2)"><span aria-hidden="true" style="width: 6px; height: 6px; border-radius: 50%; background: ${ROLE_COLORS[process.role] ?? ROLE_COLORS.Helper}"></span>${process.role}</span>
<span style="flex: none; width: 44px; text-align: right; ${MONO}; color: var(--tx2)">${pct(process.cpu)}</span>
<span style="flex: none; width: 60px; text-align: right; ${MONO}; color: var(--tx2)">${fmtMem(process.mem)}</span>
</div>`;
  });

  const dots = { ok: "var(--ok)", warn: "var(--warn)", accent: "var(--acc)", muted: "var(--tx3)" };
  const saved = !model.dedupe ? "Off" : app.saved >= 0.5 ? `−${fmtMem(app.saved)}` : "0 MB";
  const savedTitle =
    model.dedupe && app.saved < 0.5 && !model.win
      ? "The macOS footprint also counts compressed memory, so it can exceed resident size. Nothing is counted twice."
      : "";
  const stat = (label: string, value: string, color = "", title = "") =>
    html`<div${title ? new Html(` title="${title}"`) : null} style="padding: 10px 12px; background: var(--card2); border: 1px solid var(--line); border-radius: 14px"><div style="font-size: 11px; color: var(--tx3)">${label}</div><div style="${MONO}; font-size: 13px${color ? `; color: ${color}` : ""}">${value}</div></div>`;

  const button = watched
    ? "In comparison · remove"
    : full
      ? "Comparison is full (6 apps)"
      : "Add to comparison";

  return html`<aside class="rise" aria-label="Application detail" style="animation-delay: 180ms; flex: 1 1 400px; min-width: 0; display: flex; flex-direction: column; ${card(30)}">
<div style="padding: 18px 18px 14px; display: flex; gap: 12px; align-items: center">
<span aria-hidden="true" style="flex: none; width: 44px; height: 44px; border-radius: 14px; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 18px; background: ${app.tint}; color: var(--tx)">${app.initial}</span>
<div style="flex: 1; min-width: 0">
<h2 style="margin: 0; font-size: 18px; font-weight: 600">${app.name}</h2>
<div style="${MONO}; font-size: 11px; color: var(--tx3); overflow-wrap: anywhere">${app.identifier}</div>
</div>
<div style="text-align: right">
<div style="${MONO}; font-size: 10px; letter-spacing: 0.12em; color: var(--tx3)">IDENTITY</div>
<div style="${MONO}; font-size: 12px; font-weight: 600; color: ${identity.color}">${identity.text}</div>
</div>
</div>
${
  comparable
    ? html`<div data-key="compare-button" style="padding: 0 18px"><button data-act="watch" data-arg="${app.id}" aria-pressed="${watched ? "true" : "false"}" style="width: 100%; min-height: 44px; border: 1px solid var(--line2); border-radius: 99px; background: ${watched ? "transparent" : "var(--sel)"}; color: ${watched ? "var(--tx)" : "var(--selTx)"}; font-size: 13px; font-weight: 600">${button}</button></div>`
    : null
}
<div data-key="range" style="padding: 14px 18px 0; display: flex; align-items: center; gap: 8px">
<div style="flex: 1; ${MONO}; font-size: 10.5px; letter-spacing: 0.12em; color: var(--tx3)">TIME RANGE</div>
<div role="group" aria-label="Time range" style="display: flex; padding: 3px; gap: 2px; background: var(--card2); border: 1px solid var(--line); border-radius: 99px">
${rangeButtons({ selected: state.range, size: "min-height: 30px; min-width: 40px; font-size: 11.5px", padding: "0 8px" })}
</div>
</div>
<div data-key="charts" style="padding: 12px 18px; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); gap: 10px">
${charts.map(detailChart)}
</div>
<div data-key="tree" style="padding: 0 18px 14px; display: flex; flex-direction: column; gap: 8px">
<div style="display: flex; justify-content: space-between; align-items: baseline"><h3 style="margin: 0; font-size: 14px; font-weight: 600">Process tree</h3><span style="${MONO}; font-size: 11px; color: var(--tx3)">${app.procs.length} processes · ${P(app.cpu)}% CPU</span></div>
<div data-key="tree-${app.id}" style="background: var(--card2); border: 1px solid var(--line); border-radius: 18px; padding: 6px 0; max-height: 280px; overflow-y: auto">${tree}</div>
</div>
<div data-key="evidence" style="padding: 0 18px 18px; display: flex; flex-direction: column; gap: 6px">
<h3 style="margin: 0; font-size: 14px; font-weight: 600">How this app was identified</h3>
${app.evidence.map(
  (item) => html`<div style="display: flex; gap: 10px; align-items: flex-start; font-size: 12px; padding: 8px 0; border-bottom: 1px solid var(--line)">
<span aria-hidden="true" style="flex: none; margin-top: 4px; width: 7px; height: 7px; border-radius: 50%; background: ${dots[item.tone]}"></span>
<span style="flex: none; width: 150px; color: var(--tx2)">${item.label}</span>
<span style="flex: 1; min-width: 0; ${MONO}; font-size: 11px; overflow-wrap: anywhere">${item.value}</span>
</div>`,
)}
<div data-key="stats" style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 6px">
${stat("Memory, sum of RSS", fmtMem(app.resident))}
${stat("Shared pages removed", saved, "var(--ok)", savedTitle)}
${stat("Session traffic ↓ / ↑", model.netOff ? "Unavailable" : `${fmtBytes(app.rxTotal)} / ${fmtBytes(app.txTotal)}`)}
${stat("Session disk R / W", `${fmtBytes(app.readTotal)} / ${fmtBytes(app.writeTotal)}`)}
</div>
${app.note ? html`<div data-key="note" style="margin-top: 6px; padding: 12px 14px; font-size: 12px; line-height: 1.55; color: var(--tx); background: var(--accSoft); border-radius: 14px">${app.note}</div>` : null}
</div>
</aside>`;
}
