// Phase 8.5 check: the level buttons and the legend breaks, in headless Chrome on the built explorer.
//   node app/tools/legend_test.mjs DATA_URL_TEMPLATE OUT_DIR
// DATA_URL_TEMPLATE: the hosted data (https://.../{file}); the evidence file is needed for the
// evidence colourings.
// 1. Legend text = breaks (no browser): every ramp legend has one label per class; each label is
//    its break (shares in %, depths in m) exactly, or in feet rounded as shown (within 5%); the
//    ft and m legends have the same classes. Depth, share, the three evidence shares, storm water.
// 2. Auto: over a sweep of zooms the level drawn follows the zoom table below, every hexagon on
//    screen is an H3 cell of that level, Auto is the pressed button, the button of the level drawn
//    is marked, and the hint and the status bar name the level.
// 3. Pinned: Region, City, Street at city zoom draw 8, 9, 10 without moving the map; Country from
//    city zoom zooms out to summaries; Region from country zoom zooms in; a pinned level holds while
//    zooming within the same scale and gives way to Auto when the zoom crosses to the other scale.
// 4. Legend = map: for every colouring (depth, seen wet, seen flooded, grade) at a summary level
//    and at levels 9 and 10, every hexagon on screen is drawn in the legend's colour for its value,
//    read from the legend card itself (its labels and swatches) against the map's live paint
//    expression; class legends list every colour the map can draw. In feet, the depth legend's
//    labels are the metre breaks converted. Every hexagon colour drawn appears in the legend.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";

const here = dirname(fileURLToPath(import.meta.url));
const [dataUrl, outArg] = process.argv.slice(2);
const outDir = resolve(outArg);
mkdirSync(outDir, { recursive: true });
const CHROME = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { errors: [], checks: {} };
const FT = 3.28084;
// the zoom table (docs/explorer.md: Auto follows the zoom): [first zoom of the next level, level]
const ZOOM_TABLE = [[5.3, 4], [7.0, 5], [10.5, 6], [12.0, 8], [13.4, 9], [Infinity, 10]];
const autoLevel = (z) => ZOOM_TABLE.find(([below]) => z < below)[1];
const num = (label) => Number(String(label).replace(/[%+]/g, ""));
const decimals = (label) => (String(label).replace(/[%+]/g, "").split(".")[1] || "").length;

// ------------------------------------------------------------------ 1. legend text = breaks
const mod = (p) => import(pathToFileURL(join(here, "..", "src", p)).href);
const { SHARE, DEPTH, EVIDENCE } = await mod("map/layers.js");
const { RAMP } = await mod("map/heights.js");
const { WATER } = await mod("map/water.js");
function labelCheck(name, breaks, labels, scale, ft = false) {
  const bad = [];
  if (labels.length !== breaks.length + 1) bad.push(`${labels.length} labels for ${breaks.length} breaks`);
  if (num(labels[0]) !== 0) bad.push(`first label ${labels[0]}`);
  if (!String(labels.at(-1)).endsWith("+")) bad.push(`last label ${labels.at(-1)} has no +`);
  breaks.forEach((b, i) => {
    const l = labels[i + 1], v = b * scale;
    if (l === undefined) return;
    if (ft) {
      const d = decimals(l), shown = Math.round(v * 10 ** d) / 10 ** d;
      if (Math.abs(num(l) - shown) > 1e-9 || Math.abs(num(l) - v) / v > 0.05) bad.push(`${l} for ${v.toFixed(3)}`);
    } else if (Math.abs(num(l) - v) > 1e-9 * Math.max(1, v)) bad.push(`${l} for ${v}`);
  });
  return { name, ok: bad.length === 0, bad };
}
const legendText = [
  labelCheck("depth m", DEPTH.breaks, DEPTH.labelsM, 1),
  labelCheck("depth ft", DEPTH.breaks, DEPTH.labelsFt, FT, true),
  labelCheck("share %", SHARE.breaks, SHARE.labels, 100),
  ...Object.entries(EVIDENCE).map(([k, e]) => labelCheck(`${k} share %`, e.share.breaks, e.share.labels, 100)),
  labelCheck("water depth m", WATER.depth.breaks, WATER.depth.labelsM, 1),
  labelCheck("water depth ft", WATER.depth.breaks, WATER.depth.labelsFt, FT, true),
  labelCheck("water share %", WATER.share.breaks, WATER.share.labels, 100),
  { name: "ramp has a colour per class", ok: RAMP.length === DEPTH.breaks.length + 1 && RAMP.length === SHARE.breaks.length + 1, bad: [] },
  { name: "water ramp has a colour per class", ok: WATER.colours.length === WATER.depth.breaks.length + 1 && WATER.colours.length === WATER.share.breaks.length + 1, bad: [] },
];
report.checks.legendText = legendText;

// ------------------------------------------------------------------ the browser
const app = spawn(process.execPath, [join(here, "serve.mjs"), join(here, "..", "..", "docs"), "8785"], { stdio: "ignore" });
await sleep(800);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const base = `http://127.0.0.1:8785/explorer/?packs=${encodeURIComponent(dataUrl)}`;

const settle = (page) => page.waitForFunction(() => {
  const L = window.__lowpoints;
  return L && L.map.loaded() && L.state.loading === 0 && !L.map.isMoving() && L.state.res != null;
}, { timeout: 120000, polling: 300 }).then(() => sleep(900));

// what is on screen now: the level, the buttons, the hint, the status bar, the H3 levels of the
// hexagons drawn, and (4) every hexagon's colour from the live paint expression against the legend card
const LOOK = () => {
  const L = window.__lowpoints, m = L.map, res = L.state.res;
  const sources = res >= 8 ? [...L.state.regions.keys()].filter((r) => L.state.regions.get(r) === res).map((r) => `pk-${r}`) : ["overview"];
  const layers = sources.map((s) => `${s}-fill`).filter((id) => m.getLayer(id) && m.getLayoutProperty(id, "visibility") !== "none");
  const feats = layers.length ? m.queryRenderedFeatures({ layers }) : [];
  const levelOf = (h) => Number((BigInt(`0x${h}`) >> 52n) & 15n);
  const levels = [...new Set(feats.map((x) => levelOf(x.properties.h)))];
  // a small evaluator for the expressions the fills use
  const ev = (e, p) => {
    if (!Array.isArray(e)) return e;
    switch (e[0]) {
      case "get": return p[e[1]];
      case "has": return e[1] in p;
      case "all": return e.slice(1).every((a) => ev(a, p));
      case ">=": return ev(e[1], p) >= ev(e[2], p);
      case "case": for (let i = 1; i < e.length - 1; i += 2) if (ev(e[i], p)) return ev(e[i + 1], p); return ev(e.at(-1), p);
      case "step": { const x = ev(e[1], p); let o = ev(e[2], p); for (let i = 3; i < e.length; i += 2) { if (x >= e[i]) o = ev(e[i + 1], p); else break; } return o; }
      case "match": { const x = ev(e[1], p); for (let i = 2; i < e.length - 1; i += 2) { const k = e[i]; if (Array.isArray(k) ? k.includes(x) : k === x) return ev(e[i + 1], p); } return ev(e.at(-1), p); }
      default: throw new Error(`expression ${e[0]}`);
    }
  };
  // the legend card as a visitor reads it
  const card = document.querySelector("#legend .legend");
  const rgb = (c) => { const d = document.createElement("i"); d.style.background = c; document.body.append(d); const v = getComputedStyle(d).backgroundColor; d.remove(); return v; };
  const legend = card ? {
    title: card.querySelector(".label")?.textContent || "",
    ramp: [...card.querySelectorAll(".ramp span")].map((s) => getComputedStyle(s).backgroundColor),
    labels: [...card.querySelectorAll(".ramp-labels span")].map((s) => s.textContent),
    classes: [...card.querySelectorAll("li i")].map((s) => getComputedStyle(s).backgroundColor),
    none: card.querySelector(".key-none i") ? getComputedStyle(card.querySelector(".key-none i")).backgroundColor : null,
  } : null;
  const colour = L.state.colour, us = document.getElementById("units").textContent === "ft";
  const prop = colour === "depth" ? (res === 10 ? "d" : "s") : { wet: "ew", flooded: "ef", grade: "eg" }[colour];
  const toValue = (label) => {                 // a ramp label in the property's units
    const v = Number(label.replace(/[%+]/g, ""));
    return label.includes("%") || /share/i.test(legend.title) ? v / 100 : us ? null : v;
  };
  let drawn = new Set(), wrong = [], checked = 0, noLegend = 0;
  for (const x of feats.slice(0, 4000)) {
    const expr = m.getPaintProperty(x.layer.id, "fill-color");
    const c = rgb(ev(expr, x.properties));
    drawn.add(c);
    if (!legend) continue;
    if (legend.classes.length) {               // a class legend: the colour must be listed
      if (!legend.classes.includes(c)) wrong.push({ h: x.properties.h, c });
      checked++;
      continue;
    }
    const val = x.properties[prop];
    if (val == null || val < 0) { if (c !== legend.none) noLegend++; continue; }
    const lows = legend.labels.map(toValue);
    if (lows.some((v) => v == null)) { if (!legend.ramp.includes(c)) wrong.push({ h: x.properties.h, val, c }); checked++; continue; }
    let k = 0;
    while (k + 1 < lows.length && val >= lows[k + 1]) k++;
    if (legend.ramp[k] !== c) wrong.push({ h: x.properties.h, val, c, want: legend.ramp[k], label: legend.labels[k] });
    checked++;
  }
  // a class legend lists every colour the expression can give (match outputs and the fallbacks)
  let missing = [];
  if (legend && legend.classes.length && layers.length) {
    const outs = new Set(), walk = (e) => {
      if (!Array.isArray(e)) { if (typeof e === "string" && e.startsWith("#")) outs.add(rgb(e)); return; }
      if (e[0] === "get" || e[0] === "has") return;
      if (e[0] === "match") { for (let i = 3; i < e.length - 1; i += 2) walk(e[i]); walk(e.at(-1)); return; }
      e.slice(1).forEach(walk);
    };
    walk(m.getPaintProperty(layers[0], "fill-color"));
    missing = [...outs].filter((c) => !legend.classes.includes(c));
  }
  const buttons = [...document.querySelectorAll("#levels button[data-level]")].map((b) => ({ v: b.dataset.level, pressed: b.getAttribute("aria-pressed") === "true", now: b.classList.contains("now") }));
  return { zoom: Math.round(m.getZoom() * 100) / 100, res, pinned: L.state.pinned ?? null, colour, us, levels, hexagons: feats.length,
    buttons, hint: document.getElementById("levels-hint").textContent, status: document.getElementById("st-cell").textContent,
    legend: legend && { title: legend.title, labels: legend.labels, swatches: legend.ramp.length || legend.classes.length },
    checked, wrong: wrong.slice(0, 5), wrongCount: wrong.length, noLegend, missing, drawn: drawn.size };
};
const look = (page) => page.evaluate(LOOK);
const pressedOnly = (s, v) => s.buttons.every((b) => b.pressed === (b.v === String(v)));
const nowOn = (s) => s.buttons.filter((b) => b.now).map((b) => b.v).join() === (s.res >= 8 ? String(s.res) : "country");
const namesLevel = (s) => s.hint.includes(`H3 level ${s.res},`) && s.status.endsWith(`level ${s.res}`);
const legendKind = (s) => (s.colour === "depth" ? (s.res === 10 ? /^Water depth when full \((m|ft)\)$/ : /^Share of each hexagon in depressions/) : s.res >= 8 ? /./ : /^Share of depressions/).test(s.legend?.title || "");
const colourOk = (s) => s.hexagons > 0 && s.checked > 0 && s.wrongCount === 0 && s.noLegend === 0 && s.missing.length === 0;

try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => report.errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") report.errors.push(`console: ${m.text()}`); });
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem("lowpoints.cover", "off"); localStorage.removeItem("lowpoints.basemap"); localStorage.removeItem("lowpoints.units"); } catch { /* blank */ } });
  await page.setViewport({ width: 1440, height: 900 });
  // move the pointer off the map so the status bar reads the centre
  const jump = async (zoom) => { await page.evaluate((z) => window.__lowpoints.map.jumpTo({ zoom: z }), zoom); await settle(page); };
  await page.goto(`${base}#map=11/29.7604/-95.3698`, { waitUntil: "domcontentloaded" });
  await settle(page);

  // 2. Auto over a sweep of zooms (Houston)
  const sweep = [];
  for (const z of [4.6, 6.2, 8.4, 10.2, 11.2, 12.6, 14.2, 13.0, 9.0]) {
    await jump(z);
    const s = await look(page);
    s.ok = s.res === autoLevel(s.zoom) && s.levels.length === 1 && s.levels[0] === s.res && pressedOnly(s, "auto") && nowOn(s) && namesLevel(s) && legendKind(s) && colourOk(s);
    sweep.push(s);
  }
  report.checks.auto = { ok: sweep.every((s) => s.ok), stops: sweep };

  // 3. pinned levels
  const pins = [];
  const press = async (v) => {
    await page.click(`#levels button[data-level="${v}"]`);
    await sleep(300);
    await settle(page);
    return look(page);
  };
  await jump(11.2);                                         // Auto draws 8 here
  for (const v of [9, 10, 8]) {
    const s = await press(v);
    s.ok = s.res === v && Math.abs(s.zoom - 11.2) < 0.01 && s.levels.join() === String(v) && pressedOnly(s, v) && nowOn(s) && namesLevel(s) && legendKind(s) && colourOk(s);
    pins.push({ step: `pin ${v} at 11.2`, ...s });
  }
  {
    const s = await press("country");                       // from city zoom: out to the summaries
    s.ok = s.res === autoLevel(s.zoom) && s.res <= 6 && s.pinned === "country" && pressedOnly(s, "country") && nowOn(s) && namesLevel(s) && legendKind(s) && colourOk(s);
    pins.push({ step: "country from 11.2", ...s });
  }
  {
    const s = await press(9);                               // from country zoom: in to city scale
    s.ok = s.res === 9 && s.zoom >= 10.5 && s.levels.join() === "9" && pressedOnly(s, 9) && nowOn(s) && namesLevel(s) && legendKind(s) && colourOk(s);
    pins.push({ step: "pin 9 from country", ...s });
  }
  {
    await jump(14.5);                                       // still city/street scale: the pin holds
    const s = await look(page);
    s.ok = s.res === 9 && s.levels.join() === "9" && pressedOnly(s, 9) && namesLevel(s);
    pins.push({ step: "zoom to 14.5, pin 9 holds", ...s });
  }
  {
    await jump(8.0);                                        // crosses to summaries: back to Auto
    const s = await look(page);
    s.ok = s.res === autoLevel(s.zoom) && s.pinned === null && pressedOnly(s, "auto") && nowOn(s) && namesLevel(s);
    pins.push({ step: "zoom to 8, pin gives way", ...s });
  }
  {
    const s = await press("auto");
    s.ok = s.res === autoLevel(s.zoom) && pressedOnly(s, "auto");
    pins.push({ step: "auto", ...s });
  }
  report.checks.pinned = { ok: pins.every((s) => s.ok), steps: pins };

  // 4. every colouring at a summary level, 9 and 10; then the depth legend in feet
  const colours = [];
  for (const colour of ["depth", "wet", "flooded", "grade"]) {
    await page.click(`[data-act="colour-${colour}"]`);
    for (const [z, pin] of [[8.4, "auto"], [12.6, "auto"], [14.2, "auto"]]) {
      await jump(z);
      if (pin !== "auto") await press(pin);
      const s = await look(page);
      s.ok = s.colour === colour && legendKind(s) && colourOk(s);
      colours.push({ step: `${colour} z${z}`, ...s });
      if (colour !== "depth" || z === 14.2) await page.screenshot({ path: join(outDir, `${colour}_z${String(z).replace(".", "_")}.png`) });
    }
  }
  await page.click('[data-act="colour-depth"]');
  await page.click("#units");
  await sleep(400);
  {
    await jump(14.2);
    const s = await look(page);
    const ftLabels = DEPTH.breaks.map((b) => b * FT);
    const lab = s.legend?.labels || [];
    const conv = lab.length === ftLabels.length + 1 && ftLabels.every((v, i) => {
      const l = lab[i + 1], d = decimals(l);
      return Math.abs(num(l) - Math.round(v * 10 ** d) / 10 ** d) < 1e-9;
    });
    s.ok = s.us && /\(ft\)$/.test(s.legend?.title || "") && conv && s.drawn > 0;
    colours.push({ step: "depth z14.2 in feet", ...s });
    await page.screenshot({ path: join(outDir, "depth_ft_z14_2.png") });
  }
  await page.click("#units");
  report.checks.colours = { ok: colours.every((s) => s.ok), steps: colours };
} catch (e) {
  report.errors.push(`test: ${e.stack || e.message}`);
} finally {
  await browser.close();
  app.kill();
}
report.pass = legendText.every((c) => c.ok) && ["auto", "pinned", "colours"].every((k) => report.checks[k]?.ok) && report.errors.length === 0;
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 1));
const line = (s) => `${s.step || `z${s.zoom}`}: L${s.res} pin=${s.pinned} hex=${s.hexagons} checked=${s.checked} wrong=${s.wrongCount} noLegend=${s.noLegend} missing=${s.missing.length} ${s.ok ? "ok" : "BAD"}`;
console.log(JSON.stringify({ pass: report.pass, errors: report.errors.slice(0, 4), legendText: legendText.filter((c) => !c.ok),
  auto: report.checks.auto?.stops.map(line), pinned: report.checks.pinned?.steps.map(line), colours: report.checks.colours?.steps.map(line) }, null, 1));
process.exit(report.pass ? 0 : 1);
