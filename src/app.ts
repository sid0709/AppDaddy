/**
 * Holds what the user has chosen and the newest engine frame, fetches the data
 * the open view needs and redraws.
 */

import { DEFAULT_WATCH, QUICK_SETS, isKnownApp, type KnownApp } from "./core/catalog";
import type { Backend } from "./core/backend";
import { POINTS, buildModel, type Model } from "./core/model";
import {
  loadState,
  saveState,
  type Metric,
  type SortKey,
  type State,
  type Theme,
  type TraceMode,
  type View,
  type WatchEntry,
} from "./core/state";
import type {
  EventKind,
  Frame,
  FrameRequest,
  InstalledApp,
  Platform,
  SeriesKey,
} from "./core/types";
import { morph, type Html } from "./ui/dom";
import { appsView, selectedApp } from "./views/apps";
import { compareView } from "./views/compare";
import { WATCH_LIMIT } from "./views/compare/context";
import { candidates } from "./views/compare/watchlist";
import { eventsView } from "./views/events";
import { defaultLines, historyView, isLineHidden } from "./views/history";
import { settingsView } from "./views/settings";
import { shell } from "./views/shell";

type Toggle = "dedupe" | "orphans" | "etw" | "groupBySignature";

/** How many applications a fresh install compares. */
const DEFAULT_COUNT = 3;

const HISTORY_SERIES: Record<Metric, (dedupe: boolean) => SeriesKey[]> = {
  cpu: () => ["cpu"],
  mem: (dedupe) => [dedupe ? "mem" : "rss"],
  net: () => ["rx", "tx"],
  disk: () => ["read", "write"],
};

/** Parts of a long view that need no redraw while they are scrolled away. */
const DEFERRABLE = '[data-key="view-compare"] > *, [data-trace]';

/** Whether an element is on screen, or about to be scrolled onto it. */
function inSight(element: Element): boolean {
  const { top, bottom } = element.getBoundingClientRect();
  return bottom > -40 && top < window.innerHeight + 40;
}

export class App {
  private readonly root: Element;
  private readonly backend: Backend;
  private readonly state: State = loadState();
  private frame: Frame | null = null;
  private installed: InstalledApp[] = [];
  private installedKnown = false;
  private platform: Platform = /Windows/i.test(navigator.userAgent) ? "win" : "mac";
  private cached: { key: string; model: Model } | null = null;
  /** History lines shown by default, fixed while a metric and range are open. */
  private shownLines: { key: string; ids: Set<string> } | null = null;
  private requested = "";
  private fetching = false;
  private stale = false;
  private scheduled = false;
  private waiting = new Set<Element>();

  constructor(root: Element, backend: Backend) {
    this.root = root;
    this.backend = backend;
  }

  start(): void {
    this.applyTheme();
    this.listen();
    this.render();
    void this.backend.setSettings(this.settings()).catch(console.error);
    void this.backend
      .onSampled(() => {
        if (!document.hidden) void this.refresh();
      })
      .catch(console.error);
    // Motion is for someone watching. In a window left in the background the
    // values still update, without costing a repaint on every frame.
    void this.backend
      .onFocus((focused) => document.documentElement.classList.toggle("calm", !focused))
      .catch(console.error);
    const catchUp = () => this.catchUp();
    document.addEventListener("scroll", catchUp, { capture: true, passive: true });
    window.addEventListener("resize", catchUp);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void this.refresh();
    });
    void this.refresh();
    void this.loadInstalled();
  }

  private settings() {
    const { interval, groupBySignature, etw } = this.state;
    return { intervalMs: interval, groupBySignature, etw };
  }

  private model(): Model {
    const { orphans, dedupe } = this.state;
    const key = `${this.frame?.snapshot.seq}|${this.frame?.stepSecs}|${orphans}|${dedupe}|${this.platform}`;
    if (this.cached?.key !== key || this.cached.model.frame !== this.frame) {
      this.cached = { key, model: buildModel(this.frame, this.state, this.platform) };
    }
    return this.cached.model;
  }

  /** The data the open view needs. */
  private request(): FrameRequest {
    const { state } = this;
    switch (state.view) {
      case "compare": {
        const ids = (state.watch ?? []).map((entry) => entry.id);
        return { range: state.range, ids, metrics: [] };
      }
      case "overview": {
        const selected = selectedApp(this.model(), state);
        return { range: state.range, ids: selected ? [selected.id] : [], metrics: [] };
      }
      case "history":
        return { range: state.range, ids: null, metrics: HISTORY_SERIES[state.metric](state.dedupe) };
      default:
        return { range: 0, ids: [], metrics: [] };
    }
  }

  private get outdated(): boolean {
    return JSON.stringify(this.request()) !== this.requested;
  }

  private async refresh(): Promise<void> {
    if (this.fetching) {
      this.stale = true;
      return;
    }
    this.fetching = true;
    try {
      const request = this.request();
      const frame = await this.backend.frame(request);
      // The same question with a newer answer: nothing the user did.
      const tick = JSON.stringify(request) === this.requested;
      this.requested = JSON.stringify(request);
      this.frame = frame;
      this.platform = frame.platform;
      this.state.paused = frame.paused;
      this.settle();
      this.render(tick);
      if (this.outdated) this.stale = true;
    } catch (error) {
      console.error(error);
    } finally {
      this.fetching = false;
    }
    if (this.stale) {
      this.stale = false;
      await this.refresh();
    }
  }

  private async loadInstalled(): Promise<void> {
    try {
      this.installed = await this.backend.installedApps();
    } catch (error) {
      console.error(error);
    }
    this.installedKnown = true;
    this.redraw();
  }

  /** Fills in choices that depend on what is running. */
  private settle(): void {
    const { state } = this;
    const model = this.model();
    if (model.apps.length === 0) return;
    if (state.watch === null) {
      // Idle apps can be part of the default, so wait for the installed list.
      if (!this.installedKnown) return;
      state.watch = defaultWatch(model, this.installed);
      saveState(state);
    }
    // Kept, not recomputed per frame, so the detail panel does not jump around.
    if (!state.selected || !model.byId.has(state.selected)) {
      state.selected = selectedApp(model, state)?.id ?? null;
    }
  }

  private redraw(): void {
    this.settle();
    this.render();
    if (this.outdated) void this.refresh();
  }

  private update(change: Partial<State>): void {
    Object.assign(this.state, change);
    saveState(this.state);
    this.redraw();
  }

  private render(tick = false): void {
    const model = this.model();
    // On a tick, what is scrolled out of sight waits: redrawing and animating
    // it costs as much as what is visible.
    const hidden = tick ? [...this.root.querySelectorAll(DEFERRABLE)].filter((part) => !inSight(part)) : [];
    this.waiting = new Set(hidden);
    morph(this.root, shell(model, this.state, this.view(model)), (element) => this.waiting.has(element));
  }

  /** Draws a waiting part as soon as it comes into sight. */
  private catchUp(): void {
    if (![...this.waiting].some(inSight)) return;
    // It should arrive current, not animate from what it showed long ago.
    const { classList } = document.documentElement;
    const calm = classList.contains("calm");
    classList.add("calm");
    this.render();
    void document.body.offsetHeight;
    classList.toggle("calm", calm);
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.render();
    });
  }

  private view(model: Model): Html {
    const { state } = this;
    switch (state.view) {
      case "compare":
        return compareView(model, state, this.installed);
      case "overview":
        return appsView(model, state);
      case "history":
        return historyView(model, state, this.lines(model));
      case "events":
        return eventsView(model, state);
      case "settings":
        return settingsView(model, state);
    }
  }

  private lines(model: Model): Set<string> {
    const key = `${this.state.metric}|${this.state.range}`;
    if (this.shownLines?.key === key) return this.shownLines.ids;
    const ids = defaultLines(model, this.state);
    // Ranking waits until the frame carries every application's history.
    const complete = Object.keys(model.frame?.series ?? {}).length >= model.apps.length;
    if (model.apps.length > 0 && complete) this.shownLines = { key, ids };
    return ids;
  }

  private applyTheme(): void {
    const { theme } = this.state;
    const { classList } = document.documentElement;
    classList.remove("th-light", "th-dark", "th-system");
    classList.add(`th-${theme}`);
    void this.backend.setWindowTheme(theme === "system" ? null : theme).catch(console.error);
  }

  private pushSettings(): void {
    void this.backend.setSettings(this.settings()).catch(console.error);
  }

  private toggleWatch(id: string): void {
    const watch = this.state.watch ?? [];
    if (watch.some((entry) => entry.id === id)) {
      this.update({ watch: watch.filter((entry) => entry.id !== id) });
    } else if (watch.length < WATCH_LIMIT) {
      const name =
        this.model().byId.get(id)?.name ??
        this.installed.find((app) => app.id === id)?.name ??
        id;
      this.update({ watch: [...watch, { id, name }] });
    } else {
      this.render(); // Put a ticked checkbox back.
    }
  }

  private listen(): void {
    this.root.addEventListener("click", (event) => {
      const target = (event.target as Element).closest<HTMLElement>("[data-act]");
      if (target) this.act(target.dataset.act ?? "", target.dataset.arg ?? "");
    });
    this.root.addEventListener("change", (event) => {
      const target = event.target as HTMLElement;
      if (target.dataset.change === "watch") this.toggleWatch(target.dataset.arg ?? "");
    });
    this.root.addEventListener("input", (event) => {
      const target = event.target as HTMLInputElement;
      const field = target.dataset.input;
      if (field === "q" || field === "pickQuery") this.update({ [field]: target.value });
    });

    this.root.addEventListener("pointermove", (event) => {
      const { clientX } = event as PointerEvent;
      const plot = (event.target as Element).closest("[data-trace]");
      if (!plot) return;
      const box = plot.getBoundingClientRect();
      const at = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
      const hover = Math.round(at * (POINTS - 1));
      if (hover !== this.state.hover) {
        this.state.hover = hover;
        this.schedule();
      }
    });
    this.root.addEventListener("pointerout", (event) => {
      const { relatedTarget } = event as PointerEvent;
      const plot = (event.target as Element).closest("[data-trace]");
      if (!plot || plot.contains(relatedTarget as Node | null)) return;
      if (this.state.hover !== null) {
        this.state.hover = null;
        this.schedule();
      }
    });
  }

  private act(action: string, argument: string): void {
    const { state } = this;
    switch (action) {
      case "view":
        this.shownLines = null;
        this.update({ view: argument as View, hover: null });
        break;
      case "theme":
        this.update({ theme: argument as Theme });
        this.applyTheme();
        break;
      case "pause": {
        const paused = !state.paused;
        void this.backend.setPaused(paused).catch(console.error);
        this.update({ paused });
        break;
      }
      case "picker":
        if (!state.pickOpen) void this.loadInstalled();
        this.update({ pickOpen: !state.pickOpen });
        break;
      case "watch":
        this.toggleWatch(argument);
        break;
      case "quickSet": {
        const model = this.model();
        const chosen = matching(model, this.installed, QUICK_SETS[Number(argument)].apps[model.platform]);
        if (chosen.length) this.update({ watch: chosen });
        break;
      }
      case "compareMetric":
        this.update({ compareMetric: argument as Metric });
        break;
      case "traceMode":
        this.update({ traceMode: argument as TraceMode, hover: null });
        break;
      case "range":
        this.update({ range: Number(argument), hover: null });
        break;
      case "group":
        this.update({ group: argument as State["group"] });
        break;
      case "sort": {
        const sort = argument as SortKey;
        this.update({ sort, dir: state.sort === sort ? (state.dir === 1 ? -1 : 1) : -1 });
        break;
      }
      case "select":
        this.update({ selected: argument });
        break;
      case "metric":
        this.update({ metric: argument as Metric });
        break;
      case "line": {
        const hidden = isLineHidden(state, this.lines(this.model()), argument);
        this.update({ hidden: { ...state.hidden, [argument]: !hidden } });
        break;
      }
      case "eventFilter":
        this.update({ eventFilter: argument as EventKind | "all" });
        break;
      case "interval":
        this.update({ interval: Number(argument) });
        this.pushSettings();
        break;
      case "toggle": {
        const key = argument as Toggle;
        this.update({ [key]: !state[key] });
        if (key === "etw" || key === "groupBySignature") this.pushSettings();
        break;
      }
    }
  }
}

/** The known applications of `wanted` that are running or installed. */
function matching(model: Model, installed: InstalledApp[], wanted: KnownApp[]): WatchEntry[] {
  const all = candidates(model, installed);
  return wanted.flatMap((known) => {
    const found = all.find((entry) => isKnownApp(known, entry.id, entry.name));
    return found ? [{ id: found.id, name: found.name }] : [];
  });
}

/** The browsers the design starts with, topped up with the largest apps. */
function defaultWatch(model: Model, installed: InstalledApp[]): WatchEntry[] {
  const chosen = matching(model, installed, DEFAULT_WATCH[model.platform]);
  const largest = model.apps
    .filter((app) => app.kind !== "system" && app.kind !== "orphan")
    .sort((a, b) => b.mem - a.mem);
  for (const app of largest) {
    if (chosen.length >= DEFAULT_COUNT) break;
    if (!chosen.some((entry) => entry.id === app.id)) chosen.push({ id: app.id, name: app.name });
  }
  return chosen;
}
