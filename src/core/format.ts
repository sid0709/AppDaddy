/** Number formats from the design. Memory in MB, rates in KB/s, totals in KB. */

export const fmtMem = (mb: number): string =>
  mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`;

export const fmtRate = (kb: number): string =>
  kb >= 1024
    ? `${(kb / 1024).toFixed(1)} MB/s`
    : `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)} KB/s`;

export const fmtBytes = (kb: number): string =>
  kb >= 1048576
    ? `${(kb / 1048576).toFixed(2)} GB`
    : kb >= 1024
      ? `${(kb / 1024).toFixed(0)} MB`
      : `${Math.round(kb)} KB`;

export const fmtShort = (kb: number): string =>
  kb >= 1024 ? `${(kb / 1024).toFixed(1)}M` : `${kb >= 10 ? Math.round(kb) : kb.toFixed(1)}K`;

export const pct = (value: number): string => `${value.toFixed(1)}%`;

export const fmtDuration = (secs: number): string =>
  secs < 60
    ? `${Math.round(secs)}s`
    : secs < 3600
      ? `${Math.round(secs / 60)}m`
      : `${(secs / 3600).toFixed(secs < 36000 ? 1 : 0)}h`;

const pad = (value: number): string => (value < 10 ? `0${value}` : `${value}`);

export function hms(secs: number): string {
  const whole = Math.floor(secs);
  return `${pad(Math.floor(whole / 3600))}:${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}`;
}

export function clockTime(atMs: number): string {
  const at = new Date(atMs);
  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}
