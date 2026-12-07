// Filters of the depressions drawn at city and street scale, as one key string: the link's show=
// part, and the "mode" the data worker caches its hexagons under. "all", the two presets "undrained"
// (hide likely drained and road features) and "ab" (grade A or B only), or parts joined by "_":
//   d0.5-2   depth when full, m (either end may be left open: d1- or d-2)
//   v100-    volume when full, m³
//   y2-100   fills in the 2- to 100-year 24-hour storm (inf: not even the 1,000-year storm)
//   land     landlocked only          drain   likely drained only
//   noroad   no road feature          road    road features only (on a major road, road cut, underpass)
//   gAB      grades A and B (letters A to D, N for no evidence)
// The same filters always give the same key (keyOf), so a preset chosen by hand reads as the preset.
// Pure: used by the page, the data worker and the checks.

import { full } from "./levels.js";

export const STORMS = [1, 2, 5, 10, 25, 50, 100, 200, 500, 1000];
export const GRADES = "ABCDN";
const PRESETS = { undrained: "land_noroad", ab: "gAB" };

export function empty() {
  return { depth: [null, null], volume: [null, null], fills: [null, null], drainage: "any", road: "any", grades: "" };
}

const num = (s) => (s === "" ? null : s === "inf" ? Infinity : Number(s));
const range = (s) => { const [a, b] = s.split("-"); return [num(a ?? ""), num(b ?? "")]; };
const okRange = (r) => r.every((x) => x === null || (Number.isFinite(x) && x >= 0) || x === Infinity) && !(r[0] !== null && r[1] !== null && r[0] > r[1]);

// key -> filters (null for a key that cannot be read)
export function parse(key) {
  const f = empty();
  if (!key || key === "all") return f;
  const k = PRESETS[key] || key;
  for (const part of k.split("_")) {
    if (/^d[0-9.]*-[0-9.]*$/.test(part)) f.depth = range(part.slice(1));
    else if (/^v[0-9.]*-[0-9.]*$/.test(part)) f.volume = range(part.slice(1));
    else if (/^y(\d+|inf)?-(\d+|inf)?$/.test(part)) f.fills = range(part.slice(1));
    else if (part === "land" || part === "drain") f.drainage = part === "land" ? "landlocked" : "drained";
    else if (part === "noroad" || part === "road") f.road = part === "noroad" ? "none" : "only";
    else if (/^g[ABCDN]+$/.test(part)) f.grades = [...new Set(part.slice(1))].sort((a, b) => GRADES.indexOf(a) - GRADES.indexOf(b)).join("");
    else return null;
  }
  if (![f.depth, f.volume, f.fills].every(okRange)) return null;
  return f;
}

const out = (x) => (x === null ? "" : x === Infinity ? "inf" : String(Number(x.toPrecision(4))));
// filters -> the one key for them
export function keyOf(f) {
  const parts = [];
  if (f.depth.some((x) => x !== null)) parts.push(`d${out(f.depth[0])}-${out(f.depth[1])}`);
  if (f.volume.some((x) => x !== null)) parts.push(`v${out(f.volume[0])}-${out(f.volume[1])}`);
  if (f.fills.some((x) => x !== null)) parts.push(`y${out(f.fills[0])}-${out(f.fills[1])}`);
  if (f.drainage !== "any") parts.push(f.drainage === "landlocked" ? "land" : "drain");
  if (f.road !== "any") parts.push(f.road === "none" ? "noroad" : "road");
  if (f.grades && f.grades.length < GRADES.length) parts.push(`g${f.grades}`);
  const key = parts.join("_");
  if (!key) return "all";
  for (const [name, k] of Object.entries(PRESETS)) if (k === key) return name;
  return key;
}

// how many filters are on
export const count = (f) => [f.depth.some((x) => x !== null), f.volume.some((x) => x !== null), f.fills.some((x) => x !== null),
  f.drainage !== "any", f.road !== "any", !!f.grades && f.grades.length < GRADES.length].filter(Boolean).length;

// Depressions left out by the filters: a Uint8Array (1 = left out), or null when none is.
// pk: a pack; ex: its extras (rim, road), or null; ev: its evidence (grade), or null. Without the
// extras file the road filter leaves none out, and without the evidence file the grade filter leaves
// none out (as the two presets always have).
export function mask(f, pk, ex, ev) {
  if (!f || !count(f)) return null;
  const n = pk.n, skip = new Uint8Array(n);
  const [d0, d1] = f.depth, [v0, v1] = f.volume, [y0, y1] = f.fills;
  const useFills = y0 !== null || y1 !== null, useRoad = f.road !== "any" && ex, useGrade = f.grades && f.grades.length < GRADES.length && ev;
  for (let i = 0; i < n; i++) {
    let left = false;
    if (d0 !== null || d1 !== null) { const d = full(pk, i, pk.depths); left = (d0 !== null && d < d0) || (d1 !== null && d > d1); }
    if (!left && (v0 !== null || v1 !== null)) { const v = full(pk, i, pk.vols); left = (v0 !== null && v < v0) || (v1 !== null && v > v1); }
    if (!left && useFills) { const y = pk.fills_in_years[i]; left = Number.isNaN(y) || (y0 !== null && y < y0) || (y1 !== null && y > y1); }
    if (!left && f.drainage !== "any") { const drained = (pk.flags[i] & 1) === 1; left = f.drainage === "landlocked" ? drained : !drained; }
    if (!left && useRoad) { const road = ex.road[i] > 0; left = f.road === "none" ? road : !road; }
    if (!left && useGrade) left = !f.grades.includes(GRADES[ev.grade[i] ? ev.grade[i] - 1 : 4]);
    skip[i] = left ? 1 : 0;
  }
  return skip;
}

// the filters in a few words, for the toast and the table ("depth 0.5 to 2 m · landlocked")
export function describe(f, fmt) {
  const r = ([a, b], show) => (a !== null && b !== null ? `${show(a)} to ${show(b)}` : a !== null ? `at least ${show(a)}` : `at most ${show(b)}`);
  const yr = (y) => (y === Infinity ? "none" : `${y}-year`);
  const words = [];
  if (f.depth.some((x) => x !== null)) words.push(`depth ${r(f.depth, fmt.depth)}`);
  if (f.volume.some((x) => x !== null)) words.push(`volume ${r(f.volume, fmt.volume)}`);
  if (f.fills.some((x) => x !== null)) words.push(`fills in ${r(f.fills, yr)} storm`);
  if (f.drainage !== "any") words.push(f.drainage === "landlocked" ? "landlocked" : "likely drained");
  if (f.road !== "any") words.push(f.road === "none" ? "no road features" : "road features only");
  if (f.grades && f.grades.length < GRADES.length) words.push(`grade ${f.grades.split("").map((g) => (g === "N" ? "none" : g)).join(", ")}`);
  return words.join(" · ");
}
