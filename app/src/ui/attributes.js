// Every attribute of one depression, once: the place card's "All attributes" table and the copies
// (one value, CSV, JSON, GeoJSON) are all built from this list. Field names are the dataset's columns
// (docs/outputs.md) where the value is one; the rest are named in docs/explorer.md ("All attributes").
// Exported values are raw, in SI units (m, m², m³, mm), as the files hold them; the table shows them
// formatted, in the chosen units, exactly as the panel always has.

import { DATASET } from "../config.js";
import * as f from "./format.js";

const both = (x) => `${f.esc(x.main)}${x.alt ? ` <small>${f.esc(x.alt)}</small>` : ""}`;
// float32 values from the packs, without the float noise (0.9399999976 -> 0.94)
const num = (x) => (Number.isFinite(x) ? Number(x.toPrecision(7)) : null);
const yes = (b) => (b ? "yes" : "no");

const WATER_CLASS = ["", "too_small", "too_few_views", "never_seen_wet", "some_years", "seasonal", "permanent"];
export const WATER_WORDS = ["", "too small for the satellite record to tell (under 3 Landsat pixels)", "seen too seldom to tell (fewer than 20 clear years)",
  "never seen wet", "seen wet in some years", "seen wet in at least half the years", "permanent water"];
const ROAD = ["no major road within 30 m", "on a major road", "road cut or underpass"];
export const MONTHS = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const GRADE = (g) => (g ? "ABCD"[g - 1] : null);

export const CREDIT = `h3-lowpoints dataset ${DATASET.version}, doi:${DATASET.doi}, CC BY 4.0`;

// The next depression its overflow reaches (the dataset's spill_to): 0 when it leaves the mapped
// land, null when the path is not drawn that far
function spillTo(d) {
  if (d.chainSteps >= 1) return d.chainIds[1];
  return d.chainLeaves ? "0" : null;
}

// One row: label, field names with their raw values, the value as shown, and a note
export function rows(d) {
  const deep = f.depth(d.depth), storm = f.fillsIn(d.fillsInYears);
  const R = [
    { label: "Depth when full <small>(below its rim)</small>", fields: { max_depth_m: num(d.depth) }, html: both(deep) },
  ];
  if (d.extras) R.push(
    { label: "Rim, where water spills out <small>(above sea level, NAVD 88)</small>", fields: { water_level_m: num(d.rimM) }, html: both(f.elevation(d.rimM)) },
    { label: "Lowest ground <small>(above sea level)</small>", fields: { ground_m: num(d.groundM) }, html: both(f.elevation(d.groundM)) });
  R.push(
    { label: "Area when full", fields: { area_m2: num(d.area) }, html: both(f.area(d.area)) },
    { label: "Volume when full", fields: { volume_m3: num(d.volume) }, html: both(f.volume(d.volume)) },
    { label: "Land draining into it", fields: { catchment_area_m2: num(d.catchment) }, html: both(f.area(d.catchment)) },
    { label: "Curve number <small>(how much rain runs off, 0-100)</small>", fields: { curve_number: num(d.curveNumber) },
      html: Number.isFinite(d.curveNumber) ? d.curveNumber.toFixed(0) : "–" },
    { label: "Storm that fills it <small>(24 h, NOAA Atlas 14, with upstream water)</small>",
      fields: { fills_in_years: d.fillsInYears === Infinity ? "inf" : num(d.fillsInYears) },
      html: f.esc(storm.short), note: storm.text },
    { label: "Rain that fills it from its own land alone", fields: { rain_to_fill_mm: num(d.rainToFill) }, html: both(f.rain(d.rainToFill)) },
    { label: "Overflows into <small>(dataset id; 0: off the mapped land)</small>", fields: { spill_to: spillTo(d) },
      html: spillTo(d) === null ? "not drawn this far" : spillTo(d) === "0" ? "off the mapped land" : f.esc(spillTo(d)) },
    { label: "Depressions overflowing into it", fields: { upstream_count: d.upstream },
      html: `${f.int(d.upstream)}${d.receivesOutside ? " <small>and some from neighbouring areas</small>" : ""}` },
    { label: "Hexagons it covers <small>(H3 level 10)</small>", fields: { cells: d.cellCount }, html: f.int(d.cellCount) },
    { label: "Likely drained <small>(stream, ditch or canal within 30 m, or a highway at its overflow)</small>", fields: { drained: d.drained }, html: yes(d.drained) },
    { label: "Landlocked <small>(no sign of drainage in mapped lines)</small>", fields: { landlocked: d.landlocked }, html: yes(d.landlocked) });
  if (d.extras) R.push(
    { label: "Nearest major road <small>(from the lowest point; Census TIGER 2024)</small>", fields: { road_m: Number.isFinite(d.roadM) ? num(d.roadM) : null },
      html: Number.isFinite(d.roadM) ? both(f.distance(d.roadM)) : "over 100 m" },
    { label: "Road feature <small>(Census TIGER 2024)</small>", fields: { road_class: d.road }, html: ROAD[d.road] || "–" });
  if (d.evidence && (d.wclass || d.grade)) {
    R.push(
      { label: "Water history <small>(Landsat, JRC 1984-2021)</small>", fields: { water_class: WATER_CLASS[d.wclass] || null }, html: f.esc(WATER_WORDS[d.wclass] || "–") },
      { label: "Years seen wet <small>(of the clear years)</small>", fields: { wet_years: d.wetYears, clear_years: d.clearYears },
        html: d.clearYears != null ? `${f.int(d.wetYears)} of ${f.int(d.clearYears)}` : "–" });
    if (d.firstWet) R.push({ label: "First and last year seen wet", fields: { first_wet_year: d.firstWet, last_wet_year: d.lastWet }, html: `${d.firstWet} · ${d.lastWet}` });
    if (d.wettestMonth) R.push({ label: "Month water came back most often", fields: { wettest_month: d.wettestMonth }, html: MONTHS[d.wettestMonth] });
    R.push(
      { label: "Radar scenes that saw it · flooded <small>(Copernicus GFM sample)</small>", fields: { scenes_observed: d.radarObserved, scenes_flooded: d.radarFlooded },
        html: `${f.int(d.radarObserved)} · ${f.int(d.radarFlooded)}` });
    if (d.floodDays.length) R.push({ label: "Days seen flooded", fields: { flood_days: d.floodDays.join(";") }, html: f.esc(d.floodDays.join(", ")) });
    R.push(
      { label: "Grade <small>(A to D; base grade from depth)</small>", fields: { grade: GRADE(d.grade), base_grade: GRADE(d.baseGrade) },
        html: d.grade ? `${GRADE(d.grade)} <small>base ${GRADE(d.baseGrade) || "–"}</small>` : "–" },
      { label: "Likely held by a road embankment", fields: { road_dam: d.roadDam, breached_depth_m: num(d.breachedM) },
        html: `${yes(d.roadDam)}${d.breachedM != null ? ` <small>${f.esc(f.depth(d.breachedM).main)} deep once cut</small>` : ""}` },
      { label: "A bridge passes over it", fields: { bridge_crossing: d.bridge }, html: yes(d.bridge) });
  }
  R.push(
    { label: "Lowest point <small>(centre of its H3 level-10 cell)</small>", fields: { cell_lat: Number(d.lat.toFixed(6)), cell_lon: Number(d.lon.toFixed(6)) },
      html: `≈ ${d.lat.toFixed(4)}, ${d.lon.toFixed(4)}` },
    { label: "Lowest point cell", fields: { h3_lowpoint: d.low }, html: `<span class="mono">${f.esc(d.low)}</span>` },
    { label: "Dataset id", fields: { id: d.id }, html: `<span class="mono">${f.esc(d.id)}</span>` });
  return R;
}

// all fields in one object, in table order; the dataset's id first
export function record(d) {
  const o = {};
  for (const r of rows(d)) Object.assign(o, r.fields);
  const { id, ...rest } = o;
  return { id, ...rest };
}

const cell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function csv(d) {
  const o = { ...record(d), source: CREDIT };
  return `${Object.keys(o).join(",")}\n${Object.values(o).map(cell).join(",")}\n`;
}
export function json(d) {
  return JSON.stringify({ ...record(d), source: CREDIT }, null, 2);
}
// the depression's hexagons as one MultiPolygon, with every attribute
export function geojson(d) {
  const r6 = (c) => c.map(([x, y]) => [Number(x.toFixed(6)), Number(y.toFixed(6))]);
  return JSON.stringify({
    type: "FeatureCollection",
    attribution: CREDIT,
    features: [{ type: "Feature", id: d.id, properties: record(d),
      geometry: { type: "MultiPolygon", coordinates: d.cells.features.map((ft) => [r6(ft.geometry.coordinates[0])]) } }],
  });
}
// one row's raw value(s), for its copy button
export const rawText = (r) => Object.values(r.fields).map((v) => (v === null ? "" : String(v))).join(", ");
