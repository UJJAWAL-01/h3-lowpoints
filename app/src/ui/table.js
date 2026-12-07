// The Layers tab's "More filters" form and the Table tab: what they say. The filters themselves are
// in filters.js; the rows come from the data worker (inView).

import { GRADES, STORMS, count, describe } from "../filters.js";
import * as f from "./format.js";

const FT = 3.28084, GAL = 264.172;
const show = (x, k) => (x === null ? "" : String(Number((x * k).toPrecision(4))));
const storm = (y) => (y === Infinity ? "none" : `${f.int(y)}-year`);
export const fmt = { depth: (x) => f.depth(x).main, volume: (x) => f.volume(x).main };

// ------------------------------------------------------------------ the filter form
export function formHtml(F) {
  const us = f.units.us, du = us ? "ft" : "m", vu = us ? "gal" : "m³", dk = us ? FT : 1, vk = us ? GAL : 1;
  const num = (id, ff, v, label, ph) => `<input id="${id}" data-ff="${ff}" type="number" min="0" step="any" inputmode="decimal"
    placeholder="${ph}" value="${v}" aria-label="${label}">`;
  const sel = (ff, v, label, list) => `<select data-ff="${ff}" aria-label="${label}">${list.map(([val, text]) =>
    `<option value="${val}"${String(v ?? "") === val ? " selected" : ""}>${text}</option>`).join("")}</select>`;
  const yv = (y) => (y === null ? "" : y === Infinity ? "inf" : String(y));
  const seg = (ff, v, items, label) => `<div class="seg wide" role="group" aria-label="${label}">${items.map(([val, text]) =>
    `<button data-ff="${ff}" data-v="${val}" aria-pressed="${v === val}">${text}</button>`).join("")}</div>`;
  const grades = GRADES.split("").map((g) => `<button data-ff="grade" data-v="${g}" aria-pressed="${!!F.grades && F.grades.includes(g)}"
    title="${g === "N" ? "No evidence for it (about 1% of depressions)" : `Grade ${g}`}">${g === "N" ? "None" : g}</button>`).join("");
  return `<div class="ff"><span class="fl">Depth when full <small>${du}</small></span>
      <div class="pair">${num("f-dmin", "dmin", show(F.depth[0], dk), `Minimum depth when full, ${du}`, "min")}<span>to</span>${num("f-dmax", "dmax", show(F.depth[1], dk), `Maximum depth when full, ${du}`, "max")}</div></div>
    <div class="ff"><span class="fl">Volume when full <small>${vu}</small></span>
      <div class="pair">${num("f-vmin", "vmin", show(F.volume[0], vk), `Minimum volume when full, ${vu}`, "min")}<span>to</span>${num("f-vmax", "vmax", show(F.volume[1], vk), `Maximum volume when full, ${vu}`, "max")}</div></div>
    <div class="ff"><span class="fl">Fills in <small>24-hour storm, NOAA Atlas 14</small></span>
      <div class="pair">${sel("ylo", yv(F.fills[0]), "Fills in a storm from", [["", "any"], ...STORMS.map((y) => [String(y), storm(y)]), ["inf", "none"]])}<span>to</span>${sel("yhi", yv(F.fills[1]), "Fills in a storm up to", [["", "any"], ...STORMS.map((y) => [String(y), storm(y)])])}</div></div>
    <div class="ff"><span class="fl">Drainage</span>${seg("drainage", F.drainage, [["any", "Any"], ["landlocked", "Landlocked"], ["drained", "Likely drained"]], "Drainage")}</div>
    <div class="ff"><span class="fl">Road features <small>Census TIGER 2024</small></span>${seg("road", F.road, [["any", "Any"], ["none", "None"], ["only", "Only"]], "Road features")}</div>
    <div class="ff"><span class="fl">Grade <small>none pressed: every grade</small></span><div class="seg wide grades" role="group" aria-label="Grade">${grades}</div></div>
    <div class="row"><button class="btn" data-ff="reset"${count(F) ? "" : " disabled"}>Clear filters</button></div>
    <p class="note">At city and street scale the filters apply to the map, the storm's counts and the Table tab; the country
      summaries count every depression. "None" under Fills in: not even the 1,000-year storm fills it; depressions where
      it is not known are left out by any Fills in filter. Without the extras or evidence file a road or grade filter leaves
      none out.</p>`;
}

// the filters after one change in the form (null when the change cannot be applied, with why)
export function change(F, el) {
  const us = f.units.us, k = el.dataset.ff, next = { ...F, depth: [...F.depth], volume: [...F.volume], fills: [...F.fills] };
  const val = (x, unit) => (x === "" ? null : Number(x) / unit);
  if (k === "dmin" || k === "dmax") next.depth[k === "dmin" ? 0 : 1] = val(el.value, us ? FT : 1);
  else if (k === "vmin" || k === "vmax") next.volume[k === "vmin" ? 0 : 1] = val(el.value, us ? GAL : 1);
  else if (k === "ylo" || k === "yhi") next.fills[k === "ylo" ? 0 : 1] = el.value === "" ? null : el.value === "inf" ? Infinity : Number(el.value);
  else if (k === "drainage" || k === "road") next[k] = el.dataset.v;
  else if (k === "grade") {
    const g = el.dataset.v, has = (F.grades || "").includes(g);
    next.grades = GRADES.split("").filter((x) => (x === g ? !has : (F.grades || "").includes(x))).join("");
    if (next.grades.length === GRADES.length) next.grades = "";
  } else if (k === "reset") return { filters: null, reset: true };
  for (const [a, b] of [next.depth, next.volume, next.fills]) {
    if ((a !== null && !(a >= 0)) || (b !== null && !(b >= 0))) return { why: "Use a number of 0 or more." };
    if (a !== null && b !== null && a > b) return { why: "The lower end is above the upper end." };
  }
  return { filters: next };
}

// ------------------------------------------------------------------ the Table tab
const COLS = [["volume", "Volume"], ["depth", "Depth"], ["area", "Area"], ["fills", "Fills in"], ["grade", "Grade"]];
const fills = (y) => (Number.isNaN(y) ? "–" : y === Infinity ? "none" : `${f.int(y)}-yr`);

export function zoomIn() {
  return `<p class="note">Zoom in to city scale (level 8 or finer) to list single depressions. Zoomed out, the map shows
    summaries of every depression in each hexagon.</p>`;
}

export function tableHtml(out, sort, F, selected) {
  const filt = count(F) ? `Filtered: ${f.esc(describe(F, fmt))}.` : "No filters.";
  const head = COLS.map(([k, label]) => {
    const on = sort.key === k, dir = on ? (sort.asc ? "ascending" : "descending") : "none";
    return `<th scope="col" aria-sort="${dir}"><button data-act="sort" data-sort="${k}" title="Sort by ${label.toLowerCase()}">${label}${on ? `<i aria-hidden="true">${sort.asc ? "↑" : "↓"}</i>` : ""}</button></th>`;
  }).join("");
  const rows = out.shown.map((r) => `<tr data-r="${r.region}" data-i="${r.index}"${selected && selected.region === r.region && selected.index === r.index ? ' class="on"' : ""}>
      <th scope="row"><button data-act="pick-row" class="mono" title="Open this depression">${f.esc(r.id)}</button></th>
      <td>${f.esc(f.volume(r.volume).main)}</td><td>${f.esc(f.depth(r.depth).main)}</td><td>${f.esc(f.area(r.area).main)}</td>
      <td>${fills(r.fillsInYears)}</td><td>${r.grade ? "ABCD"[r.grade - 1] : "–"}</td></tr>`).join("");
  const more = out.total > out.shown.length ? ` Showing the first ${f.int(out.shown.length)}, by the sort; the downloads hold all ${f.int(out.total)}.` : "";
  return `<div class="kicker"><h2 class="label">Depressions in view</h2></div>
    <p class="table-count"><strong>${f.int(out.total)}</strong> with their lowest point in the map. ${filt}${more}</p>
    <div class="row actions"><button class="btn" data-act="export-csv"${out.total ? "" : " disabled"}>Download CSV</button><button class="btn" data-act="export-geojson"${out.total ? "" : " disabled"}>Download GeoJSON</button></div>
    ${out.total ? `<div class="table-wrap"><table class="view-table"><thead><tr><th scope="col">Depression</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>` : ""}
    <p class="note">When full: volume, depth (below the rim) and area. Fills in: the 24-hour storm that fills it (NOAA Atlas 14).
      The downloads hold every depression in view, with all their values, the dataset's field names and its credit
      (CC BY 4.0); GeoJSON as points at the centre of each lowest point's H3 cell.</p>`;
}
