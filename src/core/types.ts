/** Mirrors `src-tauri/src/model.rs`. CPU is percent of one core, sizes are bytes. */

export type Platform = "mac" | "win";
export type AppKind = "bundle" | "package" | "executable" | "system" | "orphan";
export type Tone = "ok" | "warn" | "accent" | "muted";
export type EventKind = "Spawned" | "Exited" | "Regrouped" | "Orphaned" | "Identified";

export interface ProcessRow {
  pid: number;
  name: string;
  role: string;
  depth: number;
  cpu: number;
  memory: number;
  resident: number;
}

export interface Evidence {
  label: string;
  value: string;
  tone: Tone;
}

export interface AppRow {
  id: string;
  name: string;
  kind: AppKind;
  flag: string | null;
  note: string | null;
  confidence: number;
  identifier: string;
  evidence: Evidence[];
  cpu: number;
  memory: number;
  resident: number;
  rxRate: number | null;
  txRate: number | null;
  readRate: number;
  writeRate: number;
  rxTotal: number | null;
  txTotal: number | null;
  readTotal: number;
  writeTotal: number;
  processes: ProcessRow[];
}

export interface AppEvent {
  id: number;
  atMs: number;
  kind: EventKind;
  text: string;
  pid: number;
}

export interface CollectorStatus {
  name: string;
  state: string;
  ok: boolean;
}

export interface Snapshot {
  seq: number;
  sampledAtMs: number;
  uptimeSecs: number;
  logicalCpus: number;
  totalMemory: number;
  engine: { cpu: number; memory: number };
  collectors: CollectorStatus[];
  apps: AppRow[];
  events: AppEvent[];
}

/** 60 buckets, oldest first; `null` means nothing was sampled in the bucket. */
export type Values = (number | null)[];

export type SeriesKey = "cpu" | "mem" | "rss" | "rx" | "tx" | "read" | "write" | "count";

export type Series = Partial<Record<SeriesKey, Values>>;

export interface Frame {
  platform: Platform;
  paused: boolean;
  intervalMs: number;
  snapshot: Snapshot;
  stepSecs: number;
  series: Record<string, Series>;
  spark: Record<string, Values>;
}

export interface FrameRequest {
  range: number;
  /** `null` asks for every application. */
  ids: string[] | null;
  /** Empty asks for every series. */
  metrics: SeriesKey[];
}

export interface EngineSettings {
  intervalMs: number;
  groupBySignature: boolean;
  etw: boolean;
}

export interface InstalledApp {
  id: string;
  name: string;
}
