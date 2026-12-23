/**
 * Turns an engine frame into what the views draw: memory in MB, rates in KB/s
 * and totals in KB, filtered and labelled according to the user's settings.
 */

import { appColor, initial } from "./catalog";
import { fmtMem, fmtRate, pct } from "./format";
import type { Metric, State } from "./state";
import type { AppKind, AppRow, Evidence, Frame, Platform, Series, Values } from "./types";

const MB = 1048576;
export const POINTS = 60;

export interface Proc {
  pid: number;
  name: string;
  role: string;
  depth: number;
  cpu: number;
  mem: number;
}

export interface AppView {
  id: string;
  name: string;
  kind: AppKind;
  initial: string;
  color: string;
  tint: string;
  flag: string;
  note: string;
  confidence: number;
  identifier: string;
  evidence: Evidence[];
  /** Percent of one core. */
  cpu: number;
  mem: number;
  /** Sum of resident sizes, which counts shared pages once per process. */
  resident: number;
  /** Memory the grouping does not count twice. */
  saved: number;
  down: number;
  up: number;
  read: number;
  write: number;
  rxTotal: number;
  txTotal: number;
  readTotal: number;
  writeTotal: number;
  procs: Proc[];
  /** CPU over the last 30 seconds. */
  spark: Values;
}

export interface Totals {
  cpu: number;
  mem: number;
  saved: number;
  down: number;
  up: number;
  read: number;
  write: number;
  processes: number;
}

export interface Model {
  platform: Platform;
  win: boolean;
  /** Per-application network data cannot be collected at the moment. */
  netOff: boolean;
  dedupe: boolean;
  apps: AppView[];
  byId: Map<string, AppView>;
  total: Totals;
  cpus: number;
  totalMemory: number;
  /** Seconds between history points at the selected range. */
  step: number;
  frame: Frame | null;
}

export const tint = (color: string): string => `color-mix(in srgb, ${color} 22%, transparent)`;

function appView(row: AppRow, dedupe: boolean, spark: Values): AppView {
  const color = appColor(row.id, row.name, row.kind);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    initial: initial(row.name, row.kind),
    color,
    tint: tint(color),
    flag: row.flag ?? "",
    note: row.note ?? "",
    confidence: row.confidence,
    identifier: row.identifier,
    evidence: row.evidence,
    cpu: row.cpu,
    mem: (dedupe ? row.memory : row.resident) / MB,
    resident: row.resident / MB,
    saved: dedupe ? Math.max(0, row.resident - row.memory) / MB : 0,
    down: (row.rxRate ?? 0) / 1024,
    up: (row.txRate ?? 0) / 1024,
    read: row.readRate / 1024,
    write: row.writeRate / 1024,
    rxTotal: (row.rxTotal ?? 0) / 1024,
    txTotal: (row.txTotal ?? 0) / 1024,
    readTotal: row.readTotal / 1024,
    writeTotal: row.writeTotal / 1024,
    procs: row.processes.map((process) => ({
      pid: process.pid,
      name: process.name,
      role: process.role,
      depth: process.depth,
      cpu: process.cpu,
      mem: (dedupe ? process.memory : process.resident) / MB,
    })),
    spark,
  };
}

const EMPTY_SPARK: Values = Array<null>(30).fill(null);

export function buildModel(frame: Frame | null, state: State, platform: Platform): Model {
  const snapshot = frame?.snapshot;
  const network = platform === "win" ? "ETW kernel network" : "Network Statistics";
  const netOff = snapshot?.collectors.some((c) => c.name === network && !c.ok) ?? false;
  const apps = (snapshot?.apps ?? [])
    .filter((row) => state.orphans || row.kind !== "orphan")
    .map((row) => appView(row, state.dedupe, frame?.spark[row.id] ?? EMPTY_SPARK));

  const total: Totals = {
    cpu: 0,
    mem: 0,
    saved: 0,
    down: 0,
    up: 0,
    read: 0,
    write: 0,
    processes: 0,
  };
  for (const app of apps) {
    total.cpu += app.cpu;
    total.mem += app.mem;
    total.saved += app.saved;
    total.down += app.down;
    total.up += app.up;
    total.read += app.read;
    total.write += app.write;
    total.processes += app.procs.length;
  }

  return {
    platform,
    win: platform === "win",
    netOff,
    dedupe: state.dedupe,
    apps,
    byId: new Map(apps.map((app) => [app.id, app])),
    total,
    cpus: snapshot?.logicalCpus || navigator.hardwareConcurrency || 1,
    totalMemory: (snapshot?.totalMemory ?? 0) / MB,
    step: frame?.stepSecs ?? 1,
    frame,
  };
}

function combine(a: Values | undefined, b: Values | undefined, unit: number): Values {
  return Array.from({ length: POINTS }, (_, index) => {
    const left = a?.[index] ?? null;
    const right = b?.[index] ?? null;
    return left === null && right === null ? null : ((left ?? 0) + (right ?? 0)) / unit;
  });
}

/** One metric of an application's history, in display units. */
export function history(series: Series | undefined, metric: Metric, dedupe: boolean): Values {
  switch (metric) {
    case "cpu":
      return combine(series?.cpu, undefined, 1);
    case "mem":
      return combine(dedupe ? series?.mem : series?.rss, undefined, MB);
    case "net":
      return combine(series?.rx, series?.tx, 1024);
    case "disk":
      return combine(series?.read, series?.write, 1024);
  }
}

export interface MetricInfo {
  label: string;
  unit: string;
  format: (value: number) => string;
  /** The value right now. */
  now: (app: AppView) => number;
}

export function metrics(dedupe: boolean): Record<Metric, MetricInfo> {
  return {
    cpu: { label: "CPU", unit: "% of one core", format: pct, now: (app) => app.cpu },
    mem: {
      label: "Memory",
      unit: dedupe ? "shared pages counted once" : "sum of RSS",
      format: fmtMem,
      now: (app) => app.mem,
    },
    net: {
      label: "Network",
      unit: "download + upload",
      format: fmtRate,
      now: (app) => app.down + app.up,
    },
    disk: {
      label: "Disk",
      unit: "read + write",
      format: fmtRate,
      now: (app) => app.read + app.write,
    },
  };
}

export const METRIC_KEYS: Metric[] = ["cpu", "mem", "net", "disk"];
export const RANGE_LABELS = ["1m", "15m", "1h", "24h"];
