/** The figures every panel of the Compare view is drawn from. */

import { average, known, maximum } from "../../core/charts";
import { POINTS, RANGE_LABELS, history, metrics } from "../../core/model";
import type { AppView, MetricInfo, Model } from "../../core/model";
import type { State } from "../../core/state";
import type { Values } from "../../core/types";

export const WATCH_LIMIT = 6;

const SLOTS = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)", "var(--s5)", "var(--s6)"];

export const halo = (color: string): string => `color-mix(in srgb, ${color} 24%, transparent)`;

export interface Watched {
  id: string;
  name: string;
  /** Colour of this place in the watchlist. */
  slot: string;
  position: number;
  /** `null` while the application is not running. */
  app: AppView | null;
}

export interface Running extends Watched {
  app: AppView;
  /** The compared metric over the selected range. */
  values: Values;
  avg: number;
  peak: number;
}

export interface Comparison {
  watched: Watched[];
  running: Running[];
  metric: MetricInfo;
  /** Why nothing can be charted, or `null` when something can. */
  unavailable: string | null;
  lowCpu: Running | null;
  highCpu: Running | null;
  lowMem: Running | null;
  highMem: Running | null;
  range: string;
}

/** A series that has at least the current value, for an app just launched. */
function filled(values: Values, current: number): Values {
  if (values.some((value) => value !== null)) return values;
  return [...Array<null>(POINTS - 1).fill(null), current];
}

export function compare(model: Model, state: State): Comparison {
  const metric = metrics(model.dedupe)[state.compareMetric];
  const watched: Watched[] = (state.watch ?? []).map((entry, position) => ({
    id: entry.id,
    name: model.byId.get(entry.id)?.name ?? entry.name,
    slot: SLOTS[position % SLOTS.length],
    position,
    app: model.byId.get(entry.id) ?? null,
  }));

  const running: Running[] = [];
  for (const item of watched) {
    if (!item.app) continue;
    const series = model.frame?.series[item.id];
    const cpu = known(filled(history(series, "cpu", model.dedupe), item.app.cpu));
    running.push({
      ...item,
      app: item.app,
      values: filled(history(series, state.compareMetric, model.dedupe), metric.now(item.app)),
      avg: average(cpu),
      peak: maximum(cpu),
    });
  }

  const pick = (better: (a: Running, b: Running) => boolean): Running | null =>
    running.length > 1 ? running.reduce((best, item) => (better(item, best) ? item : best)) : null;

  let unavailable: string | null = null;
  if (!model.frame) {
    unavailable = "Waiting for the first sample.";
  } else if (running.length === 0) {
    unavailable =
      "None of the applications you picked are running. Lines appear as soon as one launches.";
  } else if (state.compareMetric === "net" && model.netOff) {
    unavailable = model.win
      ? state.etw
        ? "Windows only reports per-app network to administrators. Close AppDaddy, then right-click it and choose Run as administrator."
        : "Per-app network is turned off. Turn on the elevated ETW session in Settings to compare network use."
      : "Per-app network statistics are unavailable, so network use cannot be compared.";
  }

  return {
    watched,
    running,
    metric,
    unavailable,
    lowCpu: pick((a, b) => a.avg < b.avg),
    highCpu: pick((a, b) => a.avg > b.avg),
    lowMem: pick((a, b) => a.app.mem < b.app.mem),
    highMem: pick((a, b) => a.app.mem > b.app.mem),
    range: RANGE_LABELS[state.range],
  };
}
