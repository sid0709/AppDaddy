/** Geometry of the design's SVG instruments. */

import type { Values } from "./types";

export const P = (value: number): string => value.toFixed(1);

export const known = (values: Values): number[] =>
  values.filter((value): value is number => value !== null);

export const average = (values: number[]): number =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;

export const maximum = (values: number[], floor = 0): number =>
  values.reduce((high, value) => (value > high ? value : high), floor);

export interface ChartPaths {
  line: string;
  area: string;
}

/**
 * Line and area paths for one series in a `width` × `height` box.
 *
 * Every bucket keeps its own vertex (those before the first sample sit on top
 * of it), so the path has a constant shape and can animate between samples.
 */
export function chart(values: Values, width: number, height: number, max?: number): ChartPaths {
  const first = values.findIndex((value) => value !== null);
  if (first < 0) return { line: "", area: "" };
  let last = values.length - 1;
  while (values[last] === null) last--;

  const peak = max || maximum(known(values), 1e-6) * 1.15;
  const x = (index: number) => (index / (values.length - 1)) * width;
  const y = (value: number) => height - 2 - (value / peak) * (height - 4);

  let line = "";
  let area = "";
  let end: number | null = null;
  for (let index = 0; index < values.length; index++) {
    const at = Math.min(last, Math.max(first, index));
    const value = values[at];
    if (value === null) {
      if (end !== null) area += ` L${P(end)},${height} Z`;
      end = null;
      continue;
    }
    const point = `${P(x(at))},${P(y(value))}`;
    if (end === null) {
      line += `M${point}`;
      area += `M${P(x(at))},${height} L${point}`;
    } else {
      line += ` L${point}`;
      area += ` L${point}`;
    }
    end = x(at);
  }
  if (end !== null) area += ` L${P(end)},${height} Z`;
  return { line, area };
}

const CENTER_X = 100;
const CENTER_Y = 96;

/** A point `radius` from the dial's centre; 0° is twelve o'clock. */
export const polar = (radius: number, degrees: number): [number, number] => {
  const radians = ((degrees - 90) * Math.PI) / 180;
  return [CENTER_X + radius * Math.cos(radians), CENTER_Y + radius * Math.sin(radians)];
};

/** Dial angle of a fraction of full scale. */
export const dialAngle = (fraction: number): number => -135 + 270 * fraction;

function arc(radius: number, from: number, to: number): string {
  const start = polar(radius, dialAngle(from));
  const end = polar(radius, dialAngle(to));
  const large = dialAngle(to) - dialAngle(from) > 180 ? 1 : 0;
  return `M${P(start[0])} ${P(start[1])} A${radius} ${radius} 0 ${large} 1 ${P(end[0])} ${P(end[1])}`;
}

export const DIAL = (() => {
  let minor = "";
  let major = "";
  for (let index = 0; index <= 50; index++) {
    const degrees = dialAngle(index / 50);
    const long = index % 10 === 0;
    const inner = polar(long ? 61 : 66, degrees);
    const outer = polar(71, degrees);
    const tick = `M${P(inner[0])} ${P(inner[1])} L${P(outer[0])} ${P(outer[1])} `;
    if (long) major += tick;
    else minor += tick;
  }
  return { track: arc(78, 0, 1), minor, major, red: arc(84, 0.85, 1) };
})();

/** Ticks of a horizontal scale: every `major`th of `count` steps is long. */
function ticks(count: number, step: number, long: string, short: string) {
  let minor = "";
  let major = "";
  for (let index = 0; index <= count; index++) {
    const x = index * step;
    if (index % 10 === 0) major += `M${x} ${long} `;
    else minor += `M${x} ${short} `;
  }
  return { minor, major };
}

export const RULER = ticks(40, 5, "2 V16", "9 V16");
export const TIME_TICKS = ticks(60, 10, "0 V10", "5 V10");
export const BOX_TICKS = ticks(40, 10, "0 V8", "4 V8");

export const VALUE_TICKS = (() => {
  let path = "";
  for (let index = 0; index <= 20; index++) {
    const y = Math.min(279, Math.max(1, index * 14));
    path += `M0 ${y} H${index % 5 === 0 ? 18 : 8} `;
  }
  return path;
})();

/** Position of the marker on a 200-wide ruler. */
export const rulerX = (fraction: number): string =>
  P(Math.max(0.5, Math.min(199.5, fraction * 200)));
