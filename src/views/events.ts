/** The Events view: processes starting, exiting and changing owner. */

import { clockTime } from "../core/format";
import type { Model } from "../core/model";
import type { State } from "../core/state";
import type { EventKind } from "../core/types";
import { html, type Html } from "../ui/dom";
import { MONO, card } from "./shared";

const SHOWN = 16;

const KINDS: Record<EventKind, string> = {
  Spawned: "var(--ok)",
  Exited: "var(--tx2)",
  Regrouped: "var(--tx)",
  Orphaned: "var(--warn)",
  Identified: "var(--accTx)",
};

export function eventsView(model: Model, state: State): Html {
  const filters: (EventKind | "all")[] = ["all", ...(Object.keys(KINDS) as EventKind[])];
  const events = (model.frame?.snapshot.events ?? [])
    .filter((event) => state.eventFilter === "all" || event.kind === state.eventFilter)
    .slice(0, SHOWN);

  return html`<div data-key="view-events" style="display: flex; flex-direction: column; gap: 14px">
<div role="group" aria-label="Event type" style="display: flex; flex-wrap: wrap; gap: 8px">
${filters.map((filter) => {
  const on = state.eventFilter === filter;
  return html`<button data-act="eventFilter" data-arg="${filter}" aria-pressed="${on ? "true" : "false"}" style="min-height: 40px; padding: 0 16px; border: 1px solid var(--line2); border-radius: 99px; font-size: 13px; font-weight: 500; background: ${on ? "var(--sel)" : "var(--card)"}; color: ${on ? "var(--selTx)" : "var(--tx2)"}">${filter === "all" ? "All events" : filter}</button>`;
})}
</div>
<section class="rise" style="${card(30)}; overflow: hidden; padding: 6px 0">
${events.map(
  (event, index) => html`<div class="rise" style="animation-delay: ${index * 35}ms; display: flex; flex-wrap: wrap; align-items: center; gap: 16px; padding: 13px 22px; border-bottom: 1px solid var(--line)">
<span style="${MONO}; font-size: 12px; color: var(--tx3); width: 70px">${clockTime(event.atMs)}</span>
<span style="${MONO}; font-size: 10px; font-weight: 600; letter-spacing: 0.1em; padding: 4px 0; width: 92px; text-align: center; border: 1px solid ${KINDS[event.kind]}; border-radius: 6px; color: ${KINDS[event.kind]}">${event.kind.toUpperCase()}</span>
<span style="flex: 1 1 300px; font-size: 13px">${event.text}</span>
<span style="${MONO}; font-size: 12px; color: var(--tx3)">PID ${event.pid}</span>
</div>`,
)}
${
  events.length === 0
    ? html`<div data-key="empty" style="padding: 13px 22px; font-size: 13px; color: var(--tx2)">Nothing yet. Processes that start, exit or change application appear here.</div>`
    : null
}
</section>
</div>`;
}
