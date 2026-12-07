// Raw values of depressions for copies and downloads: one place for the field names, the rounding and
// the credit, so the place card's copies (ui/attributes.js) and the table's downloads (the data
// worker) write the same numbers. Field names are the dataset's columns where the value is one
// (docs/outputs.md); the explorer's own are listed in docs/explorer.md. Values are raw, in SI units
// (m, m², m³, mm), as the files hold them. Pure: used by the page and the data worker.

import { DATASET } from "./config.js";

// float32 values from the packs, without the float noise (0.9399999976 -> 0.94)
export const num = (x) => (Number.isFinite(x) ? Number(x.toPrecision(7)) : null);
export const WATER_CLASS = ["", "too_small", "too_few_views", "never_seen_wet", "some_years", "seasonal", "permanent"];
export const GRADE = (g) => (g ? "ABCD"[g - 1] : null);
export const CREDIT = `h3-lowpoints dataset ${DATASET.version}, doi:${DATASET.doi}, CC BY 4.0`;

// The next depression its overflow reaches (the dataset's spill_to): 0 when it leaves the mapped
// land, null when the path is not drawn that far. A row from the table carries it (spillTo); a
// selected depression has its overflow path (chain).
export function spillTo(d) {
  if (d.spillTo !== undefined) return d.spillTo;
  if (d.chainSteps >= 1) return d.chainIds[1];
  return d.chainLeaves ? "0" : null;
}

// The columns of a download of the depressions in view, in order. Fields a depression does not have
// (no extras or no evidence where it lies) are left empty.
export const COLUMNS = ["id", "h3_lowpoint", "cell_lat", "cell_lon", "max_depth_m", "area_m2", "volume_m3", "catchment_area_m2",
  "curve_number", "fills_in_years", "rain_to_fill_mm", "spill_to", "drained", "landlocked", "water_level_m", "ground_m",
  "road_m", "road_class", "water_class", "wet_years", "clear_years", "first_wet_year", "last_wet_year", "wettest_month",
  "scenes_observed", "scenes_flooded", "grade", "base_grade", "road_dam", "breached_depth_m", "bridge_crossing"];

// one depression's row (d: as the data worker describes a depression)
export function exportRecord(d) {
  const ev = d.evidence && (d.wclass || d.grade);
  return {
    id: d.id, h3_lowpoint: d.low, cell_lat: Number(d.lat.toFixed(6)), cell_lon: Number(d.lon.toFixed(6)),
    max_depth_m: num(d.depth), area_m2: num(d.area), volume_m3: num(d.volume), catchment_area_m2: num(d.catchment),
    curve_number: num(d.curveNumber), fills_in_years: d.fillsInYears === Infinity ? "inf" : num(d.fillsInYears),
    rain_to_fill_mm: num(d.rainToFill), spill_to: spillTo(d), drained: d.drained, landlocked: d.landlocked,
    water_level_m: d.extras ? num(d.rimM) : null, ground_m: d.extras ? num(d.groundM) : null,
    road_m: d.extras && Number.isFinite(d.roadM) ? num(d.roadM) : null, road_class: d.extras ? d.road : null,
    water_class: ev ? WATER_CLASS[d.wclass] || null : null, wet_years: ev ? d.wetYears : null, clear_years: ev ? d.clearYears : null,
    first_wet_year: ev && d.firstWet ? d.firstWet : null, last_wet_year: ev && d.lastWet ? d.lastWet : null,
    wettest_month: ev && d.wettestMonth ? d.wettestMonth : null,
    scenes_observed: ev ? d.radarObserved : null, scenes_flooded: ev ? d.radarFlooded : null,
    grade: ev ? GRADE(d.grade) : null, base_grade: ev ? GRADE(d.baseGrade) : null,
    road_dam: ev ? d.roadDam : null, breached_depth_m: ev ? num(d.breachedM) : null, bridge_crossing: ev ? d.bridge : null,
  };
}

export const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// A CSV of rows (objects with the same keys), with the credit as a last column on every row
export function toCsv(rows, columns) {
  const head = [...columns, "source"].join(",");
  return `${head}\n${rows.map((r) => [...columns.map((c) => csvCell(r[c])), csvCell(CREDIT)].join(",")).join("\n")}\n`;
}

// GeoJSON points at the centre of each lowest point's H3 cell, with the credit
export function toGeojson(rows) {
  return JSON.stringify({ type: "FeatureCollection", attribution: CREDIT,
    features: rows.map((r) => ({ type: "Feature", id: r.id, geometry: { type: "Point", coordinates: [r.cell_lon, r.cell_lat] }, properties: r })) });
}
