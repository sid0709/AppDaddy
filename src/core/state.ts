/** What the user has chosen. Preferences survive restarts; the rest does not. */

import type { EventKind } from "./types";

export type View = "compare" | "overview" | "history" | "events" | "settings";
export type Theme = "light" | "dark" | "system";
export type Metric = "cpu" | "mem" | "net" | "disk";
export type TraceMode = "lines" | "stack" | "share";
export type SortKey = "name" | "cpu" | "mem" | "net" | "disk";

export interface WatchEntry {
  id: string;
  /** Kept so an app that is not running can still be named. */
  name: string;
}

export interface State {
  theme: Theme;
  view: View;
  group: "app" | "proc";
  sort: SortKey;
  dir: 1 | -1;
  q: string;
  selected: string | null;
  range: number;
  paused: boolean;
  interval: number;
  dedupe: boolean;
  orphans: boolean;
  etw: boolean;
  groupBySignature: boolean;
  metric: Metric;
  /** History lines the user switched off (`true`) or on (`false`). */
  hidden: Record<string, boolean>;
  eventFilter: EventKind | "all";
  /** `null` until the first sample decides the default comparison. */
  watch: WatchEntry[] | null;
  pickOpen: boolean;
  pickQuery: string;
  compareMetric: Metric;
  hover: number | null;
  traceMode: TraceMode;
}

const PERSISTED = [
  "theme",
  "group",
  "sort",
  "dir",
  "range",
  "interval",
  "dedupe",
  "orphans",
  "etw",
  "groupBySignature",
  "metric",
  "compareMetric",
  "watch",
  "traceMode",
] as const satisfies readonly (keyof State)[];

const STORAGE_KEY = "appmon.preferences.v1";

const DEFAULTS: State = {
  theme: "system",
  view: "compare",
  group: "app",
  sort: "cpu",
  dir: -1,
  q: "",
  selected: null,
  range: 0,
  paused: false,
  interval: 1000,
  dedupe: true,
  orphans: true,
  etw: true,
  groupBySignature: true,
  metric: "cpu",
  hidden: {},
  eventFilter: "all",
  watch: null,
  pickOpen: false,
  pickQuery: "",
  compareMetric: "cpu",
  hover: null,
  traceMode: "lines",
};

export function loadState(): State {
  const state: State = { ...DEFAULTS, hidden: {} };
  let stored: Record<string, unknown> = {};
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") ?? {};
  } catch {
    // Unreadable preferences are the same as none.
  }
  for (const key of PERSISTED) {
    const value = stored[key];
    const expected = DEFAULTS[key];
    const fits =
      key === "watch" ? Array.isArray(value) : typeof value === typeof expected;
    if (fits) Object.assign(state, { [key]: value });
  }
  return state;
}

export function saveState(state: State): void {
  const stored = Object.fromEntries(PERSISTED.map((key) => [key, state[key]]));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Preferences are a convenience; the monitor works without them.
  }
}
