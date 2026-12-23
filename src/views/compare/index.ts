/** The Compare view: chosen applications side by side. */

import type { Model } from "../../core/model";
import type { State } from "../../core/state";
import type { InstalledApp } from "../../core/types";
import { html, type Html } from "../../ui/dom";
import { analytics } from "./analytics";
import { compare } from "./context";
import { findingsPanel } from "./findings";
import { gauges } from "./gauges";
import { composition, table } from "./summary";
import { trace } from "./trace";
import { watchlist } from "./watchlist";

export function compareView(model: Model, state: State, installed: InstalledApp[]): Html {
  const comparison = compare(model, state);
  return html`<div data-key="view-compare" style="display: flex; flex-direction: column; gap: 14px">
${watchlist(model, state, comparison, installed)}
${gauges(model, comparison)}
<div data-key="trace-row" style="display: flex; flex-wrap: wrap; gap: 14px; align-items: stretch">
${trace(model, state, comparison)}
${findingsPanel(model, comparison)}
</div>
${comparison.unavailable ? null : analytics(model, comparison)}
${table(model, comparison)}
${composition(model, comparison)}
</div>`;
}
