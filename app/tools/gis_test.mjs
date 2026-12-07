// Phase 8.4 checks: filters, the Table tab and its downloads, in headless Chrome on the built explorer.
//   node app/tools/gis_test.mjs FILTER_REF_JSON PACKS_WORK DATA_URL_TEMPLATE OUT_DIR
// FILTER_REF_JSON: from app/tools/filter_ref.py on PACKS_WORK (the folder the explorer data were built
// in); DATA_URL_TEMPLATE: the hosted data (https://.../{file}), which must hold the same packs, extras
// and evidence for the regions checked (checked first, from the index files).
// 1. Filters = the Python reference: for 3 regions and every key, the ids the explorer keeps.
// 2. Keys: every key reads back to itself; the presets and the form give the keys they should.
// 3. Downloads: for views in Houston and New York City, with and without filters, the CSV and the
//    GeoJSON have one row per depression in view (= the storm's count of depressions in view, an
//    independent count), in the table's order, and every value equals the place card's (All
//    attributes) for that depression; fields it does not have are empty; the credit is on every row.
// 4. Speed: the table for a city view (Houston, NYC, zoom 11) is built in under 200 ms (worker time,
//    with the packs loaded: the first of 3 runs may include their download and is not counted).
// 5. The page: the Table tab sorts, opens a row without leaving the tab, writes a file; axe finds no
//    issue in the Table tab or the filter form.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const here = dirname(fileURLToPath(import.meta.url));
const [refFile, workArg, dataUrl, outArg] = process.argv.slice(2);
const ref = JSON.parse(readFileSync(refFile, "utf8")), work = resolve(workArg), outDir = resolve(outArg);
mkdirSync(join(outDir, "downloads"), { recursive: true });
const CHROME = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { errors: [], checks: {} };
const VIEWS = [["houston", "#map=13.6/29.7604/-95.3698"], ["nyc", "#map=13.6/40.5424/-74.1796"]];
const VIEW_KEYS = ["all", "d1-_land", "gAB_y-10"];
const STORM = { kind: "rarity", years: 10, hours: 24, condition: "average" };

// a CSV line reader that knows quotes
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  return rows;
}
const csvText = (v) => (v === null || v === undefined ? "" : String(v));

// 0. the hosted files hold what the reference read
const index = async (name) => (await fetch(dataUrl.replace("{file}", name))).json();
const local = (name) => JSON.parse(readFileSync(join(work, name), "utf8"));
const same = {};
for (const [name, key] of [["index.json", "packs"], ["extras_index.json", "regions"], ["evidence_index.json", "regions"]]) {
  const [h, l] = [await index(name), local(name)];
  same[name] = Object.keys(ref.regions).every((r) => JSON.stringify(h[key][r]) === JSON.stringify(l[key][r])) && h.file === l.file;
}
report.checks.sameFiles = same;

const app = spawn(process.execPath, [join(here, "serve.mjs"), join(here, "..", "..", "docs"), "8783"], { stdio: "ignore" });
await sleep(800);
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const base = `http://127.0.0.1:8783/explorer/?packs=${encodeURIComponent(dataUrl)}`;

async function newPage(w = 1440, h = 900, csp = false) {
  const page = await browser.newPage();
  if (csp) await page.setBypassCSP(true);
  page.on("pageerror", (e) => report.errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") report.errors.push(`console: ${m.text()}`); });
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem("lowpoints.cover", "off"); localStorage.removeItem("lowpoints.basemap"); } catch { /* blank */ } });
  await page.setViewport({ width: w, height: h });
  return page;
}
const settle = (page) => page.waitForFunction(() => { const L = window.__lowpoints; return L && L.map.loaded() && L.state.loading === 0 && !L.map.isMoving(); },
  { timeout: 120000, polling: 300 }).then(() => sleep(500));
const call = (page, type, ...args) => page.evaluate((t, a) => window.__lowpoints.client.call(t, ...a), type, args);

try {
  const page = await newPage();
  await page.goto(`${base}#map=12/29.76/-95.37`, { waitUntil: "domcontentloaded" });
  await settle(page);

  // 1. filters = the reference
  const f1 = { checked: 0, equal: 0, bad: [] };
  for (const [region, R] of Object.entries(ref.regions)) {
    for (const key of ref.keys) {
      const got = await call(page, "filterIds", region, key);
      const want = [...R.kept[key]].sort(), have = [...got.ids].sort();
      f1.checked++;
      if (got.n === R.n && have.length === want.length && have.every((x, k) => x === want[k])) f1.equal++;
      else f1.bad.push({ region, key, have: have.length, want: want.length });
    }
  }
  report.checks.filters = f1;

  // 2. keys
  const f2 = await page.evaluate((keys) => {
    const F = window.__lowpoints.filters;
    return { roundTrip: keys.every((k) => F.keyOf(F.parse(k)) === k), presets: F.keyOf(F.parse("land_noroad")) === "undrained" && F.keyOf(F.parse("gAB")) === "ab",
      bad: ["d2-1", "x", "y5-2", "dfoo-"].every((k) => F.parse(k) === null) };
  }, ref.keys);
  // the page: link -> form; preset -> form; clear
  await page.goto(`${base}#map=13.6/29.7604/-95.3698&show=d1-_gAB`, { waitUntil: "domcontentloaded" }); await page.reload({ waitUntil: "domcontentloaded" });
  await settle(page);
  await page.click("#filters > summary"); await sleep(300);
  f2.fromLink = await page.evaluate(() => ({ show: window.__lowpoints.state.show, dmin: document.getElementById("f-dmin").value,
    a: document.querySelector('[data-ff="grade"][data-v="A"]').getAttribute("aria-pressed"), count: document.getElementById("filters-count").textContent }));
  await page.click('[data-act="show-undrained"]'); await sleep(800);
  f2.preset = await page.evaluate(() => ({ show: window.__lowpoints.state.show,
    land: document.querySelector('[data-ff="drainage"][data-v="landlocked"]').getAttribute("aria-pressed"),
    noroad: document.querySelector('[data-ff="road"][data-v="none"]').getAttribute("aria-pressed"), link: new URLSearchParams(location.hash.slice(1)).get("show") }));
  await page.select('[data-ff="yhi"]', "10"); await sleep(800);
  f2.formAdds = await page.evaluate(() => window.__lowpoints.state.show);
  await page.click('[data-ff="reset"]'); await sleep(800);
  f2.cleared = await page.evaluate(() => ({ show: window.__lowpoints.state.show, link: new URLSearchParams(location.hash.slice(1)).get("show") }));
  f2.pass = f2.roundTrip && f2.presets && f2.bad && f2.fromLink.show === "d1-_gAB" && f2.fromLink.dmin === "1" && f2.fromLink.a === "true"
    && f2.fromLink.count === "2 on" && f2.preset.show === "undrained" && f2.preset.land === "true" && f2.preset.noroad === "true"
    && f2.preset.link === "undrained" && f2.formAdds === "y-10_land_noroad" && f2.cleared.show === "all" && f2.cleared.link === null;
  report.checks.keys = f2;

  // 3. downloads
  const f3 = { views: [], rowsChecked: 0, valuesChecked: 0, bad: [] };
  for (const [name, hash] of VIEWS) {
    await page.goto(`${base}${hash}`, { waitUntil: "domcontentloaded" }); await page.reload({ waitUntil: "domcontentloaded" });
    await settle(page);
    for (const key of VIEW_KEYS) {
      const r = await page.evaluate(async (key, storm) => {
        const L = window.__lowpoints, b = L.map.getBounds(), box = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
        const regions = await L.client.call("regionsIn", box, 0);
        const table = await L.client.call("inView", regions, box, key, "volume", false, 1e9);
        const csv = await L.client.call("exportView", regions, box, key, "csv", "volume", false);
        const geo = await L.client.call("exportView", regions, box, key, "geojson", "volume", false);
        const sm = await L.client.call("stormSummary", regions, box, storm, key);
        return { box, total: table.total, order: table.shown.map((x) => [x.region, x.index, x.id]), csv: csv.text, geo: geo.text, stormCount: sm.depressions };
      }, key, STORM);
      const rows = parseCsv(r.csv), head = rows[0], body = rows.slice(1), geo = JSON.parse(r.geo);
      const v = { name, key, total: r.total, csvRows: body.length, geoFeatures: geo.features.length, stormCount: r.stormCount,
        order: body.every((row, k) => row[0] === r.order[k][2]) && geo.features.every((ft, k) => String(ft.id) === r.order[k][2]),
        credit: head[head.length - 1] === "source" && body.every((row) => /h3-lowpoints dataset 0\.4, doi:10\.5281\/zenodo\.24382887, CC BY 4\.0/.test(row[row.length - 1]))
          && /CC BY 4\.0/.test(geo.attribution || "") };
      // every value against the place card
      for (let k = 0; k < body.length; k++) {
        const [region, i] = r.order[k];
        const rec = await page.evaluate(async (region, i) => {
          const L = window.__lowpoints, d = await L.client.call("depression", region, i);
          return L.attrs.record(d);
        }, region, i);
        const row = Object.fromEntries(head.map((h, c) => [h, body[k][c]])), props = geo.features[k].properties;
        for (const col of head) {
          if (col === "source") continue;
          f3.valuesChecked++;
          const want = col in rec ? rec[col] : null;
          if (csvText(want) !== row[col] || JSON.stringify(want ?? null) !== JSON.stringify(props[col] ?? null)) {
            if (f3.bad.length < 20) f3.bad.push({ name, key, id: row.id, col, card: want, csv: row[col], geojson: props[col] });
          }
        }
        // the card's fields not in the download: only those the download leaves out on purpose
        for (const col of Object.keys(rec)) if (!head.includes(col) && !["upstream_count", "cells", "flood_days"].includes(col) && f3.bad.length < 20) f3.bad.push({ name, key, id: row.id, col, missing: true });
        f3.rowsChecked++;
      }
      v.pass = v.total === v.csvRows && v.total === v.geoFeatures && v.total === v.stormCount && v.order && v.credit;
      f3.views.push(v);
    }
  }
  f3.pass = f3.views.every((v) => v.pass) && !f3.bad.length && f3.rowsChecked > 0;
  report.checks.downloads = f3;

  // 4. speed
  const f4 = {};
  for (const [name, hash] of [["houston", "#map=11/29.76/-95.37"], ["nyc", "#map=11/40.70/-73.95"]]) {
    await page.goto(`${base}${hash}`, { waitUntil: "domcontentloaded" }); await page.reload({ waitUntil: "domcontentloaded" });
    await settle(page);
    f4[name] = await page.evaluate(async () => {
      const L = window.__lowpoints, b = L.map.getBounds(), box = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
      const regions = await L.client.call("regionsIn", box, 0), ms = [];
      let total = 0;
      for (let k = 0; k < 3; k++) { const o = await L.client.call("inView", regions, box, "all", "volume", false, 500); ms.push(Math.round(o.ms)); total = o.total; }
      return { total, workerMs: ms };
    });
  }
  f4.pass = Object.values(f4).every((x) => Math.max(...x.workerMs.slice(1)) < 200);
  report.checks.speed = f4;
  await page.close();

  // 5. the page: Table tab, a file written, axe
  const p2 = await newPage(1440, 900, true);
  const cdp = await p2.createCDPSession();
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: join(outDir, "downloads") });
  await p2.goto(`${base}#map=13.6/29.7604/-95.3698`, { waitUntil: "domcontentloaded" });
  await settle(p2);
  await p2.click("#tab-table"); await p2.waitForSelector("#table-body .table-count", { timeout: 60000 });
  const f5 = {};
  f5.rows = await p2.$$eval("#table-body tbody tr", (r) => r.length);
  await p2.click('[data-sort="depth"]'); await sleep(800);
  f5.sorted = await p2.evaluate(() => document.querySelector('th[aria-sort="descending"] [data-sort]')?.dataset.sort);
  await p2.click("#table-body tbody tr:nth-child(2) [data-act=pick-row]");
  await p2.waitForFunction(() => window.__lowpoints.state.selected?.data, { timeout: 60000 }); await sleep(500);
  f5.picked = await p2.evaluate(() => ({ tab: document.querySelector('[role=tab][aria-selected=true]').id, on: document.querySelector("#table-body tr.on")?.dataset.i,
    sel: String(window.__lowpoints.state.selected.index) }));
  await p2.click('[data-act="export-csv"]');
  for (let k = 0; k < 40 && !readdirSync(join(outDir, "downloads")).some((x) => x.endsWith(".csv")); k++) await sleep(250);
  const file = readdirSync(join(outDir, "downloads")).find((x) => x.endsWith(".csv"));
  f5.file = file || null;
  f5.fileHead = file ? readFileSync(join(outDir, "downloads", file), "utf8").split("\n")[0].slice(0, 60) : null;
  await p2.screenshot({ path: join(outDir, "table.png") });
  await p2.addScriptTag({ content: readFileSync(join(here, "..", "node_modules", "axe-core", "axe.min.js"), "utf8") });
  const audit = () => p2.evaluate(async () => (await window.axe.run(document, { resultTypes: ["violations"], rules: { region: { enabled: false } } }))
    .violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes[0]?.target?.join(" ") })));
  f5.axeTable = await audit();
  await p2.click("#tab-layers"); await p2.click("#filters > summary"); await sleep(300);
  f5.axeFilters = await audit();
  await p2.screenshot({ path: join(outDir, "filters.png") });
  f5.pass = f5.rows > 0 && f5.sorted === "depth" && f5.picked.tab === "tab-table" && f5.picked.on === f5.picked.sel
    && /^id,h3_lowpoint,/.test(f5.fileHead || "") && !f5.axeTable.length && !f5.axeFilters.length;
  report.checks.page = f5;
} catch (e) {
  report.errors.push(`run: ${e.stack || e.message}`);
} finally {
  await browser.close();
  app.kill();
}
const c = report.checks;
report.pass = !report.errors.length && Object.values(c.sameFiles || {}).every(Boolean) && c.filters?.equal === c.filters?.checked && c.filters?.checked > 0
  && c.keys?.pass && c.downloads?.pass && c.speed?.pass && c.page?.pass;
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 1));
const { downloads, ...rest } = c;
console.log(JSON.stringify({ pass: report.pass, errors: report.errors, ...rest,
  downloads: downloads && { pass: downloads.pass, rowsChecked: downloads.rowsChecked, valuesChecked: downloads.valuesChecked, bad: downloads.bad, views: downloads.views } }, null, 1));
process.exit(report.pass ? 0 : 1);
