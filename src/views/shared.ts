/** Fragments and style rules the views have in common. */

import { html, type Html } from "../ui/dom";
import { RANGE_LABELS } from "../core/model";

export const MONO = "font-family: 'IBM Plex Mono', monospace";

export const GLASS = "backdrop-filter: var(--blur); -webkit-backdrop-filter: var(--blur)";

/** The surface every panel sits on; the radius differs per panel. */
export const card = (radius: number): string =>
  `background: var(--card); border: 1px solid var(--line); border-radius: ${radius}px; box-shadow: var(--shadow); ${GLASS}`;

export const EYEBROW = `${MONO}; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--tx3)`;

/** Colours of one option in a segmented control. */
export const segment = (on: boolean) => ({
  bg: on ? "var(--sel)" : "transparent",
  fg: on ? "var(--selTx)" : "var(--tx2)",
  pressed: on ? "true" : "false",
});

interface RangeButtons {
  selected: number;
  /** Style rules that differ between the places range buttons appear. */
  size: string;
  padding: string;
}

export function rangeButtons({ selected, size, padding }: RangeButtons): Html[] {
  return RANGE_LABELS.map((label, index) => {
    const option = segment(selected === index);
    return html`<button data-act="range" data-arg="${index}" aria-pressed="${option.pressed}" style="${size}; padding: ${padding}; border: none; border-radius: 99px; ${MONO}; background: ${option.bg}; color: ${option.fg}; transition: background 0.25s, color 0.25s">${label}</button>`;
  });
}

export const dot = (color: string, size = 10): Html =>
  html`<span aria-hidden="true" style="width: ${size}px; height: ${size}px; border-radius: 50%; background: ${color}"></span>`;
