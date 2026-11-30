// Phase 8.2 caveat audit: the text cut hides nothing. In headless Chrome, on the built explorer.
//   node app/tools/caveat_audit.mjs OUT_DIR
// 1. Every caveat on the panels before the cut (the fixed list below, taken word for word from the
//    8.1 build) can still be read: in the text of a panel (closed folds count, they are one click
//    away), the Layers tab, the legend, the 311 key, About, or a guide step. Hover titles do not count.
// 2. Above the folds, a place card has at most 40 words of prose (the plain line on where the water
//    goes; the key numbers, badges and buttons are not prose).
// 3. The notice "For exploration only. Not a flood map, forecast or advice." is on screen in every tab,
//    on a computer and on a phone (the sheet lowered and raised).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

export const PHRASES = [
  "Not a flood map, forecast or advice", "Storm drains, sewers, culverts and pumps are not in the data", "vertical error about 0.5 to 1 m",
  "road cuts, underpasses or ramps that drains keep dry", "Not proof that none exists", "may not exist on the ground",
  "underpasses can still flood when drains are overwhelmed", "storm drains may empty it; drains are not in the data",
  "They come from the elevation model, not from observed floods", "drawn straight between the depressions' lowest points",
  "in towns the water may really go elsewhere", "never seen wet is not never wet", "Short floods between passes and under cloud are missed",
  "radar floods are mostly river floods", "not a validated probability", "not found exactly the same in the run that collected it",
  "Hexagons at coasts and borders are partly outside the data", "Counts are of depressions whose lowest point lies in this hexagon",
  "NOAA Atlas 14 does not cover Washington and Oregon", "Landlocked ones did not draw more reports than drained ones",
  "the 30 m data find 14% to 56% of the depressed area lidar finds", "only modestly (AUC 0.575", "association is not cause",
  "not where water stood", "Rain reaches each depression as it falls (no travel time over the ground)",
  "No storm drains, sewers or pumps, and no water soaking away", "every number shown is an exact step",
  "Earliest possible: rain reaches it as it falls", "the country summaries count every depression",
  "depressions without evidence are hidden", "3D heights are exaggerated", "exploring and learning, not for safety or other decisions",
];
// depressions that between them carry every kind of note: a road cut, on a major road, a road dam, a
// bridge, flooded, never seen wet, shallow and no evidence (dataset 0.4 and extras test cases), and one
// where NOAA Atlas 14 has no storms
const DEPS = [
  ["houston", "84446cbffffffff", "11104772"], ["nyc_road", "842a107ffffffff", "5221628"], ["austin_road", "84489e3ffffffff", "10959192"],
  ["flooded", "84279ddffffffff", "1688889"], ["never_wet", "842662dffffffff", "5179171"], ["shallow", "844458dffffffff", "9582836"],
  ["no_evidence", "84269bbffffffff", "7097081"], ["road_dam", "8444c81ffffffff", "8216477"], ["bridge", "8426c23ffffffff", "8452140"],
  ["major_road", "84266d9ffffffff", "6282340"],
];
const PORTLAND = [45.52, -122.68];
const MAX_WORDS = 40;

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(process.argv[2] || "caveat_out");
mkdirSync(outDir, { recursive: true });
const CHROME = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const app = spawn(process.execPath, [join(here, "serve.mjs"), join(here, "..", "..", "docs"), "8781"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 800));
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const base = "http://127.0.0.1:8781/explorer/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => s.replace(/\s+/g, " ").toLowerCase();
const report = { errors: [], texts: {}, words: {}, notice: {} };
const texts = report.texts;

async function newPage(w, h, mobile = false) {
  const page = await browser.newPage();
  page.on("pageerror", (e) => report.errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") report.errors.push(`console: ${m.text()}`); });
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem("lowpoints.cover", "off"); localStorage.removeItem("lowpoints.folds"); } catch { /* blank */ } });
  await page.setViewport({ width: w, height: h, isMobile: mobile, hasTouch: mobile });
  return page;
}
const ready = (page) => page.waitForFunction(() => { const L = window.__lowpoints; return L && L.map.loaded() && L.state.loading === 0 && !L.map.isMoving(); },
  { timeout: 120000, polling: 300 });
const text = (page, sel) => page.$eval(sel, (e) => e.textContent).catch(() => "");
// the notice on screen: inside the window, not covered, with a size
const noticeShown = (page) => page.evaluate(() => {
  const n = document.querySelector(".side-notice"); if (!n) return false;
  const r = n.getBoundingClientRect();
  if (!r.width || !r.height || r.bottom > innerHeight + 1 || r.top < 0) return false;
  const top = document.elementFromPoint(r.left + 8, r.top + r.height / 2);
  return !!top && n.contains(top);
});

try {
  const page = await newPage(1440, 900);
  await page.goto(`${base}#map=14.2/29.7604/-95.3698`, { waitUntil: "domcontentloaded" });
  await ready(page);
  // the intro, the Layers tab, the legend, the 311 key, About
  texts.intro = await text(page, "#panel-body");
  texts.layers = await text(page, "#pane-layers");
  texts.legend = await text(page, "#legend");
  texts.reportsKey = await text(page, "#reports-key");
  texts.about = await text(page, "#about");
  texts.notice = await text(page, ".side-notice");
  for (const t of ["layers", "storm", "details"]) {
    await page.click(t === "layers" ? "#tab-layers" : t === "storm" ? "#rain" : "#tab-details"); await sleep(300);
    report.notice[`desktop_${t}`] = await noticeShown(page);
  }
  // each depression: its whole card, and the words above the folds
  const call = (type, ...args) => page.evaluate((t, a) => window.__lowpoints.client.call(t, ...a), type, args);
  const cards = [...DEPS];
  const pdx = await call("nearestDepression", ...PORTLAND);
  if (pdx) cards.push(["portland", pdx.region, null, pdx.index]);
  for (const [name, region, id, idx] of cards) {
    const i = idx ?? await call("findDepression", region, id);
    if (!(i >= 0)) { report.errors.push(`${name}: not found`); continue; }
    await page.evaluate((r, k) => window.__lowpoints.selectDepression(r, k), region, i);
    await page.waitForFunction((k) => window.__lowpoints.state.selected?.index === k && window.__lowpoints.state.selected.data && document.querySelector("#panel-body .keys"),
      { timeout: 60000, polling: 200 }, i);
    await sleep(200);
    texts[`dep_${name}`] = await text(page, "#panel-body");
    report.words[name] = await page.evaluate(() => [...document.querySelectorAll("#panel-body p")].filter((p) => !p.closest(".folds, .gauge"))
      .map((p) => p.textContent.trim().split(/\s+/).filter(Boolean).length).reduce((a, b) => a + b, 0));
  }
  await page.screenshot({ path: join(outDir, "card.png") });
  // a hexagon card zoomed out (click the hexagon under the centre)
  await page.evaluate(() => window.__lowpoints.map.jumpTo({ center: [-74.6, 40.6], zoom: 7.4 }));
  await sleep(500); await ready(page);
  await page.evaluate(() => document.querySelector("#panel [data-act=close]")?.click());
  await page.mouse.click(368 + (1440 - 368) / 2, 450); await sleep(800);
  texts.cell = await page.evaluate(() => (window.__lowpoints.state.view === "cell" ? document.getElementById("panel-body").textContent : ""));
  // a storm: the result, and one depression's gauge
  await page.goto(`${base}#map=15.2/29.7604/-95.3698&s=r.10.24`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-sv=fill]", { timeout: 180000 });
  texts.storm = await text(page, "#storm-body");
  const hi = await call("findDepression", "84446cbffffffff", "11104772");
  await page.evaluate((k) => window.__lowpoints.selectDepression("84446cbffffffff", k), hi);
  await page.waitForFunction(() => /Full after|Full once|Not full/.test(document.querySelector("[data-gauge-body]")?.textContent || ""), { timeout: 120000, polling: 300 });
  texts.gauge = await text(page, "#panel-body .gauge");
  // the guide, step by step
  await page.goto(`${base}#map=12/29.76/-95.37`, { waitUntil: "domcontentloaded" });
  await ready(page);
  await page.click("#guide-open");
  const steps = [];
  for (let k = 0; k < 20; k++) {
    await page.waitForFunction(() => document.querySelector(".guide-card") && !document.querySelector(".guide-card.busy"), { timeout: 120000, polling: 200 }).catch(() => {});
    const t = await text(page, ".guide-card");
    if (!t) break;
    steps.push(t);
    const next = await page.$('.guide-card [data-g="next"]');
    if (!next || /Done/.test(await next.evaluate((b) => b.textContent))) break;
    await next.click(); await sleep(300);
  }
  texts.guide = steps.join(" ");
  report.guideSteps = steps.length;
  await page.close();

  // the notice on a phone: the sheet lowered (peek) and raised (half), in every tab
  const phone = await newPage(390, 844, true);
  await phone.goto(`${base}#map=14.2/29.7604/-95.3698`, { waitUntil: "domcontentloaded" });
  await ready(phone);
  for (const t of ["layers", "storm", "details"]) {
    await phone.click(t === "layers" ? "#tab-layers" : t === "storm" ? "#rain" : "#tab-details"); await sleep(500);
    report.notice[`phone_${t}`] = await noticeShown(phone);
  }
  await phone.screenshot({ path: join(outDir, "phone.png") });
  await phone.close();
} catch (e) {
  report.errors.push(`run: ${e.message}`);
} finally {
  await browser.close();
  app.kill();
}

const all = norm(Object.values(texts).join(" "));
report.missing = PHRASES.filter((p) => !all.includes(norm(p)));
report.tooWordy = Object.fromEntries(Object.entries(report.words).filter(([, n]) => n > MAX_WORDS));
report.noticeHidden = Object.entries(report.notice).filter(([, v]) => !v).map(([k]) => k);
report.pass = !report.errors.length && !report.missing.length && !Object.keys(report.tooWordy).length && !report.noticeHidden.length
  && Object.keys(report.words).length === DEPS.length + 1 && !!texts.cell && !!texts.gauge && report.guideSteps >= 10;
const { texts: _t, ...summary } = report;
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 1));
console.log(JSON.stringify(summary, null, 1));
process.exit(report.pass ? 0 : 1);
