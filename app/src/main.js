// Lowpoints explorer: the page. Data work happens in the worker (src/worker.js).

import * as maplibregl from "maplibre-gl";
import { PMTiles, Protocol } from "pmtiles";
import { AUTO_LEVELS, BASEMAP_URL, DETAIL_LEVELS, DETAIL_ZOOM, HOME, LOCAL, MAX_REGION_SOURCES, OVERVIEW_LEVELS, VERSION, packHosts } from "./config.js";
import { DataClient } from "./data/client.js";
import { RedirectSource } from "./data/redirects.js";
import { RAMP } from "./map/heights.js";
import { EVIDENCE, addBaseLayers, addPackLayers, empty, removePackLayers, setColour as paintColour, setVisible } from "./map/layers.js";
import { basemapStyle, swapBasemap } from "./map/style.js";
import { viewBox } from "./map/viewbox.js";
import { createGuide } from "./ui/guide.js";
import * as f from "./ui/format.js";
import * as panelView from "./ui/panel.js";
import * as attrs from "./ui/attributes.js";
import * as filters from "./filters.js";
import * as tableView from "./ui/table.js";
import { setupSearch } from "./ui/search.js";
import { setupSheet } from "./ui/sheet.js";
import { createStormBar } from "./ui/storm-bar.js";
import { setupDebug } from "./ui/debug.js";
import { createViews } from "./ui/views.js";
import { aboutHtml as evidenceHtml } from "./ui/evidence.js";
import * as python from "./ui/python.js";
import { createTour, TOURS } from "./ui/tour.js";
import { reportsKey, showReports } from "./map/reports.js";

const $ = (id) => document.getElementById(id);
const isDetail = (res) => res >= 8;
const autoRes = (z) => AUTO_LEVELS.find((l) => z < l.below).res;

const state = {
  pinned: null,            // a level the visitor chose (8, 9, 10 or "country": levels 4-6 by zoom), or null for Auto
  res: null,               // level drawn now
  overviewKey: null,       // what the overview source holds
  regions: new Map(),      // region -> level drawn for it
  loading: 0,
  nat: null,
  view: "intro",           // what the panel shows: intro | cell | depression
  selected: null,          // {region, index, data}
  cell: null,              // {props, res}
  show: "all",             // the filters: "all", "undrained", "ab" or a key of filters.js
  colour: "depth",         // depth | wet | flooded | grade: what the hexagons are shaded by
  gauge: null,             // {key, data}: the selected depression in the storm
};

// ------------------------------------------------------------------ can this browser run it?
function unsupported(why) {
  const box = document.createElement("div");
  box.className = "unsupported";
  box.setAttribute("role", "alert");
  box.innerHTML = `<h2>This map cannot run in this browser</h2><p>${why}</p>
    <p>Please try a current version of Chrome, Edge, Firefox or Safari. The data can also be downloaded from
    <a href="https://doi.org/10.5281/zenodo.24382887">Zenodo</a>.</p>`;
  document.body.appendChild(box);
}
(() => {
  const c = document.createElement("canvas");
  const gl = c.getContext("webgl2") || c.getContext("webgl");
  if (!gl) unsupported("It needs WebGL, which is turned off or not available on this device.");
  else if (typeof DecompressionStream === "undefined" || typeof Worker === "undefined")
    unsupported("It needs features that arrived in browsers in 2023 (compressed data streams).");
})();

// ------------------------------------------------------------------ map
const START_VIEW = param("map");
// The cover greets a plain landing; a link to a place, a depression, a storm or a tour goes straight to the map.
const COVER_KEY = "lowpoints.cover";
const COVER = !location.hash.slice(1) && (() => { try { return localStorage.getItem(COVER_KEY) !== "off"; } catch { return true; } })();
// the filters from the link (any key filters.js reads), before the map writes its own position
{ const k = param("show"), F = k && filters.parse(k); if (F) state.show = filters.keyOf(F); }
if (["wet", "flooded", "grade"].includes(param("colour"))) state.colour = param("colour");
paintColour(null, state.colour, []);                                  // layers made later take it
maplibregl.setWorkerUrl(new URL("maplibre-gl-worker.js", location.href).href);
const protocol = new Protocol({ metadata: false });
protocol.add(new PMTiles(new RedirectSource(BASEMAP_URL)));
maplibregl.addProtocol("pmtiles", protocol.tile);

const client = new DataClient(new URL("worker.js", location.href).href,
  { hosts: packHosts(), local: new URL(LOCAL.data, location.href).href });
// start the first data while the map is still setting up
const warm = { overview4: client.call("overviewCells", 4, null), national: client.call("national") };
warm.overview4.catch(() => {}); warm.national.catch(() => {});

// the quiet street map by default (phase 8.3), so the depressions stand out; the detailed one on request
let basemapKind = "quiet";
try { basemapKind = localStorage.getItem("lowpoints.basemap") === "detailed" ? "detailed" : "quiet"; } catch { /* default */ }

const map = new maplibregl.Map({
  container: "map", style: basemapStyle(basemapKind), center: HOME.center, zoom: HOME.zoom,
  minZoom: 1.6, maxZoom: 17.5, maxBounds: [[-150, 10], [-45, 60]], hash: "map",
  attributionControl: false, dragRotate: false, pitchWithRotate: true, touchPitch: false, maxPitch: 60,
  renderWorldCopies: false, fadeDuration: 150, cancelPendingTileRequestsWhileZooming: true,
  locale: { "ScrollZoomBlocker.CtrlMessage": "Use Ctrl + scroll to zoom the map" },
});
map.touchZoomRotate.disableRotation();
map.keyboard.disableRotation();
const views = createViews({ map, client, state, toast, reduced, param, setParam,
  onChange: () => { renderLegend(); renderLayersState(); if (state.view === "intro") renderPanel(); } });
const stormBar = createStormBar({ map, client, state, views, toast, reduced, param, setParam, isDetail,
  onDetail: () => map.easeTo({ zoom: Math.max(map.getZoom(), DETAIL_ZOOM + 1.5), duration: reduced() ? 0 : 900 }) });

let basemapWarned = false;
map.on("error", (e) => {
  const msg = String(e?.error?.message || "");
  if (!basemapWarned && (e.sourceId === "protomaps" || /pmtiles|protomaps/i.test(msg))) {
    basemapWarned = true;
    toast("The street map could not load. The depressions still work.");
  }
});

// Start as soon as the style is set up ("style.load"), without waiting for the street map's data:
// when its host fails or never answers, "load" may never fire (and isStyleLoaded stays false),
// and the depressions must still draw. "load" and the watch are fallbacks.
let started = false;
const startWatch = setInterval(() => { if (started) clearInterval(startWatch); else if (map.isStyleLoaded()) start(); }, 400);
map.once("style.load", start);
map.on("load", start);
async function start() {
  if (started) return;
  started = true;
  clearInterval(startWatch);
  addBaseLayers(map);
  views.ready();
  setupDebug({ map, state, views, stormBar });     // ?debug=1: frame rate and timings on this device
  if (!START_VIEW) map.fitBounds([[-124.8, 24.4], [-66.9, 49.4]], { padding: fitPadding(true), duration: 0 });
  renderPanel();
  warm.national.then((nat) => { state.nat = nat; $("cover-count").textContent = `, ${f.int(nat.depressions)} of them`; if (state.view === "intro") renderPanel(); })
    .catch(() => toast("The national figures could not load."));
  await refresh();
  const sel = param("d");
  if (sel) openFromLink(sel);
  stormBar.fromLink();
  if (stormBar.active && !sel) showTab("storm");
  const t = param("tour");
  if (TOURS[t]) { setParam("tour", null); tour.start(t, { film: param("film") === "1" }); }
  mapReady();
}
// tours and the guide wait for the map's first draw
let mapReady = () => {};
const whenReady = new Promise((r) => { mapReady = r; });

let moveTimer = 0;
map.on("moveend", () => { clearTimeout(moveTimer); moveTimer = setTimeout(() => { refresh(); renderTable(); }, 120); });
// a pinned level gives way to Auto when the zoom crosses to the other scale, except during the zoom
// its own button started (tagged with the level, so a zoom started by an earlier press does not count)
map.on("zoom", (e) => {
  if (state.pinned != null && e.levelPin !== state.pinned && isDetail(state.pinned) !== isDetail(autoRes(map.getZoom()))) state.pinned = null;
  const want = targetRes();
  if (want !== state.res && (isDetail(want) !== isDetail(state.res) || Math.abs(want - state.res) >= 1)) {
    clearTimeout(moveTimer); moveTimer = setTimeout(refresh, 60);
  }
  renderLevels();
});

function targetRes() {
  const auto = autoRes(map.getZoom());
  if (typeof state.pinned === "number" && isDetail(state.pinned) === isDetail(auto)) return state.pinned;
  return auto;
}

const box = () => viewBox(map);

// ------------------------------------------------------------------ drawing what the view needs
// A refresh asked for while one runs makes the running one stop waiting for packs of a level that
// is no longer wanted (they still arrive and are kept, but nothing waits for them), so zooming
// through the levels never queues up behind slow loads.
let refreshing = null, again = false, superseded = null, supersede = () => {};
async function refresh() {
  if (refreshing) { again = true; supersede(); return refreshing; }
  refreshing = (async () => {
    do {
      again = false;
      superseded = new Promise((r) => { supersede = r; });
      const res = targetRes();
      const prev = state.res;
      state.res = res;
      try {
        if (isDetail(res)) await drawDetail(res, prev);
        else await drawOverview(res);
      } catch (e) {
        toast("The map could not update this view.", refresh);
      }
      if ((isDetail(res) !== isDetail(prev) || (res === 10) !== (prev === 10)) && state.view === "intro") renderPanel();
      renderLegend();
      renderLevels();
      statusSoon();
      views.afterRefresh();
      stormBar.afterRefresh();
    } while (again);
  })();
  try { await refreshing; } finally { refreshing = null; }
}

async function drawOverview(res) {
  for (const r of state.regions.keys()) setVisible(map, packLayers(r), false);
  setVisible(map, ["overview-fill", "overview-line", "overview-halo", "overview-hover"], true);
  const b = box();
  const key = res === 6 ? `6:${b.map((x) => Math.round(x * 2) / 2).join(",")}` : String(res);
  if (key === state.overviewKey) return;
  busy(+1);
  try {
    let fc;
    if (res === 4 && warm.overview4) { fc = await warm.overview4; warm.overview4 = null; }
    else fc = await client.call("overviewCells", res, res === 6 ? b : null);
    if (state.res !== res) return;
    map.getSource("overview").setData(fc);
    state.overviewKey = key;
    if (!performance.getEntriesByName("lowpoints:first-hexagons").length) map.once("idle", () => performance.mark("lowpoints:first-hexagons"));
  } catch (e) {
    toast("The overview could not load.", refresh);
  } finally { busy(-1); }
}

async function drawDetail(res) {
  const regions = await client.call("regionsIn", box());
  const want = new Set(regions);
  wanted = want;
  // keep the overview under the hexagons until the first pack has arrived
  let shown = 0;
  for (const [r, lvl] of state.regions) {
    const on = want.has(r);
    setVisible(map, on ? [`pk-${r}-fill`, `pk-${r}-line`, `pk-${r}-halo`, `pk-${r}-hover`] : packLayers(r), on);
    if (on && lvl === res) shown++;
  }
  if (shown) setVisible(map, OVERVIEW_LAYERS, false);
  const todo = regions.filter((r) => state.regions.get(r) !== res);
  if (!todo.length) return;
  busy(+todo.length);
  const show = state.show;
  const loads = Promise.all(todo.map(async (r) => {
    try {
      const out = await client.call("pack", r, res, show);
      if (state.res !== res || state.show !== show) return;
      if (out.empty) { state.regions.set(r, res); return; }
      addPackLayers(map, r);
      map.getSource(`pk-${r}`).setData(out.fc);
      views.drewPack(r, out.fc);
      setVisible(map, [`pk-${r}-fill`, `pk-${r}-line`, `pk-${r}-halo`, `pk-${r}-hover`], true);
      state.regions.set(r, res);
      if (want !== wanted) prune();                // arrived after a newer refresh took over
      setVisible(map, OVERVIEW_LAYERS, false);
      if (!performance.getEntriesByName("lowpoints:first-pack").length) map.once("idle", () => performance.mark("lowpoints:first-pack"));
    } catch (e) {
      toast("Some depressions could not load (both data hosts failed).", refresh);
    } finally { busy(-1); }
  }));
  await Promise.race([loads, superseded]);
  prune();
}

const OVERVIEW_LAYERS = ["overview-fill", "overview-line", "overview-halo", "overview-hover", "overview-col"];
const packLayers = (r) => [`pk-${r}-fill`, `pk-${r}-line`, `pk-${r}-halo`, `pk-${r}-hover`, `pk-${r}-col`, `pk-${r}-colw`];

// Filters (Show buttons and More filters): redraw every pack in the new mode
function setShow(mode) {
  if (mode === state.show) return;
  state.show = mode;
  setParam("show", mode === "all" ? null : mode);
  for (const r of [...state.regions.keys()]) removePackLayers(map, r);
  state.regions.clear();
  views.resetData();
  renderPanel();
  renderLayersState();
  renderFilters();
  refresh();
  renderTable();
  toast(mode === "all" ? "Showing all depressions" : mode === "ab" ? "Showing depressions graded A or B only"
    : mode === "undrained" ? "Hiding likely drained depressions" : `Filters: ${filters.describe(currentFilters(), tableView.fmt)}`);
}
const currentFilters = () => filters.parse(state.show) || filters.empty();

// More filters (Layers tab): the form follows the filters in force and the units
function renderFilters() {
  const F = currentFilters(), n = filters.count(F);
  $("filter-form").innerHTML = tableView.formHtml(F);
  $("filters-count").textContent = n ? `${n} on` : "";
}
$("filter-form").addEventListener("change", (e) => { if (e.target.matches("input, select")) filterChange(e.target); });
$("filter-form").addEventListener("click", (e) => { const b = e.target.closest("button[data-ff]"); if (b) filterChange(b); });
$("filter-form").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("input")) e.target.blur(); });
function filterChange(el) {
  const out = tableView.change(currentFilters(), el);
  if (out.why) { toast(out.why); renderFilters(); return; }
  const key = out.reset ? "all" : filters.keyOf(out.filters);
  if (key === state.show) { renderFilters(); return; }
  const focus = el.dataset.ff + (el.dataset.v || "");
  setShow(key);
  const again = [...$("filter-form").querySelectorAll("[data-ff]")].find((x) => x.dataset.ff + (x.dataset.v || "") === focus);
  if (again && el === document.activeElement) again.focus();
}

// ------------------------------------------------------------------ the Table tab: depressions in view
let tableToken = 0;
const tableSort = { key: "volume", asc: false };
async function renderTable() {
  if (tab !== "table") return;
  const res = state.res ?? autoRes(map.getZoom()), body = $("table-body");
  if (!isDetail(res)) { state.table = null; body.innerHTML = tableView.zoomIn(); return; }
  const token = ++tableToken, b = box();
  try {
    const regions = await client.call("regionsIn", b, 0);
    const out = await client.call("inView", regions, b, state.show, tableSort.key, tableSort.asc, 500);
    if (token !== tableToken) return;
    state.table = { box: b, regions, total: out.total, ms: out.ms };
    const keep = $("panes").scrollTop;
    body.innerHTML = tableView.tableHtml(out, tableSort, currentFilters(), state.selected);
    $("panes").scrollTop = keep;
  } catch { if (token === tableToken) body.innerHTML = panelView.failed("The table could not be made. Check your connection and try again."); }
}
async function download(format) {
  const t = state.table;
  if (!t || !t.total) return;
  toast(`Writing ${f.int(t.total)} depressions…`);
  try {
    const out = await client.call("exportView", t.regions, t.box, state.show, format, tableSort.key, tableSort.asc);
    const blob = new Blob([out.text], { type: format === "csv" ? "text/csv" : "application/geo+json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `lowpoints-in-view.${format === "csv" ? "csv" : "geojson"}`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast(`${f.int(out.count)} depressions written to ${a.download}.`);
  } catch { toast("The file could not be written."); }
}

// Shade the hexagons by depth (default) or by the evidence: seen wet, seen flooded, grade
function setColour(colour) {
  if (colour === state.colour) return;
  state.colour = colour;
  setParam("colour", colour === "depth" ? null : colour);
  paintColour(map, colour, ["overview", ...[...state.regions.keys()].map((r) => `pk-${r}`)]);
  renderPanel();
  renderLayersState();
  toast({ depth: "Shaded by depth", wet: "Shaded by water seen by Landsat, 1984-2021",
    flooded: "Shaded by radar flood maps, 2015-2025", grade: "Shaded by confidence grade" }[colour]);
}

// Drop packs the latest view does not need, oldest first, down to MAX_REGION_SOURCES. Also run when a
// pack of an abandoned refresh arrives late, so it cannot stay on the map past the limit.
let wanted = new Set();
function prune() {
  if (state.regions.size <= MAX_REGION_SOURCES) return;
  const far = [...state.regions.keys()].filter((r) => !wanted.has(r));
  for (const r of far.slice(0, state.regions.size - MAX_REGION_SOURCES)) {
    removePackLayers(map, r);
    state.regions.delete(r);
  }
}

function busy(d) {
  state.loading = Math.max(0, state.loading + d);
  const el = $("progress");
  el.style.setProperty("--o", state.loading ? 1 : 0);
  el.style.setProperty("--p", state.loading ? Math.max(0.15, 1 / (1 + state.loading)) : 1);
}

// ------------------------------------------------------------------ hover and click
const tip = document.createElement("div");
tip.className = "hover-tip";
tip.hidden = true;
document.body.appendChild(tip);
let hovered = null;

const LINE_LAYERS = ["spill-points", "spill-hit", "upstream-hit", "selection-fill"];
function interactive() {
  const kind = views.effective === "columns" ? "col" : "fill";      // point at what is drawn
  const ids = [...LINE_LAYERS, `overview-${kind}`];
  for (const r of state.regions.keys()) if (map.getLayer(`pk-${r}-${kind}`)) ids.push(`pk-${r}-${kind}`);
  return ids;
}

// What each mark on the map means, said when the pointer is on it
function tipFor(feat) {
  const base = tipBase(feat), w = stormWaterAt(feat);
  return w ? `${base} ${w}` : base;
}

// the storm's water in a hexagon at the exact step the timeline last passed
function stormWaterAt(feat) {
  const st = views.storm;
  if (!stormBar.active || !st || feat.source === "overview" || !feat.source.startsWith("pk-") || feat.id == null) return "";
  const values = st.values.get(`${feat.source.slice(3)}:${state.res}:${state.show}`), k = stormBar.step;
  if (!values) return "";
  if (k < 0) return "No rain yet.";
  const v = values[feat.id * 16 + k];
  if (Number.isNaN(v)) return "Water in this storm: not known here.";
  if (state.res === 10) return v > 0 ? `Water now: ${f.depth(v).main} deep.` : "Water now: dry.";
  return v > 0 ? `Under water now: ${f.pct(v, v < 0.01 ? 2 : 1)} of this hexagon.` : "Under water now: none.";
}

function tipBase(feat) {
  const p = feat.properties, id = feat.layer.id;
  const share = (x) => f.pct(x, x < 0.01 ? 2 : 1);
  if (id === "spill-points") return "Next depression on the overflow path. Click to open it.";
  if (id === "spill-hit") return "Overflow path: when the selected depression is full, its water flows this way into the next depression, and on.";
  if (id === "upstream-hit") return "This depression overflows into the selected one. Click to open it.";
  if (id === "selection-fill") return "The selected depression. It covers every outlined hexagon.";
  if (feat.source === "overview") return `${share(p.s)} of this hexagon is in depressions · ${f.int(p.c)} depressions`;
  if (p.s != null) return `${share(p.s)} of this hexagon is in depressions · ${p.n} ${p.n === 1 ? "depression" : "depressions"}. Click for the largest.`;
  if (p.g != null) return `Lowest ground here ${f.elevation(p.g).main} above sea level, ${f.depth(p.d).main} below its depression's rim (${f.elevation(p.rim).main}, where water spills out; NAVD 88)${p.rc === 2 ? " · road cut or underpass" : p.rc === 1 ? " · on a major road" : ""}${p.n > 1 ? ` · ${p.n} depressions meet here` : ""}. Click for details.`;
  return `Lowest ground here: ${f.depth(p.d).main} below its depression's rim (the level where water spills out). Water this deep when full${p.n > 1 ? ` · ${p.n} depressions meet here` : ""}. Click for details.`;
}

function setHover(feat) {
  if (hovered && (!feat || hovered.source !== feat.source || hovered.id !== feat.id)) {
    map.setFeatureState({ source: hovered.source, id: hovered.id }, { hover: false });
    hovered = null;
  }
  if (feat && feat.id != null) {
    map.setFeatureState({ source: feat.source, id: feat.id }, { hover: true });
    hovered = { source: feat.source, id: feat.id };
  }
}

map.on("mousemove", (e) => {
  pointerAt = e.lngLat; statusSoon();
  const feat = map.queryRenderedFeatures(e.point, { layers: interactive() })[0];
  setHover(feat);
  map.getCanvas().style.cursor = feat ? "pointer" : "";
  if (!feat || matchMedia("(hover: none)").matches) { tip.hidden = true; return; }
  tip.textContent = tipFor(feat);
  tip.style.left = `${e.originalEvent.clientX}px`;
  tip.style.top = `${e.originalEvent.clientY}px`;
  tip.hidden = false;
});
map.getCanvas().addEventListener("mouseleave", () => { setHover(null); tip.hidden = true; pointerAt = null; statusSoon(); });

map.on("click", (e) => {
  const feat = map.queryRenderedFeatures(e.point, { layers: interactive() })[0];
  if (!feat) { clearSelection(); return; }
  const lid = feat.layer.id;
  if ((lid === "spill-points" || lid === "upstream-hit") && state.selected && feat.properties.i != null) {
    selectDepression(feat.properties.r || state.selected.region, Number(feat.properties.i));
    return;
  }
  if (lid === "spill-hit" || lid === "selection-fill") return;     // explained by the tooltip and the panel
  if (feat.source === "overview") {
    selectCell(feat);
  } else {
    selectDepression(feat.source.slice(3), Number(feat.properties.dep));
  }
  if (sheet.phone) map.easeTo({ center: e.lngLat, offset: [0, -window.innerHeight * 0.22], duration: reduced() ? 0 : 500 });
});

function selectCell(feat) {
  clearSelection(false);
  state.view = "cell";
  state.cell = { props: feat.properties, res: state.res, geometry: feat.geometry };
  map.getSource("cellsel").setData({ type: "Feature", geometry: feat.geometry, properties: {} });
  renderPanel();
  markDetails();
  showTab("details");
  sheet.set("half");
}

let selectToken = 0;
async function selectDepression(region, index, { fly = false, stay = false } = {}) {
  const token = ++selectToken;
  map.getSource("cellsel").setData(empty());
  state.view = "depression";
  state.selected = { region, index, data: null };
  views.select(region, index);
  $("panel-body").innerHTML = panelView.loading("Depression");
  if (!stay) { showTab("details"); sheet.set("half"); }
  markDetails();
  document.querySelectorAll("#table-body tr.on").forEach((tr) => tr.classList.remove("on"));
  document.querySelector(`#table-body tr[data-r="${region}"][data-i="${index}"]`)?.classList.add("on");
  try {
    const d = await client.call("depression", region, index);
    if (token !== selectToken) return;
    state.selected.data = d;
    map.getSource("selection").setData(d.cells);
    const pts = d.chain.geometry.coordinates.slice(1).map((c, k) => ({ type: "Feature", geometry: { type: "Point", coordinates: c },
      properties: { i: d.chainIdx[k + 1], r: d.chainRegions[k + 1] } }));
    map.getSource("spill").setData({ type: "FeatureCollection", features: d.chainSteps ? [d.chain, ...pts] : [] });
    map.getSource("upstream").setData(d.upstreamPoints);
    setParam("d", `${region}.${d.id}`);
    renderPanel();
    if (fly) fitCells(d.cells);
  } catch (e) {
    if (token !== selectToken) return;
    $("panel-body").innerHTML = panelView.failed("This depression could not be loaded. Check your connection and try again.");
  }
}

function fitCells(fc) {
  let w = 180, s = 90, e = -180, n = -90;
  for (const ft of fc.features) for (const [x, y] of ft.geometry.coordinates[0]) {
    w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
  }
  if (w > e) return;
  map.fitBounds([[w, s], [e, n]], { padding: fitPadding(), maxZoom: 16, duration: reduced() ? 0 : 900 });
}

function fitPadding(peek = false) {
  if (sheet.phone) {
    const sheetH = peek ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sheet-peek")) || 200 : window.innerHeight * 0.55;
    return { top: Math.round($("top").getBoundingClientRect().bottom + 12), bottom: Math.round(sheetH + 12), left: 12, right: 56 };
  }
  return { top: 60, bottom: 70, left: 400, right: 80 };
}

function clearSelection(render = true) {
  selectToken++;
  for (const s of ["selection", "spill", "upstream", "cellsel"]) map.getSource(s)?.setData(empty());
  state.selected = null; state.cell = null;
  markDetails();
  views.select(null);
  setParam("d", null);
  if (render) { state.view = "intro"; renderPanel(); sheet.set("peek"); }
}

async function openFromLink(value) {
  const [region, id] = value.split(".");
  if (!/^[0-9a-f]{15}$/.test(region || "") || !/^\d+$/.test(id || "")) return;
  try {
    const i = await client.call("findDepression", region, id);
    if (i >= 0) selectDepression(region, i, { fly: !START_VIEW });
    else toast("That depression is not in the data.");
  } catch { toast("The linked depression could not be loaded."); }
}

// ------------------------------------------------------------------ the sidebar: Layers, Storm, Details
const sheet = setupSheet($("panel"), $("handle"));
const TABS = ["layers", "storm", "details", "table"];
let tab = "layers";
function showTab(t) {
  if (!TABS.includes(t)) return;
  if (t !== tab) $("panes").scrollTop = 0;
  tab = t;
  for (const k of TABS) {
    const b = document.querySelector(`.tabs [data-tab="${k}"]`);
    b.setAttribute("aria-selected", String(k === t));
    b.tabIndex = k === t ? 0 : -1;
    $(`pane-${k}`).hidden = k !== t;
  }
  measure();
  if (t === "table") renderTable();
}
// the Details tab carries a dot while something is selected
function markDetails() { $("tab-details").classList.toggle("has", !!(state.selected || state.cell)); }

document.querySelector(".tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]");
  if (!b) return;
  showTab(b.dataset.tab);
  if (b.dataset.tab === "storm" && !stormBar.active) stormBar.open();
  if (sheet.phone && sheet.state === "peek") sheet.set("half");
});
document.querySelector(".tabs").addEventListener("keydown", (e) => {      // arrow keys move between tabs
  const k = { ArrowLeft: -1, ArrowRight: 1, Home: -9, End: 9 }[e.key];
  if (k == null) return;
  e.preventDefault();
  const i = Math.max(0, Math.min(TABS.length - 1, TABS.indexOf(tab) + k));
  showTab(TABS[i]);
  document.querySelector(`.tabs [data-tab="${TABS[i]}"]`).focus();
});

// Layers tab: the pressed states and the note under Colour by
function renderLayersState() {
  document.querySelectorAll('#pane-layers [data-act^="colour-"]').forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.act === `colour-${state.colour}`)));
  document.querySelectorAll('#pane-layers [data-act^="show-"]').forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.act === `show-${state.show}`)));
  const cn = panelView.colourNote(state.colour, views.effective !== "flat");
  $("colour-note").textContent = cn;
  $("colour-note").hidden = !cn;
}
// swatches beside each colouring: the colours the map draws with
const SWATCH = { depth: RAMP, wet: EVIDENCE.wet.classes.map((c) => c[0]), flooded: EVIDENCE.flooded.classes.map((c) => c[0]),
  grade: EVIDENCE.grade.classes.map((c) => c[0]) };
document.querySelectorAll("[data-sw]").forEach((el) => { el.innerHTML = SWATCH[el.dataset.sw].map((c) => `<i style="background:${c}"></i>`).join(""); });

// The legend card on the map
function renderLegend() {
  const res = state.res ?? autoRes(map.getZoom());
  const html = panelView.mapLegend({ res, colour: state.colour, earth: views.effective !== "flat", storm: stormBar.active && isDetail(res) });
  const el = $("legend");
  if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; }
}

// The status bar: where the pointer is (or the centre), the H3 cell there, the zoom and a scale
let pointerAt = null, statusFrame = 0, cellToken = 0;
function statusSoon() { if (!statusFrame) statusFrame = requestAnimationFrame(renderStatus); }
async function renderStatus() {
  statusFrame = 0;
  if (sheet.phone) return;
  const ll = pointerAt || map.getCenter(), z = map.getZoom(), res = state.res ?? autoRes(z);
  $("st-pos").textContent = `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
  $("st-zoom").textContent = `zoom ${z.toFixed(1)}`;
  const sc = scaleBar(map.getCenter().lat, z, f.units.us);
  const s = $("st-scale");
  s.firstElementChild.style.width = `${sc.px}px`;
  s.lastElementChild.textContent = sc.text;
  const token = ++cellToken;
  try {
    const cell = await client.call("cellAt", ll.lat, ll.lng, res);
    if (token === cellToken) $("st-cell").textContent = `H3 ${cell} · level ${res}`;
  } catch { /* the readout waits for the next move */ }
}
// the longest round distance that fits in 100 px at this latitude and zoom (512 px tiles)
function scaleBar(lat, zoom, us) {
  const mpp = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  const nice = (max) => { const p = 10 ** Math.floor(Math.log10(max)); return [5, 3, 2, 1].map((k) => k * p).find((v) => v <= max); };
  if (us) {
    const ft = 100 * mpp * 3.28084;
    if (ft < 5280) { const v = nice(ft); return { px: Math.round(v / 3.28084 / mpp), text: `${f.int(v)} ft` }; }
    const v = nice(ft / 5280); return { px: Math.round((v * 5280) / 3.28084 / mpp), text: `${f.int(v)} mi` };
  }
  const v = nice(100 * mpp);
  return { px: Math.round(v / mpp), text: v >= 1000 ? `${f.int(v / 1000)} km` : `${f.int(v)} m` };
}
map.on("move", statusSoon);

// ---- the storm in the panel
const stormCtx = () => ({ summary: stormBar.summary, storm: stormBar.storm, step: stormBar.step, show: state.show, res: state.res, readout: stormBar.readoutText() });
const gaugeKey = () => (state.selected && stormBar.storm ? `${state.selected.region}.${state.selected.index}|${JSON.stringify(stormBar.storm)}` : null);
const gaugeData = () => (state.gauge && state.gauge.key === gaugeKey() ? state.gauge.data : null);
let gaugeToken = 0;
async function loadGauge() {
  const key = gaugeKey();
  if (!key || state.gauge?.key === key) return;
  const token = ++gaugeToken, { region, index } = state.selected;
  state.gauge = { key, data: null };
  try {
    const data = await client.call("stormDepression", region, index, stormBar.storm);
    if (token !== gaugeToken || gaugeKey() !== key) return;
    state.gauge = { key, data };
    if (state.view === "depression") renderPanel();
  } catch { if (token === gaugeToken) state.gauge = null; }
}
stormBar.on((what) => {
  if (what === "storm") { state.gauge = null; renderPanel(); return; }
  if (what === "figures") {                       // the same storm, the view moved: keep the place and open sections
    const body = $("storm-body"), panes = $("panes"), top = panes.scrollTop;
    const open = [...body.querySelectorAll("details")].map((x) => x.open);
    renderStorm();
    renderLegend();
    body.querySelectorAll("details").forEach((x, k) => { if (open[k] != null) x.open = open[k]; });
    panes.scrollTop = top;
    return;
  }
  // a step: write the figures in place (no re-render: no flicker, scroll kept)
  panelView.stormNumbers($("storm-body"), stormCtx());
  if (state.view === "depression" && gaugeData()) {
    const n = $("panel-body").querySelector("[data-gauge-body]");
    if (n) n.innerHTML = panelView.gaugeBody(gaugeData(), stormCtx());
  }
});

// the Storm tab's result for the view
function renderStorm() {
  const res = state.res ?? autoRes(map.getZoom());
  $("storm-body").innerHTML = stormBar.active && isDetail(res) ? panelView.stormResult(stormCtx()) : "";
}

function renderPanel() {
  const body = $("panel-body");
  if (state.view === "depression" && state.selected?.data) {
    const g = stormBar.active ? panelView.gauge(gaugeData(), stormCtx()) : "";
    body.innerHTML = panelView.depression(state.selected.data, g);
    if (stormBar.active && !gaugeData()) loadGauge();
  }
  else if (state.view === "cell" && state.cell) body.innerHTML = panelView.overviewCell(state.cell.props, state.cell.res);
  else {
    const res = state.res ?? autoRes(map.getZoom());
    body.innerHTML = panelView.intro(state.nat, isDetail(res) ? "detail" : "overview", res, views.note());
  }
  renderStorm();
  renderLegend();
  measure();
}

async function copyText(text, done = "Copied.") {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { toast(text.length > 200 ? "This browser did not allow copying." : text); }
}

// which folding sections are open stays the same from one depression to the next
$("panel-body").addEventListener("toggle", (e) => {
  const k = e.target.dataset?.fold;
  if (k) panelView.foldToggled(k, e.target.open);
}, true);

$("panel").addEventListener("click", async (e) => {
  const el = e.target.closest("[data-act],[data-copy]");
  if (!el) return;
  if (el.hasAttribute("data-copy")) { copyText(el.dataset.copy); return; }
  const act = el.dataset.act;
  const d = state.selected?.data;
  if (act === "close") clearSelection();
  else if (act === "about") openAbout();
  else if (act === "disclaimer") openAbout("disclaimer");
  else if (act === "show-all" || act === "show-undrained" || act === "show-ab") setShow(act.slice(5));
  else if (act.startsWith("colour-")) setColour(act.slice(7));
  else if (act === "storm-open") { showTab("storm"); if (!stormBar.active) stormBar.open(); }
  else if (act === "open-dep") selectDepression(el.dataset.r, Number(el.dataset.i), { fly: true });
  else if (act === "zoom-dep" && state.selected?.data) fitCells(state.selected.data.cells);
  else if (act === "zoom-cell" && state.cell) {
    const ring = state.cell.geometry.coordinates[0];
    const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
    map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]],
      { padding: fitPadding(), duration: reduced() ? 0 : 900 });
  } else if (act === "share") copyText(location.href, "Link copied.");
  else if (act === "copy-geojson" && d) copyText(attrs.geojson(d), `GeoJSON copied: ${f.int(d.cellCount)} hexagon${d.cellCount === 1 ? "" : "s"} and every attribute.`);
  else if (act === "copy-csv" && d) copyText(attrs.csv(d), "CSV copied: a header line and one row.");
  else if (act === "copy-json" && d) copyText(attrs.json(d), "JSON copied.");
  else if (act === "retry" && state.selected) selectDepression(state.selected.region, state.selected.index);
  else if (act === "python-dep" && d) openPython("depression", d);
  else if (act === "python-storm" && stormBar.summary?.box) openPython("storm", stormBar.summary.box);
  else if (act === "sort") {
    const k = el.dataset.sort;
    if (tableSort.key === k) tableSort.asc = !tableSort.asc; else { tableSort.key = k; tableSort.asc = k === "grade" || k === "fills"; }
    await renderTable();
    document.querySelector(`#table-body [data-sort="${k}"]`)?.focus();
  } else if (act === "pick-row") {
    const tr = el.closest("tr");
    selectDepression(tr.dataset.r, Number(tr.dataset.i), { fly: true, stay: true });
  } else if (act === "export-csv" || act === "export-geojson") download(act.slice(7));
});

// "Do this in Python": the library code that recomputes what the panel shows
function openPython(kind, arg) {
  const code = kind === "depression" ? python.depressionSnippet(arg) : python.stormSnippet(arg, stormBar.storm);
  $("python-title").textContent = kind === "depression" ? "Recompute this depression" : "Recompute this storm";
  $("python-say").innerHTML = python.sayHtml(kind, state.show);
  $("python-code").textContent = code;
  $("python").showModal();
}
$("python-copy").onclick = async () => {
  try { await navigator.clipboard.writeText($("python-code").textContent); toast("Code copied."); }
  catch { toast("Select the code and copy it."); }
};
$("python-close").onclick = () => $("python").close();

// ------------------------------------------------------------------ flood reports and tours
let reportsVisible = false;
$("reports").onclick = async () => {
  reportsVisible = !reportsVisible;
  $("reports").setAttribute("aria-pressed", String(reportsVisible));
  try {
    const sets = await showReports(map, reportsVisible);
    $("reports-key").hidden = !reportsVisible;
    if (sets) $("reports-key").querySelector("p").textContent = reportsKey(sets);
  } catch { reportsVisible = false; $("reports").setAttribute("aria-pressed", "false"); toast("The flood reports could not load."); }
};
$("reports-key").querySelector("button").onclick = () => $("reports").click();

const tour = createTour({ map, state, stormBar, views, openLink: openFromLink, clearSelection, setShow, openAbout, reduced, $, sheet, showTab,
  onEnd: () => renderPanel() });
$("python").addEventListener("click", (e) => { if (e.target === $("python")) $("python").close(); });

// ------------------------------------------------------------------ controls
// The level in words. "Country" draws levels 4 to 6 by zoom; Region, City and Street pin 8, 9, 10.
const LEVELS = [["auto", "Auto", "", "Choose the level from the zoom"],
  ["country", "Country", "4-6", "H3 levels 4, 5 and 6 by zoom: summaries of every depression in each hexagon"],
  [8, "Region", "8", "H3 level 8: single depressions, large hexagons"],
  [9, "City", "9", "H3 level 9: single depressions"],
  [10, "Street", "10", "H3 level 10: single depressions and how deep each fills"]];
function renderLevels() {
  const res = state.res ?? autoRes(map.getZoom());
  const pressed = (v) => (v === "auto" ? state.pinned == null : state.pinned === v);
  const now = (v) => (v === "country" ? !isDetail(res) : v === res);
  const html = LEVELS.map(([v, word, sub, title]) => `<button data-level="${v}" aria-pressed="${pressed(v)}" title="${title}">${word}${sub ? `<small>${sub}</small>` : ""}</button>`).join("");
  const el = $("levels");
  if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  el.querySelectorAll("button[data-level]").forEach((b) => {
    const v = b.dataset.level === "country" || b.dataset.level === "auto" ? b.dataset.level : Number(b.dataset.level);
    b.classList.toggle("now", v !== "auto" && now(v));
  });
  const hint = `Drawn now: H3 level ${res}, ${isDetail(res) ? "single depressions" : "summaries"}${state.pinned == null ? " (Auto)" : ""}.`;
  if ($("levels-hint").textContent !== hint) $("levels-hint").textContent = hint;
}

$("levels").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-level]");
  if (!b) return;
  const v = b.dataset.level === "auto" ? null : b.dataset.level === "country" ? "country" : Number(b.dataset.level);
  state.pinned = v;
  const detailNow = isDetail(autoRes(map.getZoom()));
  // a level on the other scale zooms there; the pin holds while that zoom runs
  const zoomTo = (zoom) => map.easeTo({ zoom, duration: reduced() ? 0 : 700 }, { levelPin: v });
  if (v === "country" && detailNow) zoomTo(DETAIL_ZOOM - 1);
  else if (typeof v === "number" && !detailNow) zoomTo(Math.max(DETAIL_ZOOM + 0.6, AUTO_LEVELS.find((l) => l.res === v).below - 1));
  else refresh();
  renderLevels();
});

function setBasemapButton() {
  $("basemap").setAttribute("aria-pressed", String(basemapKind === "detailed"));
}
setBasemapButton();
$("basemap").onclick = () => {
  basemapKind = basemapKind === "detailed" ? "quiet" : "detailed";
  try { localStorage.setItem("lowpoints.basemap", basemapKind); } catch { /* ignore */ }
  swapBasemap(map, basemapKind);
  setBasemapButton();
  toast(basemapKind === "detailed" ? "Detailed street map" : "Quiet street map");
};

$("views").addEventListener("click", (e) => { const b = e.target.closest("[data-view]"); if (b) views.set(b.dataset.view); });
$("compass").onclick = () => map.easeTo({ bearing: 0, pitch: 0, duration: reduced() ? 0 : 700 });

$("zoom-in").onclick = () => map.zoomIn();
$("zoom-out").onclick = () => map.zoomOut();
$("home").onclick = () => { clearSelection(); map.flyTo({ ...HOME, duration: reduced() ? 0 : 1200 }); };
$("units").textContent = f.units.us ? "ft" : "m";
$("units").onclick = () => {
  const us = f.units.toggle();
  $("units").textContent = us ? "ft" : "m";
  renderPanel();
  statusSoon();
  stormBar.renderBar();
  renderFilters();
  renderTable();
};

let you = null;
$("locate").onclick = () => {
  if (!navigator.geolocation) { toast("This browser cannot share its location."); return; }
  $("locate").setAttribute("aria-pressed", "true");
  navigator.geolocation.getCurrentPosition((pos) => {
    const ll = [pos.coords.longitude, pos.coords.latitude];
    if (!you) { const el = document.createElement("div"); el.className = "you"; you = new maplibregl.Marker({ element: el }); }
    you.setLngLat(ll).addTo(map);
    map.flyTo({ center: ll, zoom: 13.6, duration: reduced() ? 0 : 1600 });
    $("locate").setAttribute("aria-pressed", "false");
  }, () => { toast("Location not available (permission denied or no signal)."); $("locate").setAttribute("aria-pressed", "false"); },
  { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
};

function openAbout(section) {
  $("about").showModal();
  if (section) requestAnimationFrame(() => $(section)?.scrollIntoView({ block: "start" }));
}
$("disclaimer-open").onclick = () => openAbout("disclaimer");
$("about").addEventListener("click", (e) => {
  const a = e.target.closest("[data-scroll]");
  if (a) { e.preventDefault(); $(a.dataset.scroll)?.scrollIntoView({ block: "start", behavior: reduced() ? "auto" : "smooth" }); }
});
$("about-open").onclick = openAbout;
$("about-close").onclick = () => $("about").close();
$("about").addEventListener("click", (e) => { if (e.target === $("about")) $("about").close(); });
$("about-evidence").innerHTML = evidenceHtml();
$("about-version").textContent = `Explorer ${VERSION} · dataset 0.4 · packs doi:10.5281/zenodo.24383110`;

setupSearch({ input: $("search"), list: $("results"), onPick: (p) => {
  clearSelection();
  map.flyTo({ center: [p.lon, p.lat], zoom: p.pop > 500000 ? 11.2 : p.pop > 50000 ? 12 : 12.8, duration: reduced() ? 0 : 1800 });
} });

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("about").open && state.view !== "intro") clearSelection();
  else if (e.key === "Escape" && !$("about").open && stormBar.playing) stormBar.stop();
  if (e.key === "/" && document.activeElement !== $("search")) { e.preventDefault(); $("search").focus(); }
});

// ------------------------------------------------------------------ small helpers
function reduced() { return matchMedia("(prefers-reduced-motion: reduce)").matches; }

let toastTimer = 0;
function toast(msg, retry, label = "Retry") {
  const el = $("toast");
  el.innerHTML = `${f.esc(msg)}${retry ? `<button type="button">${f.esc(label)}</button>` : ""}`;
  if (retry) el.querySelector("button").onclick = () => { el.classList.remove("show"); retry(); };
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), retry ? 8000 : 3500);
}

function hashParams() { return new URLSearchParams(location.hash.slice(1)); }
function param(k) { return hashParams().get(k); }
function setParam(k, v) {
  const p = hashParams();
  if (v == null) p.delete(k); else p.set(k, v);
  const s = p.toString().replace(/%2F/g, "/");
  history.replaceState(history.state, "", `${location.pathname}${location.search}${s ? `#${s}` : ""}`);
}

function measure() {
  const top = $("top").getBoundingClientRect().height;
  document.documentElement.style.setProperty("--top-h", `${Math.round(top)}px`);
  if (sheet.phone) {
    const notice = document.querySelector(".side-notice").getBoundingClientRect();   // under the tabs on a phone
    const peek = notice.bottom - $("panel").getBoundingClientRect().top + 44;
    document.documentElement.style.setProperty("--sheet-peek", `${Math.max(110, Math.round(peek))}px`);
  }
}
window.addEventListener("resize", measure);
showTab("layers");
renderFilters();
renderLevels();
renderLayersState();
renderLegend();
measure();
statusSoon();

// ------------------------------------------------------------------ the guide
const EXAMPLE = { region: "84446cbffffffff", lat: 29.7604, lon: -95.3698 };    // central Houston

function selectionRect() {
  const d = state.selected?.data;
  if (!d || !d.cells.features.length) return null;
  const c = map.getContainer().getBoundingClientRect();
  const pts = [...d.cells.features.flatMap((ft) => ft.geometry.coordinates[0]), ...d.chain.geometry.coordinates]
    .map((p) => map.project(p));
  const x0 = Math.max(0, Math.min(...pts.map((p) => p.x))), x1 = Math.min(c.width, Math.max(...pts.map((p) => p.x)));
  const y0 = Math.max(0, Math.min(...pts.map((p) => p.y))), y1 = Math.min(c.height, Math.max(...pts.map((p) => p.y)));
  return new DOMRect(c.left + x0 - 12, c.top + y0 - 12, x1 - x0 + 24, y1 - y0 + 24);
}

async function showExample() {
  if (!(state.selected?.data && state.selected.region === EXAMPLE.region)) {
    const i = await client.call("example", EXAMPLE.region, EXAMPLE.lat, EXAMPLE.lon);
    if (i < 0) return;
    await selectDepression(EXAMPLE.region, i);
  }
  const d = state.selected?.data;
  if (!d) return;
  const pts = [...d.cells.features.flatMap((ft) => ft.geometry.coordinates[0]), ...d.chain.geometry.coordinates];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]],
    { padding: fitPadding(), maxZoom: 15.5, duration: 0 });
  await new Promise((r) => map.once("idle", r));
}

const guide = createGuide([
  { title: "Welcome to Lowpoints",
    text: "Low ground where rain water collects, across the lower 48 US states. For exploring and learning, not for safety or other decisions." },
  { title: "Find a place", target: () => $("search-box"),
    text: "Type a city or town and pick it. The search runs on your device: nothing you type is sent anywhere." },
  { title: "Layers: what the map shows", target: () => $("panel"),
    before: async () => { if (state.view !== "intro") clearSelection(); showTab("layers"); if (sheet.phone) sheet.set("half"); },
    text: "Colour the hexagons by depth, by what satellites saw, or by the grade. Filter the depressions, choose the level and the view. The legend on the map explains the colours." },
  { title: "Choose the hexagon size", target: () => $("levels"), skip: () => sheet.phone,
    before: async () => showTab("layers"),
    text: "Auto follows your zoom. Country sums up large areas (H3 levels 4 to 6); Region, City and Street show single depressions (levels 8, 9, 10)." },
  { title: "See it in 3D", target: () => $("views"), skip: () => sheet.phone,
    before: async () => showTab("layers"),
    text: "Columns raise each hexagon; Wells sink each depression below the map. Heights are exaggerated, and the map says by how much." },
  { title: "Click a hexagon", target: () => $("panel"), before: showExample,
    text: "We opened a depression in Houston. The Details tab gives its key numbers and where its water goes; every attribute and its limits are one click away." },
  { title: "What the lines mean", target: selectionRect, before: showExample,
    text: "Outlined: the selected depression. Blue arrows: where its water flows once full. Grey dotted lines: depressions that overflow into it. Click a dot to follow the water." },
  { title: "Run a storm", target: () => $("panel"),
    before: async () => { if (state.view !== "intro") clearSelection(); if (!isDetail(state.res)) await showExample(); clearSelection(); showTab("storm"); if (sheet.phone) sheet.set("half"); if (!stormBar.active) stormBar.open(); await new Promise((r) => setTimeout(r, 400)); },
    text: "Choose a storm by how rare it is (NOAA Atlas 14) or by how much rain, how long it lasts, and how wet the ground was before." },
  { title: "Watch it fill", target: () => $("storm"), before: async () => { if (sheet.phone) sheet.set("peek"); },
    text: "Press Play: the depressions fill as the rain falls, deeper blue for deeper water, in the pattern of this region's storms. Thin blue lines show overflow." },
  { title: "What the storm did", target: () => $("panel"), before: async () => { showTab("storm"); if (sheet.phone) sheet.set("half"); },
    text: "The Storm tab counts what is full and what overflows in this view. What the model leaves out (drains, pumps, soaking in) is listed under the figures." },
  { title: "The Table tab", target: () => $("tab-table"),
    text: "The depressions in view as a table: sort it, open a row, or download them all as CSV or GeoJSON, with the dataset's credit." },
  { title: "Map tools", target: () => document.querySelector(".tools"),
    text: "Zoom, find your location, see the whole country, set north up. The bar along the bottom gives the position and H3 cell under the pointer." },
  { title: "Come back any time", target: () => $("guide-open"),
    text: "Guide shows this again; About has the sources, method and limits; m switches metres and feet. Copy link shares exactly what you see." },
]);
$("guide-open").onclick = () => guide.start();

// ------------------------------------------------------------------ tours from the top row, and the cover
function startTour(k) { setColour("depth"); whenReady.then(() => tour.start(k)); }

const tourBtn = $("tour-open"), tourMenu = $("tour-menu");
function tourMenuShow(on) {
  tourMenu.hidden = !on;
  tourBtn.setAttribute("aria-expanded", String(on));
  if (on) tourMenu.querySelector("button").focus();
}
tourBtn.onclick = () => tourMenuShow(tourMenu.hidden);
tourMenu.addEventListener("click", (e) => { const b = e.target.closest("[data-k]"); if (b) { tourMenuShow(false); startTour(b.dataset.k); } });
tourMenu.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); tourMenuShow(false); tourBtn.focus(); } });
document.addEventListener("click", (e) => { if (!tourMenu.hidden && !e.target.closest(".tour-pick")) tourMenuShow(false); });

const cover = $("cover");
cover.addEventListener("click", (e) => {
  const b = e.target.closest("[data-cover]");
  if (!b) return;
  const k = b.dataset.cover;
  cover.close();
  if (k === "guide") whenReady.then(() => guide.start());
  else if (TOURS[k]) startTour(k);
  else if (k === "disclaimer") openAbout("disclaimer");
});
$("cover-skip").addEventListener("change", (e) => {
  try { if (e.target.checked) localStorage.setItem(COVER_KEY, "off"); else localStorage.removeItem(COVER_KEY); } catch { /* this device keeps nothing */ }
});
if (COVER) cover.showModal();

if (["localhost", "127.0.0.1"].includes(location.hostname)) window.__lowpoints = { map, state, client, refresh, selectDepression, guide, views, stormBar, tour,
  attrs, filters, setShow, renderTable };
