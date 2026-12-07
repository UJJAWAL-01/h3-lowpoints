// The data worker: everything heavy happens here, so the map never stutters.
// It reads the national overview and the data packs, builds the hexagons to draw, and answers
// questions about single depressions. The page talks to it through src/data/client.js.

import { cellArea, cellToBoundary, cellToChildren, cellToLatLng, cellToParent, gridDisk, latLngToCell, polygonToCells } from "h3-js";
import { Hosts } from "./data/hosts.js";
import { columnHeight, depthClass, mercX, mercY, mercZPerMetre } from "./map/heights.js";
import { full, levelCells as groupCells, parentOf } from "./levels.js";
import { gunzip, parsePack } from "./pack.js";
import { simulate } from "./sim.js";
import { nearestHours, regionAt } from "./temporal.js";
import { YEARS, depthsAt, parseRarity, returnPeriod, stormDepths } from "./rarity.js";
import { STEPS, depressionSteps, levelWater, normaliseStorm, rangeCounts, runStorm, stormKey, stormRain,
  summarise } from "./storm.js";
import { mask as filterMask, parse as parseFilter } from "./filters.js";
import { COLUMNS, exportRecord, toCsv, toGeojson } from "./records.js";

const MAX_PACKS = 48;                    // decoded packs kept in memory (about 2-5 MB each)
const MAX_RUNS = 2;                      // storms kept per pack (the current one and the last)
const MAX_PATH = 200, MAX_PATH_PACKS = 4; // overflow path: steps, and extra packs it may load
let hosts, local, index = null, indexPromise = null;
const overview = {};                     // res -> decoded overview
const packs = new Map();                 // region -> {pack, derived}, in least-recently-used order
const pending = new Map();               // region -> promise (one request per pack at a time)

const handlers = { init, national, overviewCells, regionsIn, pack, depression, findDepression, regionOf, example,
  rarityAt, temporalAt, stormLevel, stormSummary, stormDepression, stormLines, waterMesh, wellMesh, nearestDepression, cellAt,
  inView, exportView, filterIds };

self.onmessage = async (e) => {
  const { id, type, args } = e.data;
  try {
    const result = await handlers[type](...(args || []));
    self.postMessage({ id, result });
  } catch (err) {
    self.postMessage({ id, error: String((err && err.message) || err) });
  }
};

function init(config) {
  hosts = new Hosts(config.hosts);
  local = config.local;
  return true;
}

// ------------------------------------------------------------------ H3 helpers on BigInt cells
const hex = (b) => b.toString(16);

const ring = (h) => cellToBoundary(h, true);       // GeoJSON order, already closed

// ------------------------------------------------------------------ national overview
const overviewPending = {};
function loadOverview(res) {
  if (overview[res]) return Promise.resolve(overview[res]);
  if (!overviewPending[res]) {
    overviewPending[res] = readOverview(res).finally(() => { delete overviewPending[res]; });
  }
  return overviewPending[res];
}

async function readOverview(res) {
  const r = await fetch(`${local}overview_${res}.bin`);
  if (!r.ok) throw new Error(`overview ${res}: HTTP ${r.status}`);
  const raw = await gunzip(new Uint8Array(await r.arrayBuffer()));
  const buf = raw.byteOffset % 8 === 0 ? raw : raw.slice();
  const n = buf.byteLength / (8 + 12 + 12);
  const cells = new BigUint64Array(buf.buffer, buf.byteOffset, n);
  const f = new Float32Array(buf.buffer, buf.byteOffset + 8 * n, 3 * n);
  const u = new Uint32Array(buf.buffer, buf.byteOffset + 20 * n, 3 * n);
  const o = { n, cells, covered: f.subarray(0, n), depressed: f.subarray(n, 2 * n), volume: f.subarray(2 * n),
    count: u.subarray(0, n), fills2: u.subarray(n, 2 * n), landlocked: u.subarray(2 * n), ev: null };
  // evidence counts per cell, same order (app/tools/evidence.py): with evidence, seen wet, observed by
  // radar, flooded, grades A, B, C, D, road dams. Missing file: no evidence views zoomed out.
  try {
    const re = await fetch(`${local}overview_evidence_${res}.bin`);
    if (re.ok) {
      const ev = new Uint32Array((await gunzip(new Uint8Array(await re.arrayBuffer()))).slice().buffer);
      if (ev.length === 9 * n) o.ev = ev;
    }
  } catch { o.ev = null; }
  if (res > 4) {                                    // cells of each res-4 region, for drawing a view
    o.byRegion = new Map();
    for (let i = 0; i < n; i++) {
      const p = parentOf(cells[i], 4);
      let list = o.byRegion.get(p);
      if (!list) o.byRegion.set(p, (list = []));
      list.push(i);
    }
  }
  overview[res] = o;
  return o;
}

async function national() {
  const o = await loadOverview(4);
  let cnt = 0, f2 = 0, ll = 0, dep = 0, cov = 0, vol = 0;
  for (let i = 0; i < o.n; i++) {
    cnt += o.count[i]; f2 += o.fills2[i]; ll += o.landlocked[i];
    dep += o.depressed[i]; cov += o.covered[i]; vol += o.volume[i];
  }
  // depressed area as an area, not a share: the dataset's cells cover only ground with depressions
  return { depressions: cnt, fills2Share: f2 / cnt, landlockedShare: ll / cnt, depressedM2: dep, volumeM3: vol };
}

// Res-4 regions whose hexagon touches a box [w, s, e, n] (with a margin)
function regionsIn(box, margin = 0.15) {
  const [w0, s0, e0, n0] = box;
  const dx = (e0 - w0) * margin, dy = (n0 - s0) * margin;
  const w = w0 - dx, s = s0 - dy, e = e0 + dx, n = n0 + dy;
  const seeds = new Set(polygonToCells([[[w, s], [e, s], [e, n], [w, n], [w, s]]], 4, true));
  for (const [x, y] of [[w, s], [e, s], [e, n], [w, n], [(w + e) / 2, (s + n) / 2]]) seeds.add(latLngToCell(y, x, 4));
  const out = new Set();
  for (const c of seeds) {
    for (const k of gridDisk(c, 1)) {
      if (out.has(k)) continue;
      const b = cellToBoundary(k, true);
      let bw = 180, bs = 90, be = -180, bn = -90;
      for (const [x, y] of b) { bw = Math.min(bw, x); be = Math.max(be, x); bs = Math.min(bs, y); bn = Math.max(bn, y); }
      if (bw <= e && be >= w && bs <= n && bn >= s) out.add(k);
    }
  }
  return [...out];
}

async function overviewCells(res, box) {
  const o = await loadOverview(res);
  let idx;
  if (box && o.byRegion) {
    idx = [];
    for (const r of regionsIn(box, 0.25)) {
      const list = o.byRegion.get(BigInt("0x" + r));
      if (list) idx.push(...list);
    }
  } else {
    idx = Array.from({ length: o.n }, (_, i) => i);
  }
  const features = new Array(idx.length);
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k], h = hex(o.cells[i]), c = o.count[i];
    features[k] = {
      type: "Feature", id: i,
      geometry: { type: "Polygon", coordinates: [ring(h)] },
      // s: share of the whole hexagon in depressions (hexagons at coasts and borders are partly
      // outside the data, so theirs is low)
      properties: { h, s: o.depressed[i] / cellArea(h, "m2"), c,
        f: c ? o.fills2[i] / c : 0, l: c ? o.landlocked[i] / c : 0, v: o.volume[i], a: o.depressed[i] },
    };
    features[k].properties.hc = Math.round(columnHeight(res, features[k].properties));
    if (o.ev) {                                      // shares of the depressions with evidence
      const E = (j) => o.ev[j * o.n + i], has = E(0), pr = features[k].properties;
      pr.eh = has; pr.ewc = E(1); pr.eoc = E(2); pr.efc = E(3); pr.eA = E(4); pr.eB = E(5); pr.eC = E(6); pr.eD = E(7); pr.er = E(8);
      pr.ew = has ? E(1) / has : -1; pr.ef = has ? E(3) / has : -1; pr.eg = has ? (E(4) + E(5)) / has : -1;
    }
  }
  return { type: "FeatureCollection", features };
}

// ------------------------------------------------------------------ packs
async function packIndex() {
  if (index) return index;
  if (!indexPromise) {
    indexPromise = hosts.json("index.json").then((j) => (index = j));
    indexPromise.catch(() => { indexPromise = null; });       // retry on the next request
  }
  return indexPromise;
}

async function getPack(region) {
  if (packs.has(region)) {
    const v = packs.get(region);
    packs.delete(region);
    packs.set(region, v);
    return v;
  }
  if (pending.has(region)) return pending.get(region);
  const p = (async () => {
    const idx = await packIndex();
    const entry = idx.packs[region];
    if (!entry) return null;
    const bytes = await hosts.range(idx.file, entry[0], entry[1]);
    const pk = parsePack(await gunzip(bytes));
    if (pk.header.region !== region) throw new Error(`pack mismatch: asked ${region}, got ${pk.header.region}`);
    const v = { region, pack: pk, levels: {}, areas: {}, upstream: null, ids: null, lowLL: null, runs: new Map() };
    packs.set(region, v);
    while (packs.size > MAX_PACKS) packs.delete(packs.keys().next().value);
    return v;
  })();
  pending.set(region, p);
  try { return await p; } finally { pending.delete(region); }
}

// Cells to draw at one level: deepest point, depressed area, the depression with most area there
// mode: "all", or a filter key (filters.js): the depressions it leaves out are left out here
function levelCells(v, level, mode = "all") {
  const key = `${level}:${mode}`;
  return v.levels[key] || (v.levels[key] = groupCells(v.pack, level, skipMask(v, mode)));
}

function cellAreas(v, level, mode = "all") {
  const key = `${level}:${mode}`;
  if (v.areas[key]) return v.areas[key];
  const L = levelCells(v, level, mode), a = new Float64Array(L.cell.length);
  for (let k = 0; k < a.length; k++) a[k] = cellArea(hex(L.cell[k]), "m2");
  return (v.areas[key] = a);
}

function indexOfId(v, id) {
  if (!v.ids) { v.ids = new Map(); v.pack.id.forEach((x, i) => v.ids.set(x, i)); }
  const i = v.ids.get(BigInt(id));
  return i === undefined ? -1 : i;
}

function lowLatLng(v) {
  if (v.lowLL) return v.lowLL;
  const pk = v.pack, ll = new Float64Array(2 * pk.n);
  for (let i = 0; i < pk.n; i++) { const [la, lo] = cellToLatLng(hex(pk.low[i])); ll[2 * i] = la; ll[2 * i + 1] = lo; }
  return (v.lowLL = ll);
}

async function pack(region, level, mode = "all") {
  const v = await getPack(region);
  if (!v) return { region, empty: true };
  const ex = await extrasOf(v), ev = await evidenceOf(v);
  // the last two levels drawn for this pack are kept: zooming back and forth costs nothing
  v.drawn = v.drawn || new Map();
  const key = `${level}:${mode}:${ex ? 1 : 0}:${ev ? 1 : 0}`;
  if (v.drawn.has(key)) { const hit = v.drawn.get(key); v.drawn.delete(key); v.drawn.set(key, hit); return hit; }
  const out = buildPack(v, ex, ev, level, mode);
  v.drawn.set(key, out);
  while (v.drawn.size > 2) v.drawn.delete(v.drawn.keys().next().value);
  return out;
}

function buildPack(v, ex, ev, level, mode) {
  const L = levelCells(v, level, mode);
  // level 10: lowest ground in each hexagon above sea level = its depression's rim - the depth there
  let ground = null;
  if (ex && level === 10) {
    ground = new Float64Array(L.cell.length).fill(Infinity);
    const pk = v.pack;
    for (let r = 0; r < pk.cell.length; r++) {
      const k = L.rowK[r];
      if (k < 0) continue;
      const g = ex.rim[pk.cell_dep[r]] - pk.cell_max_depth[r];
      if (g < ground[k]) ground[k] = g;
    }
  }
  const features = new Array(L.cell.length);
  for (let k = 0; k < L.cell.length; k++) {
    const h = hex(L.cell[k]);
    const p = level === 10
      ? { h, d: Math.round(L.depth[k] * 100) / 100, a: Math.round(L.area[k]), dep: L.dep[k], n: L.n[k] }
      : { h, s: L.area[k] / cellArea(h, "m2"), d: Math.round(L.depth[k] * 100) / 100, a: Math.round(L.area[k]), dep: L.dep[k], n: L.n[k] };
    if (level !== 10) p.hc = Math.round(columnHeight(level, p) * 10) / 10;   // share columns (m); level 10 = d x chosen factor
    if (ground && Number.isFinite(ground[k])) { p.g = Math.round(ground[k] * 10) / 10; p.rim = Math.round(ex.rim[L.dep[k]] * 10) / 10; p.rc = ex.road[L.dep[k]]; }
    // evidence of the depression with most area in the hexagon: water class, radar (0 not observed,
    // 1 observed dry, 2 flooded), grade (0 none, 1-4 = A-D)
    if (ev) { const d = L.dep[k]; p.ew = ev.wclass[d]; p.ef = ev.fl[d] ? 2 : ev.obs[d] ? 1 : 0; p.eg = ev.grade[d]; }
    features[k] = {
      type: "Feature", id: k,
      geometry: { type: "Polygon", coordinates: [ring(h)] },
      // levels 8 and 9 are shaded by the share of the hexagon in depressions (s), level 10 by depth (d)
      properties: p,
    };
  }
  return { region: v.region, level, depressions: v.pack.n, fc: { type: "FeatureCollection", features } };
}

function upstreamOf(v) {
  if (v.upstream) return v.upstream;
  const t = v.pack.target, up = new Map();
  for (let j = 0; j < t.length; j++) {
    if (t[j] >= 0) {
      let list = up.get(t[j]);
      if (!list) up.set(t[j], (list = []));
      list.push(j);
    }
  }
  v.upstream = up;
  return up;
}

const lngLat = (cell) => { const [la, lo] = cellToLatLng(hex(cell)); return [lo, la]; };

async function depression(region, i) {
  const v = await getPack(region);
  if (!v) throw new Error("no data for this area");
  const pk = v.pack;
  if (!(i >= 0 && i < pk.n)) throw new Error("no such depression");
  const cells = [];
  for (let r = 0; r < pk.cell.length; r++) {
    if (pk.cell_dep[r] === i) {
      const h = hex(pk.cell[r]);
      cells.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring(h)] },
        properties: { d: pk.cell_max_depth[r] } });
    }
  }
  const path = await overflowPath(v, i);
  const chain = path.coords, chainIdx = path.idx, leaves = path.leaves;
  const up = upstreamOf(v).get(i) || [];
  let receivesOutside = false;
  for (let k = 0; k < pk.ext_dep.length; k++) if (pk.ext_dep[k] === i) { receivesOutside = true; break; }
  const [lat, lon] = cellToLatLng(hex(pk.low[i]));
  const t = chainIdx.length > 1 ? chainIdx[1] : -1;
  return {
    region, index: i, id: pk.id[i].toString(), low: hex(pk.low[i]), lat, lon,
    depth: full(pk, i, pk.depths), area: full(pk, i, pk.areas), volume: full(pk, i, pk.vols),
    catchment: pk.catch[i], curveNumber: pk.cn[i], rainToFill: pk.rain_to_fill[i],
    fillsInYears: pk.fills_in_years[i], drained: (pk.flags[i] & 1) === 1, landlocked: (pk.flags[i] & 2) === 2,
    ...(await extrasFields(v, i)),
    ...(await evidenceFields(v, i)),
    target: t, targetRegion: t >= 0 ? path.regions[1] : null, targetLowLngLat: t >= 0 ? chain[1] : null,
    chainSteps: chain.length - 1, chainLeaves: leaves, chainIdx, chainRegions: path.regions, chainIds: path.ids,
    chainOtherAreas: path.packs, chainCut: path.cut, cellCount: cells.length,
    upstream: up.length, receivesOutside,
    cells: { type: "FeatureCollection", features: cells },
    chain: { type: "Feature", geometry: { type: "LineString", coordinates: chain }, properties: {} },
    upstreamPoints: { type: "FeatureCollection", features: up.slice(0, 500).map((j) => ({
      type: "Feature", geometry: { type: "LineString", coordinates: [lngLat(pk.low[j]), chain[0]] }, properties: { i: j } })) },
  };
}

async function findDepression(region, id) {
  const v = await getPack(region);
  if (!v) return -1;
  const want = BigInt(id);
  const ids = v.pack.id;
  for (let i = 0; i < ids.length; i++) if (ids[i] === want) return i;
  return -1;
}

// A good depression to show in the guide: it overflows on through at least two more, others
// overflow into it, and it is big enough to see; the nearest such one to a point
async function example(region, lat, lon) {
  const v = await getPack(region);
  if (!v) return -1;
  const pk = v.pack, up = upstreamOf(v);
  let best = -1, bestD = Infinity;
  for (let i = 0; i < pk.n; i++) {
    const t = pk.target[i];
    if (t < 0 || pk.target[t] < 0 || !up.has(i) || full(pk, i, pk.areas) < 20000) continue;
    const [la, lo] = cellToLatLng(hex(pk.low[i]));
    const d = (la - lat) ** 2 + ((lo - lon) * Math.cos(lat * Math.PI / 180)) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

function regionOf(lat, lon) {
  return latLngToCell(lat, lon, 4);
}

// The H3 cell under the pointer, for the status bar
function cellAt(lat, lon, res) {
  return latLngToCell(lat, lon, res);
}

// ------------------------------------------------------------------ overflow path, across packs
// From depression i, follow where each full depression overflows, into neighbouring packs too
// (format 2: target_id and target_region). Ends where the overflow leaves the map (spill_to 0),
// or is cut after MAX_PATH steps or MAX_PATH_PACKS extra packs.
async function overflowPath(v, i) {
  const coords = [], idx = [], regions = [], ids = [], seen = new Set();
  const others = new Set();
  let cur = v, j = i, leaves = false, cut = false;
  while (true) {
    const pk = cur.pack, key = `${cur.region}.${j}`;
    if (seen.has(key)) { cut = true; break; }         // never happens in valid data; guards a loop
    seen.add(key);
    coords.push(lngLat(pk.low[j])); idx.push(j); regions.push(cur.region); ids.push(pk.id[j].toString());
    if (coords.length > MAX_PATH) { cut = true; break; }
    if (pk.target[j] >= 0) { j = pk.target[j]; continue; }
    if (!pk.target_region) { cut = true; break; }      // format 1: where it goes is not stored
    const tr = pk.target_region[j];
    if (!tr) { leaves = true; break; }                 // spill_to 0: leaves the map
    const region = hex(tr);
    if (!others.has(region) && others.size >= MAX_PATH_PACKS) { cut = true; break; }
    let next;
    try { next = await getPack(region); } catch { next = null; }
    if (!next) { cut = true; break; }
    const k = indexOfId(next, pk.target_id[j]);
    if (k < 0) { cut = true; break; }
    others.add(region);
    cur = next; j = k;
  }
  return { coords, idx, regions, ids, leaves, cut, packs: others.size };
}

// ------------------------------------------------------------------ rarity tables (NOAA Atlas 14)
let rarityIndex = null, rarityIndexPromise = null;
const rarityBlocks = new Map(), rarityPending = new Map();

async function getRarityIndex() {
  if (rarityIndex) return rarityIndex;
  if (!rarityIndexPromise) {
    rarityIndexPromise = hosts.json("rarity_index.json").then((j) => (rarityIndex = j));
    rarityIndexPromise.catch(() => { rarityIndexPromise = null; });
  }
  return rarityIndexPromise;
}

// { block, res } for a res-4 region, or { block: null } where there is no table
async function rarityOf(region) {
  if (rarityBlocks.has(region)) return rarityBlocks.get(region);
  if (rarityPending.has(region)) return rarityPending.get(region);
  const p = (async () => {
    const ri = await getRarityIndex();
    const entry = ri.regions[region];
    let out = { block: null, res: ri.res || 7 };
    if (entry) {
      const [off, len, n] = entry;
      out.block = parseRarity(await gunzip(await hosts.range(ri.file, off, len)), n);
    }
    rarityBlocks.set(region, out);
    while (rarityBlocks.size > MAX_PACKS) rarityBlocks.delete(rarityBlocks.keys().next().value);
    return out;
  })();
  rarityPending.set(region, p);
  try { return await p; } finally { rarityPending.delete(region); }
}

// How rare `mm` in `hours` is at a point, and the depth of each return period's storm there
async function rarityAt(lat, lon, hours, mm) {
  const r = await rarityOf(latLngToCell(lat, lon, 4));
  if (!r.block) return { covered: false, years: YEARS };
  const table = depthsAt(r.block, BigInt("0x" + latLngToCell(lat, lon, r.res)));
  if (!table || Array.from(table).some(Number.isNaN)) return { covered: false, years: YEARS };
  const depths = stormDepths(table, hours);
  return { covered: true, years: YEARS, depths, returnPeriod: mm > 0 ? returnPeriod(mm, hours, table) : null };
}

// ------------------------------------------------------------------ the storm on packs
async function stormRun(region, stormIn) {
  const storm = normaliseStorm(stormIn);
  const v = await getPack(region);
  if (!v) return null;
  const key = stormKey(storm);
  if (v.runs.has(key)) { const r = v.runs.get(key); v.runs.delete(key); v.runs.set(key, r); return r; }
  const rarity = storm.kind === "rarity" ? await rarityOf(region) : null;
  const rain = stormRain(v.pack, storm, rarity);
  const t0 = performance.now();
  const run = runStorm(v.pack, rain, storm.condition);
  run.rain = rain;
  run.ms = performance.now() - t0;
  v.runs.set(key, run);
  while (v.runs.size > MAX_RUNS) v.runs.delete(v.runs.keys().next().value);
  return run;
}

// Water in every hexagon that pack() draws for this region and level, in the same order:
// values[k * steps + s] (m of water at level 10, share under water at 8 and 9; NaN unknown)
async function stormLevel(region, level, storm, mode = "all") {
  const run = await stormRun(region, storm);
  if (!run) return { region, level, empty: true };
  const v = packs.get(region) || await getPack(region);
  if (mode !== "all") await prepare(v, mode);
  const values = levelWater(v.pack, levelCells(v, level, mode), run, level, cellAreas(v, level, mode));
  return { region, level, steps: STEPS, values, ms: run.ms };
}

// The storm over the depressions whose lowest point is inside box [w, s, e, n], in these regions
async function stormSummary(regions, box, stormIn, mode = "all") {
  const storm = normaliseStorm(stormIn);
  const [w, s, e, n] = box;
  const total = { depressions: 0, unknown: 0, fill: 0, fillLikelyDrained: 0, overflow: 0, holdWater: 0, wetAreaM2: 0,
    heldM3: 0, rainMin: NaN, rainMax: NaN, first: [], range: {}, regions: 0, ms: 0,
    byStep: Array.from({ length: STEPS }, () => ({ fill: 0, overflow: 0, holdWater: 0, wetAreaM2: 0, heldM3: 0 })) };
  const firsts = [];
  for (const region of regions) {
    const run = await stormRun(region, storm);
    if (!run) continue;
    const v = await getPack(region), ll = lowLatLng(v);
    await prepare(v, mode);
    const likely = skipMask(v, "undrained");        // drained flag or a road feature
    const hide = skipMask(v, mode);
    const pick = (i) => (!hide || !hide[i]) && ll[2 * i] >= s && ll[2 * i] <= n && ll[2 * i + 1] >= w && ll[2 * i + 1] <= e;
    const sm = summarise(v.pack, run, pick, (i) => likely[i] === 1, run.rain);
    for (const k of ["depressions", "unknown", "fill", "fillLikelyDrained", "overflow", "holdWater", "wetAreaM2", "heldM3"]) total[k] += sm[k];
    sm.steps.forEach((t, k) => { for (const x in t) total.byStep[k][x] += t[x]; });
    if (Number.isFinite(sm.rainMin)) {
      total.rainMin = Number.isFinite(total.rainMin) ? Math.min(total.rainMin, sm.rainMin) : sm.rainMin;
      total.rainMax = Number.isFinite(total.rainMax) ? Math.max(total.rainMax, sm.rainMax) : sm.rainMax;
    }
    for (const f of sm.first) firsts.push({ ...f, region, id: v.pack.id[f.i].toString(), lngLat: [ll[2 * f.i + 1], ll[2 * f.i]] });
    for (const cond of ["dry", "wet"]) {
      if (cond === storm.condition) continue;
      const rc = rangeCounts(v.pack, run.rain, cond, pick);
      const t = total.range[cond] || (total.range[cond] = { fill: 0, overflow: 0 });
      t.fill += rc.fill; t.overflow += rc.overflow;
    }
    total.regions++;
    total.ms += run.ms;
  }
  total.range[storm.condition] = { fill: total.fill, overflow: total.overflow };
  firsts.sort((a, b) => a.step - b.step || b.volume - a.volume || (a.id < b.id ? -1 : 1));
  total.first = firsts.slice(0, 5);
  total.steps = STEPS;
  return total;
}

// One depression through the storm: how full at each step, how deep, when it overflows
async function stormDepression(region, i, storm) {
  const run = await stormRun(region, storm);
  if (!run) throw new Error("no data for this area");
  if (!(i >= 0 && i < run.n)) throw new Error("no such depression");
  const out = depressionSteps(run, i);
  out.rainMm = typeof run.rain === "number" ? run.rain : run.rain[i];
  const v = packs.get(region) || await getPack(region), ex = await extrasOf(v);
  // lowest ground above sea level (NAVD 88), so each step's water surface = ground + depth there
  out.groundM = ex ? ex.rim[i] - full(v.pack, i, v.pack.depths) : NaN;
  out.rimM = ex ? ex.rim[i] : NaN;
  // the exact share of the storm's rain that fills it, and when that rain has fallen here
  out.fillShare = fillShare(v, run, i, storm);
  const [la, lo] = cellToLatLng(hex(v.pack.low[i]));
  out.temporal = await temporalAt(la, lo, normaliseStorm(storm).hours);
  return out;
}

// The share of the storm's rain (0..1) at which depression i is full: between the exact steps on
// either side of its fill step, by bisection on the same simulation (16 halvings: 1/16 of the
// storm / 65,536). null when it does not fill.
const FILLED = 1 - 1e-9;
function fillShare(v, run, i, stormIn) {
  if (run.fillStep[i] < 0) return null;
  const storm = normaliseStorm(stormIn), vol = run.volume[i];
  let lo = run.fillStep[i] / STEPS, hi = (run.fillStep[i] + 1) / STEPS;
  const full = (share) => {
    const rain = typeof run.rain === "number" ? run.rain * share : run.rain.map((x) => x * share);
    return simulate(v.pack, rain, storm.condition).store[i] >= vol * FILLED;
  };
  for (let k = 0; k < 16; k++) { const m = (lo + hi) / 2; if (full(m)) hi = m; else lo = m; }
  return hi;
}

// ------------------------------------------------------------------ when the rain falls (NOAA Atlas 14)
let temporalData = null, temporalPromise = null;
async function temporalAt(lat, lon, hours) {
  if (!temporalData) {
    temporalPromise = temporalPromise || fetch(`${local}temporal.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    temporalData = await temporalPromise;
    if (!temporalData) { temporalPromise = null; return { covered: false, reason: "no data" }; }
  }
  const r5 = latLngToCell(lat, lon, 5), r4 = cellToParent(r5, 4);    // (a point's res-5 cell is not always in its res-4 cell)
  const name = regionAt(temporalData, r4, r5, cellToChildren(r4, 5));
  if (!name) return { covered: false, reason: "no region" };
  const published = nearestHours(hours);
  return { covered: true, name, hours, published, curves: temporalData.curves[name][String(published)] };
}

// Overflow lines for a storm: from each depression in the box [w, s, e, n] that overflows, to the one
// it overflows into, with the step at which it starts (s) and how much leaves it by the end (q, m3).
// Straight between lowest points. A target in a pack this worker has not loaded is left out.
const MAX_LINES = 2000;
async function stormLines(regions, box, stormIn, mode = "all") {
  const storm = normaliseStorm(stormIn);
  const [w, s, e, n] = box, lines = [];
  for (const region of regions) {
    const run = await stormRun(region, storm);
    if (!run) continue;
    const v = await getPack(region), pk = v.pack, ll = lowLatLng(v);
    const hide = mode !== "all" ? (await prepare(v, mode), skipMask(v, mode)) : null;
    for (let i = 0; i < pk.n; i++) {
      if (run.spillStep[i] < 0 || (hide && hide[i])) continue;
      const la = ll[2 * i], lo = ll[2 * i + 1];
      if (la < s || la > n || lo < w || lo > e) continue;
      let to = null;
      if (pk.target[i] >= 0) to = [ll[2 * pk.target[i] + 1], ll[2 * pk.target[i]]];
      else if (pk.target_region && pk.target_region[i]) {
        const other = packs.get(hex(pk.target_region[i]));
        const k = other ? indexOfId(other, pk.target_id[i]) : -1;
        if (k >= 0) { const o = lowLatLng(other); to = [o[2 * k + 1], o[2 * k]]; }
      }
      if (!to) continue;                                   // leaves the data, or its pack is not loaded
      lines.push({ type: "Feature", geometry: { type: "LineString", coordinates: [[lo, la], to] },
        properties: { s: run.spillStep[i], q: Math.max(run.inflow[i] - run.volume[i], 0) } });
    }
  }
  lines.sort((a, b) => b.properties.q - a.properties.q);
  return { type: "FeatureCollection", features: lines.slice(0, MAX_LINES).map((ft, k) => ({ ...ft, id: k })), total: lines.length };
}

// Hexagon centres of a level (for picking those near the view), cached per level and filter
function centresOf(v, level, mode) {
  v.centresBy = v.centresBy || {};
  const key = `${level}:${mode}`;
  if (v.centresBy[key]) return v.centresBy[key];
  const L = levelCells(v, level, mode), c = new Float64Array(2 * L.cell.length);
  L.cell.forEach((x, k) => { const [la, lo] = cellToLatLng(hex(x)); c[2 * k] = la; c[2 * k + 1] = lo; });
  return (v.centresBy[key] = c);
}

// The water layer: triangles of the hexagons of pack(region, level) whose centre lies in box,
// 6 numbers per corner: x, y (Mercator, from the box centre), the hexagon's index k (its row in
// stormLevel's values), then for kind "columns": 1 at the top / 0 at the foot, Mercator units per
// metre, wall light. Columns are inset a little so the water stands inside the see-through column.
const INSET = 0.86;
async function waterMesh(region, level, box, mode = "all", kind = "flat") {
  const v = await getPack(region);
  if (!v) return null;
  if (mode !== "all") await prepare(v, mode);
  const L = levelCells(v, level, mode), C = centresOf(v, level, mode), [w, s, e, n] = box;
  const ox = mercX((w + e) / 2), oy = mercY((s + n) / 2), tri = [];
  for (let k = 0; k < L.cell.length; k++) {
    const la = C[2 * k], lo = C[2 * k + 1];
    if (la < s || la > n || lo < w || lo > e) continue;
    const cx = mercX(lo) - ox, cy = mercY(la) - oy, zpm = mercZPerMetre(la);
    let pts = cellToBoundary(hex(L.cell[k]), true).slice(0, -1).map(([x, y]) => [mercX(x) - ox, mercY(y) - oy]);
    if (kind === "columns") pts = pts.map(([x, y]) => [cx + (x - cx) * INSET, cy + (y - cy) * INSET]);
    const put = (q, top, light) => tri.push(q[0], q[1], k, top, zpm, light);
    for (let j = 1; j + 1 < pts.length; j++) for (const q of [pts[0], pts[j], pts[j + 1]]) put(q, 1, 1);
    if (kind !== "columns") continue;
    for (let j = 0; j < pts.length; j++) {
      const a = pts[j], b = pts[(j + 1) % pts.length];
      // outward normal (screen y points south in Mercator); light from the north-west, as the wells
      const ex = b[0] - a[0], ey = b[1] - a[1], len = Math.hypot(ex, ey) || 1, nx = -ey / len, ny = ex / len;   // ring turns clockwise once y points south
      const light = 0.72 + 0.28 * Math.min(Math.max(0.5 + 0.5 * (nx * -0.6 + ny * -0.8), 0), 1);
      for (const [q, top] of [[a, 0], [b, 0], [b, 1], [a, 0], [b, 1], [a, 1]]) put(q, top, light);
    }
  }
  return { region, level, mode, kind, origin: [ox, oy], box, tri: new Float32Array(tri) };
}

// ------------------------------------------------------------------ wells (3D view, level 10)
// Geometry of the wells for the level-10 hexagons of a region whose centre lies in box [w, s, e, n]:
// all positions relative to the box centre in Mercator units (precise in float32), heights in
// Mercator units per metre BEFORE exaggeration (the layer multiplies). Each hexagon's floor is its
// depth when full (deepest point) below the level at which its depression overflows; walls stand
// where neighbouring hexagons differ in depth (or border ground with no depression).
//   open   [x, y] triangles: the hexagon openings
//   pit    [x, y, z, colour] triangles: floors and walls (colour = depth class 0..6; walls add a
//          lighting fraction 0.05..0.95, floors have none)
//   water  [x, y, floorDepthM, zPerMetre, k] triangles, k = the hexagon's index in pack(region, 10)
async function wellMesh(region, box, mode = "all") {
  const v = await getPack(region);
  if (!v) return null;
  if (mode !== "all") await prepare(v, mode);
  const L = levelCells(v, 10, mode);
  const C = centresOf(v, 10, mode), [w, s, e, n] = box;
  const ox = mercX((w + e) / 2), oy = mercY((s + n) / 2);
  const pick = [];
  for (let k = 0; k < L.cell.length; k++) {
    const la = C[2 * k], lo = C[2 * k + 1];
    if (la >= s && la <= n && lo >= w && lo <= e) pick.push(k);
  }
  const rings = pick.map((k) => cellToBoundary(hex(L.cell[k]), true).slice(0, -1));   // [lng, lat], open ring
  const key = (a) => `${a[0].toFixed(9)},${a[1].toFixed(9)}`;
  const edges = new Map();                     // edge -> [{t, a, b, depth}]
  rings.forEach((ring, t) => {
    for (let j = 0; j < ring.length; j++) {
      const a = ring[j], b = ring[(j + 1) % ring.length];
      const ka = key(a), kb = key(b), id = ka < kb ? ka + "|" + kb : kb + "|" + ka;
      let list = edges.get(id);
      if (!list) edges.set(id, (list = []));
      list.push({ t, a, b });
    }
  });
  const depthOf = (t) => L.depth[pick[t]];
  const P = (lng, lat) => [mercX(lng) - ox, mercY(lat) - oy, mercZPerMetre(lat)];
  const open = [], pit = [], water = [];
  rings.forEach((ring, t) => {
    const d = depthOf(t), k = pick[t], pts = ring.map(([lng, lat]) => P(lng, lat));
    const floorShade = depthClass(d);                         // floor colour: the depth class (sand .. brown)
    for (let j = 1; j + 1 < pts.length; j++) {
      for (const q of [pts[0], pts[j], pts[j + 1]]) {
        open.push(q[0], q[1]);
        pit.push(q[0], q[1], -d * q[2], floorShade);
        water.push(q[0], q[1], d, q[2], k);
      }
    }
  });
  for (const list of edges.values()) {
    let top, bottom, deeper;
    if (list.length === 1) { deeper = list[0]; top = 0; bottom = depthOf(deeper.t); }
    else {
      const [x, y] = list, dx = depthOf(x.t), dy = depthOf(y.t);
      if (dx === dy) continue;
      deeper = dx > dy ? x : y; top = Math.min(dx, dy); bottom = Math.max(dx, dy);
    }
    const a = P(...deeper.a), b = P(...deeper.b);
    // light from the north-west; the wall faces into the deeper hexagon
    const lat = (deeper.a[1] + deeper.b[1]) / 2;
    const ex = (deeper.b[0] - deeper.a[0]) * Math.cos((lat * Math.PI) / 180), ey = deeper.b[1] - deeper.a[1];
    const len = Math.hypot(ex, ey) || 1, nx = ey / len, ny = -ex / len;   // outward for a counter-clockwise ring
    const lit = -(nx * -0.6 + ny * 0.8);                                   // inner face towards the light
    const shade = depthClass(bottom) + 0.05 + 0.9 * Math.min(Math.max(0.5 + 0.5 * lit, 0), 1);   // class + light
    const quad = [[a, top], [b, top], [b, bottom], [a, top], [b, bottom], [a, bottom]];
    for (const [q, depth] of quad) pit.push(q[0], q[1], -depth * q[2], shade);
  }
  return { region, origin: [ox, oy], cells: pick.length, box,
    open: new Float32Array(open), pit: new Float32Array(pit), water: new Float32Array(water) };
}

// The depression nearest to a point that is worth seeing as a well (at least 1 m deep and
// 5,000 m2), in the point's res-4 area or the six around it: where "Wells" takes the visitor
async function nearestDepression(lat, lon) {
  const start = latLngToCell(lat, lon, 4);
  for (const ring of [[start], gridDisk(start, 1).filter((c) => c !== start)]) {
    let best = null, bd = Infinity;
    for (const r of ring) {
      let v;
      try { v = await getPack(r); } catch { continue; }
      if (!v) continue;
      const pk = v.pack, ll = lowLatLng(v), k = Math.cos((lat * Math.PI) / 180);
      for (let i = 0; i < pk.n; i++) {
        if (full(pk, i, pk.depths) < 1 || full(pk, i, pk.areas) < 5000) continue;
        const d = (ll[2 * i] - lat) ** 2 + ((ll[2 * i + 1] - lon) * k) ** 2;
        if (d < bd) { bd = d; best = { region: r, index: i, lngLat: [ll[2 * i + 1], ll[2 * i]] }; }
      }
    }
    if (best) return best;
  }
  return null;
}

// ------------------------------------------------------------------ extras: elevations, road features
// From extras.bin beside the packs (app/tools/extras.py): per depression its rim above sea level
// (NAVD 88), distance from its lowest point to the nearest major road, and its road class (0 none,
// 1 lowest point within 30 m of a major road, 2 = 1 and lying along it). Hosts without the file:
// null, and the app works without elevations or road features.
let extrasIndex, extrasIndexPromise;
async function extrasOf(v) {
  if (v.extras !== undefined) return v.extras;
  if (!v.extrasPromise) {
    v.extrasPromise = (async () => {
      try {
        if (extrasIndex === undefined) {
          extrasIndexPromise = extrasIndexPromise || hosts.json("extras_index.json").catch(() => null);
          extrasIndex = await extrasIndexPromise;
        }
        const e = extrasIndex?.regions?.[v.region];
        if (!e) return (v.extras = null);
        const [off, len, n] = e;
        const raw = await gunzip(await hosts.range(extrasIndex.file, off, len));
        if (n !== v.pack.n) throw new Error("extras do not match the pack");
        const buf = raw.byteOffset % 4 === 0 ? raw : raw.slice();
        v.extras = { rim: new Float32Array(buf.buffer, buf.byteOffset, n), roadM: new Float32Array(buf.buffer, buf.byteOffset + 4 * n, n),
          road: new Uint8Array(buf.buffer, buf.byteOffset + 8 * n, n) };
      } catch { v.extras = null; }
      return v.extras;
    })();
  }
  return v.extrasPromise;
}

async function extrasFields(v, i) {
  const ex = await extrasOf(v);
  if (!ex) return { extras: false };
  const rim = ex.rim[i];
  return { extras: true, rimM: rim, groundM: rim - full(v.pack, i, v.pack.depths), roadM: ex.roadM[i], road: ex.road[i] };
}

// ------------------------------------------------------------------ evidence: observed water, radar, grade
// From evidence.bin beside the packs (app/tools/evidence.py, dataset 0.4): per depression its
// Landsat water class and years (JRC 1984-2021), radar scenes that observed and flooded it
// (Copernicus GFM) with the flood days, and its confidence grade with the road-crossing flags.
// Hosts without the file: null, and the app works without the evidence views.
const EV_FIELDS = ["wclass", "wet", "clear", "first", "last", "month", "obs", "fl", "grade", "flags"];
let evidenceIndex, evidenceIndexPromise;
async function evidenceOf(v) {
  if (v.evidence !== undefined) return v.evidence;
  if (!v.evidencePromise) {
    v.evidencePromise = (async () => {
      try {
        if (evidenceIndex === undefined) {
          evidenceIndexPromise = evidenceIndexPromise || hosts.json("evidence_index.json").catch(() => null);
          evidenceIndex = await evidenceIndexPromise;
        }
        const e = evidenceIndex?.regions?.[v.region];
        if (!e) return (v.evidence = null);
        const [off, len, n] = e;
        const raw = await gunzip(await hosts.range(evidenceIndex.file, off, len));
        if (n !== v.pack.n) throw new Error("evidence does not match the pack");
        const buf = raw.slice();                    // own, aligned copy
        const ev = {};
        EV_FIELDS.forEach((k, j) => { ev[k] = new Uint8Array(buf.buffer, j * n, n); });
        ev.breachCm = new Uint16Array(buf.buffer, 10 * n, n);
        const m = new DataView(buf.buffer).getUint32(12 * n, true);
        ev.dayDep = new Uint32Array(buf.buffer.slice(12 * n + 4, 12 * n + 4 + 4 * m));
        ev.day = new Uint16Array(buf.buffer.slice(12 * n + 4 + 4 * m, 12 * n + 4 + 6 * m));
        v.evidence = ev;
      } catch { v.evidence = null; }
      return v.evidence;
    })();
  }
  return v.evidencePromise;
}

// everything a filter needs before cells are grouped: the extras (road features) always, the
// evidence for a grade filter
async function prepare(v, mode) {
  await extrasOf(v);
  if (mode !== "all" && parseFilter(mode)?.grades) await evidenceOf(v);
}

// depressions a filter leaves out (Uint8Array, 1 = out), or null for none; kept per pack and key
// once the files it reads are known. Without the extras file no road feature is left out, and
// without the evidence file no grade (the panel says so)
function skipMask(v, mode) {
  if (mode === "all") return null;
  v.masks = v.masks || new Map();
  if (v.masks.has(mode)) return v.masks.get(mode);
  const f = parseFilter(mode);
  const m = filterMask(f, v.pack, v.extras || null, v.evidence || null);
  if (v.extras !== undefined && (!f?.grades || v.evidence !== undefined)) v.masks.set(mode, m);
  return m;
}

// ------------------------------------------------------------------ the table: depressions in view
// Depressions whose lowest point (the centre of its H3 level-10 cell) is inside box [w, s, e, n], in
// these regions, that the filter keeps: the count, and the first `limit` by a sort. Sorts: volume,
// depth, area, catchment (largest first unless asc), fills (the rarest storm first unless asc),
// grade (A first unless desc); depressions without a value go last.
const SORTS = {
  volume: (v, i) => full(v.pack, i, v.pack.vols), depth: (v, i) => full(v.pack, i, v.pack.depths),
  area: (v, i) => full(v.pack, i, v.pack.areas), catchment: (v, i) => v.pack.catch[i],
  fills: (v, i) => v.pack.fills_in_years[i], grade: (v, i) => (v.evidence && v.evidence.grade[i] ? v.evidence.grade[i] : NaN),
};
async function inViewRows(regions, box, mode) {
  const [w, s, e, n] = box, rows = [];
  for (const region of regions) {
    const v = await getPack(region);
    if (!v) continue;
    await prepare(v, mode); await evidenceOf(v);
    const hide = skipMask(v, mode), ll = lowLatLng(v);
    for (let i = 0; i < v.pack.n; i++) {
      if (hide && hide[i]) continue;
      const la = ll[2 * i], lo = ll[2 * i + 1];
      if (la >= s && la <= n && lo >= w && lo <= e) rows.push([v, i]);
    }
  }
  return rows;
}
function sortRows(rows, sort, asc) {
  const get = SORTS[sort] || SORTS.volume, key = rows.map(([v, i]) => get(v, i)), sign = asc ? 1 : -1;
  const order = rows.map((_, k) => k).sort((a, b) => {
    const x = key[a], y = key[b], nx = Number.isNaN(x), ny = Number.isNaN(y);
    if (nx || ny) return nx === ny ? 0 : nx ? 1 : -1;
    return x === y ? 0 : x < y ? -sign : sign;
  });
  return order.map((k) => rows[k]);
}
async function inView(regions, box, mode = "all", sort = "volume", asc = false, limit = 500) {
  const t0 = performance.now();
  const rows = sortRows(await inViewRows(regions, box, mode), sort, asc);
  const shown = rows.slice(0, limit).map(([v, i]) => {
    const pk = v.pack, ev = v.evidence;
    return { region: v.region, index: i, id: pk.id[i].toString(), volume: full(pk, i, pk.vols), depth: full(pk, i, pk.depths),
      area: full(pk, i, pk.areas), catchment: pk.catch[i], fillsInYears: pk.fills_in_years[i], grade: ev ? ev.grade[i] : null };
  });
  return { total: rows.length, shown, ms: performance.now() - t0 };
}

// one depression as depression() describes it, without the cells and the overflow path: what a
// download row needs (spill_to from the pack's own link)
async function rowOf(v, i) {
  const pk = v.pack, [lat, lon] = cellToLatLng(hex(pk.low[i]));
  const t = pk.target[i];
  const spill = t >= 0 ? pk.id[t].toString() : pk.target_region && pk.target_region[i] ? pk.target_id[i].toString() : "0";
  return {
    id: pk.id[i].toString(), low: hex(pk.low[i]), lat, lon,
    depth: full(pk, i, pk.depths), area: full(pk, i, pk.areas), volume: full(pk, i, pk.vols),
    catchment: pk.catch[i], curveNumber: pk.cn[i], rainToFill: pk.rain_to_fill[i], fillsInYears: pk.fills_in_years[i],
    drained: (pk.flags[i] & 1) === 1, landlocked: (pk.flags[i] & 2) === 2, spillTo: spill,
    ...(await extrasFields(v, i)), ...(await evidenceFields(v, i)),
  };
}

// every depression in view that the filter keeps, in the table's order, as CSV or GeoJSON
async function exportView(regions, box, mode = "all", format = "csv", sort = "volume", asc = false) {
  const t0 = performance.now();
  const rows = sortRows(await inViewRows(regions, box, mode), sort, asc);
  const recs = [];
  for (const [v, i] of rows) recs.push(exportRecord(await rowOf(v, i)));
  return { count: recs.length, text: format === "geojson" ? toGeojson(recs) : toCsv(recs, COLUMNS), ms: performance.now() - t0 };
}

// the ids a filter keeps in one pack (for app/tools/filter_test.mjs)
async function filterIds(region, mode) {
  const v = await getPack(region);
  if (!v) return null;
  await prepare(v, mode);
  const hide = skipMask(v, mode), ids = [];
  for (let i = 0; i < v.pack.n; i++) if (!hide || !hide[i]) ids.push(v.pack.id[i].toString());
  return { n: v.pack.n, ids, extras: !!v.extras, evidence: !!v.evidence };
}

const DAY0 = Date.UTC(2015, 0, 1);
async function evidenceFields(v, i) {
  const ev = await evidenceOf(v);
  if (!ev) return { evidence: false };
  const days = [];
  for (let k = 0; k < ev.dayDep.length; k++) if (ev.dayDep[k] === i) days.push(new Date(DAY0 + ev.day[k] * 86400000).toISOString().slice(0, 10));
  const yr = (x) => (x ? 1983 + x : null);
  return { evidence: true, wclass: ev.wclass[i], wetYears: ev.wet[i], clearYears: ev.clear[i] === 255 ? null : ev.clear[i],
    firstWet: yr(ev.first[i]), lastWet: yr(ev.last[i]), wettestMonth: ev.month[i], radarObserved: ev.obs[i],
    radarFlooded: ev.fl[i], floodDays: days, grade: ev.grade[i], baseGrade: (ev.flags[i] >> 2) & 3,
    roadDam: (ev.flags[i] & 1) === 1, bridge: (ev.flags[i] & 2) === 2,
    breachedM: ev.breachCm[i] === 65535 ? null : ev.breachCm[i] / 100 };
}
