// The HVAC screen (Pelican), in a real browser against the real server and a pretend Pelican site:
// areas with on/off switches, the thermostat window (dial), holds with keypad lock, +30 min, holds that
// start later, the search box. Must fit a phone with no sideways scrolling and no script errors.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { APP, baseState, freePorts } from "../helpers.mjs";
import { fakeHa } from "../fakes/ha.mjs";
import { fakePelican } from "../fakes/pelican.mjs";

const require = createRequire(import.meta.url);
function playwright() {
  try { return require("playwright"); } catch { /* not installed here */ }
  return createRequire(path.join(execSync("npm root -g").toString().trim(), "noop.js"))("playwright");
}
const { chromium } = playwright();
const SHOTS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "screens");

let ha, pel, srv, browser, port, data, out = "";
before(async () => {
  ha = await fakeHa(); pel = await fakePelican();
  data = fs.mkdtempSync(path.join(os.tmpdir(), "sd-hv-"));
  const st = baseState({});
  // the new schedules (seasons): one group with times for Main room; Hall and Study have none
  const E = (t, h) => ({ at: { a: "clock", t }, system: "Heat", heat: h, cool: 78, fan: "Auto" });
  const wk = [{ days: [0, 1, 2, 3, 4, 5, 6], list: [E("06:00", 70), E("22:00", 62)] }];
  st.hvac = { v3: true, areas: [{ id: "a1", name: "Main room", tstats: ["T1", "T2"] }, { id: "a2", name: "Hall", tstats: ["T3", "T4"] }, { id: "a3", name: "Study", tstats: ["T5"] }],
    v4: { seasons: [{ id: "winter", name: "Winter", mode: "wx", lo: -40, hi: 55, from: "11-15", to: "03-15", on: false, paused: false }, { id: "fall", name: "Fall / Spring", mode: "wx", lo: 56, hi: 74, from: "09-15", to: "11-15", on: false, paused: false }, { id: "summer", name: "Summer", mode: "wx", lo: 75, hi: 130, from: "06-15", to: "09-10", on: false, paused: false }],
      groups: [{ id: "g1", name: "Main room", area: "a1", tstats: ["T1", "T2"], week: { winter: wk, fall: wk, summer: wk } }], days: {}, own: [], one: {} } };
  fs.writeFileSync(path.join(data, "state.json"), JSON.stringify(st));
  fs.writeFileSync(path.join(data, "options.json"), JSON.stringify({ mode: "practice", pelican_site: `http://127.0.0.1:${pel.port}`, pelican_username: "u", pelican_password: "p", pelican_mode: "live" }));
  let textPort; [port, textPort] = await freePorts(2);
  srv = spawn(process.execPath, ["server.js"], { cwd: APP, env: { ...process.env, SD_DATA: data, SD_PORT: String(port), SD_TEXT_PORT: String(textPort), SD_ANY_IP: "1",
    SD_HA_URL: `http://127.0.0.1:${ha.port}/api`, SD_HA_TOKEN: "x", SD_HA_WS: "" } });
  srv.stdout.on("data", (d) => { out += d; }); srv.stderr.on("data", (d) => { out += d; });
  for (let i = 0; i < 100 && !/portal on port/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(out, /portal on port/, "server did not start:\n" + out);
  // let the server read the thermostats (and tidy its HVAC settings once) before a page opens
  await fetch(`http://127.0.0.1:${port}/api/hvac`, { headers: { "x-remote-user-name": "Tester" } });
  for (let i = 0; i < 50 && !/schedules moved to the new seasons|turned into schedules/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 300));
  browser = await chromium.launch();
  fs.mkdirSync(SHOTS, { recursive: true });
});
after(async () => { await browser?.close(); srv?.kill(); ha?.close(); pel?.close(); if (data) fs.rmSync(data, { recursive: true, force: true }); });

async function open(w, h) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); });
  await page.route(`http://127.0.0.1:${port}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => typeof showTab === "function");
  await page.evaluate(() => showTab("climate"));
  await page.waitForSelector('[data-hvaexp="a1"]', { timeout: 10000 });
  return { page, errors };
}
const store = () => JSON.parse(fs.readFileSync(path.join(data, "store.json"), "utf8"));
const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test("Schedules, History and Setup follow the new schedules, in the HVAC colors (phone)", async () => {
  // 2 AM in London is the evening before in New York: the schedules must say New York's day
  const at = new Date(); at.setUTCHours(2, 0, 0, 0);
  const nyDay = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "long" }).format(at);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: "Europe/London" });
  await page.clock.setFixedTime(at);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(`http://127.0.0.1:${port}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => typeof showTab === "function");
  await page.evaluate(() => { HVT = "sched"; showTab("climate"); });
  await page.waitForSelector(".hv4host");
  await page.waitForFunction(() => document.querySelector(".hv4host").shadowRoot.querySelector("[data-tab]"), null, { timeout: 10000 });
  assert.ok(await page.evaluate(() => document.querySelector(".hv4host").classList.contains("cm")), "Schedules use the HVAC colors");
  const today = await page.evaluate(() => document.querySelector(".hv4host").shadowRoot.querySelector(".today b").textContent);
  assert.match(today, new RegExp("Today, " + (nyDay === "Saturday" ? "Shabbos" : nyDay)), "today is New York's day (Saturday shows as Shabbos)");
  await page.screenshot({ path: path.join(SHOTS, "hvac-schedules-phone.png") });
  // the dashboard line, History and Setup know which thermostats have times
  assert.equal(await page.evaluate(() => hvHasSched("T1")), true);
  assert.equal(await page.evaluate(() => hvHasSched("T5")), false);
  assert.doesNotMatch(await page.evaluate(() => hvCardLine(hvT("T1"))), /No schedule/, "the thermostat's line shows its schedule");
  assert.ok((await page.evaluate(() => homeData().tl.filter((x) => x.k === "hvac").length)) > 0, "Home lists the HVAC changes");
  await page.evaluate(() => { HVT = "cal"; HVCV = "day"; renderHv.force = true; renderHv(); });
  await page.waitForSelector('[data-hvco="T1"]');
  await page.evaluate(() => { HVCV = "week"; renderHv.force = true; renderHv(); });
  await page.waitForSelector(".hv-wsn");
  assert.match(await page.locator(".hv-ws").innerText(), /6a/, "the week sheet shows the times");
  await page.evaluate(() => { HVT = "setup"; HVSU = "tstats"; renderHv.force = true; renderHv(); });
  const row = await page.evaluate(() => [...document.querySelectorAll("#hvBody .row")].find((r) => /T1|Front|Thermostat 1/.test(r.innerText) || r.querySelector('[data-hvadj="T1"]')).innerText);
  assert.doesNotMatch(row, /No schedule/, "Setup shows the thermostat's schedule");
  assert.ok((await wide(page)) <= 1, "no sideways scrolling");
  assert.deepEqual(errors, []);
  await page.close();
});

test("areas, the thermostat window and a hold with the keypad locked (phone)", async () => {
  const { page, errors } = await open(390, 844);
  assert.ok(await page.locator(".cmx").count(), "the HVAC screen has the new colors");
  assert.equal(await page.locator('[data-hvasw]').count(), 3, "one switch per area");
  assert.equal(await page.locator('[data-hvc="T1"]').count(), 0, "areas start closed");
  await page.click('[data-hvaexp="a1"]');
  await page.waitForSelector('[data-hvc="T1"]');
  assert.ok(await page.locator('[data-hvsw="T1"]').count(), "each thermostat has its own switch");
  await page.click('[data-hvc="T1"]');
  await page.waitForSelector(".cm-dial");
  assert.match(await page.locator(".cm-info").innerText(), /Heating/);
  assert.ok(await page.locator(".cm-tabs [data-hvqt]").count() >= 3, "Hold, Schedule, History");
  await page.screenshot({ path: path.join(SHOTS, "hvac-dial-phone.png") });
  // the arrows and Mode change it straight from the dial, with a Set button
  await page.click('[data-hvqt="mode"]');
  await page.click('[data-hvq="heat"][data-d="1"]');
  assert.ok(await page.locator(".cm-apply [data-hvgo]").count(), "a change on the dial shows Set");
  await page.click('[data-hvqt="now"]');
  assert.equal(await page.locator("#opSheet [data-hvqf]").count(), 0, "Fan is its own button, not repeated in Hold");
  assert.match(await page.locator("#hvUntil option").first().innerText(), /next change/);
  await page.selectOption("#hvUntil", { index: 2 });
  await page.click("[data-hvqlock]");
  assert.match(await page.locator("#opSheet").innerText(), /Locked while it's held/);
  await page.click("[data-hvgo]");
  await page.waitForFunction(() => document.querySelector("[data-hvhopen]"), null, { timeout: 8000 });
  // a hold has one sign everywhere (pause), and it is not the Schedule clock
  const pause = (sel) => page.evaluate((q) => { const x = document.querySelector(q + " svg path"); return x ? x.getAttribute("d") : ""; }, sel);
  assert.match(await pause("[data-hvhopen]"), /M10 8\.5v7/, "the holds line has the pause sign");
  assert.match(await pause('#opSheet [data-hvqt="now"]'), /M10 8\.5v7/, "the Hold button has the pause sign");
  assert.doesNotMatch(await pause('#opSheet [data-hvqt="sched"]'), /M10 8\.5v7/, "Schedule keeps its clock");
  await page.click("[data-hvhopen]");
  await page.waitForSelector("[data-hvext]");
  const s = pel.sets.find((x) => x.sel.serialNo === "T1");
  assert.equal(s.val.frontKeypad, "Off", "keypad locked at the thermostat");
  assert.equal(s.val.schedule, "Off");
  assert.equal(store().hvHold.T1.lock, true);
  // +30 min
  const before = store().hvHold.T1.until;
  await page.click('[data-hvext$="|30"]');
  await page.waitForTimeout(800);
  assert.equal(store().hvHold.T1.until, before + 30 * 60e3, "+30 min moved the end");
  // End hold: back to the schedule and the keypad unlocked
  pel.sets.length = 0;
  await page.click("[data-hvend]");
  await page.waitForTimeout(1200);
  const e = pel.sets.find((x) => x.sel.serialNo === "T1");
  assert.equal(e && e.val.frontKeypad, "On", "keypad unlocked when the hold ends");
  assert.equal(store().hvHold.T1, undefined);
  // the keypad on its own: locked with no hold, stays until unlocked
  pel.sets.length = 0;
  if (!(await page.locator('#opSheet [data-hvqt="key"]').isVisible())) {
    if (!(await page.locator('[data-hvc="T1"]').count())) await page.click('[data-hvaexp="a1"]');
    await page.click('[data-hvc="T1"]');
  }
  await page.waitForSelector('#opSheet [data-hvqt="key"]', { state: "visible" });
  await page.click('[data-hvqt="key"]');
  await page.click("[data-hvkey]");
  await page.waitForTimeout(800);
  const k = pel.sets.find((x) => x.sel.serialNo === "T1");
  assert.equal(k && k.val.frontKeypad, "Off", "keypad locked at the thermostat");
  assert.equal(k.val.schedule, undefined, "not a hold");
  assert.ok(store().hvLock.T1, "the box remembers the lock");
  assert.match(await page.locator('#opSheet [data-hvqt="key"]').innerText(), /Locked/);
  pel.sets.length = 0;
  await page.click("[data-hvkey]");
  await page.waitForTimeout(800);
  assert.equal(pel.sets.find((x) => x.sel.serialNo === "T1").val.frontKeypad, "On", "unlocked");
  assert.equal(store().hvLock.T1, undefined);
  assert.ok((await wide(page)) <= 1, "no sideways scrolling");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a hold that starts later waits in the list and can be canceled; search finds a thermostat", async () => {
  const { page, errors } = await open(390, 844);
  assert.equal(await page.locator("[data-hvhold]").count(), 0, "the extras stay in the menu");
  // the ☰ menu has only the pages; the extras are in Setup
  await page.click("[data-hvmenu]");
  assert.equal(await page.locator(".cm-panel [data-hvqa], .cm-panel [data-hvhold]").count(), 0, "nothing but the pages in the menu");
  await page.click('[data-hvt="setup"]');
  await page.click("[data-hvhold]");
  await page.waitForSelector("[data-hvqstart]");
  await page.evaluate(() => { HVQ.serials = ["T3", "T4"]; HVQ.system = "Heat"; HVQ.heat = 68; hvSheetDraw(); });
  await page.click('[data-hvqstart="Later"]');
  assert.equal(await page.locator('#hvUntil option[value="next"]').count(), 0, "a later hold can't run until the next change");
  assert.match(await page.locator("[data-hvgo]").innerText(), /later/i);
  pel.sets.length = 0;
  await page.click("[data-hvgo]");
  await page.waitForTimeout(800);
  await page.evaluate(() => { HVT = "now"; renderHv.force = true; renderHv(); });
  await page.waitForFunction(() => document.querySelector("[data-hvhopen]"), null, { timeout: 8000 });
  if (!(await page.locator("[data-hvlcan]").count())) await page.click("[data-hvhopen]");
  await page.waitForSelector("[data-hvlcan]");
  assert.equal(pel.sets.length, 0, "nothing sent before it starts");
  assert.equal(store().hvLater.length, 1);
  for (const k of ["serials", "start", "until", "lock"]) assert.ok(!(k in store().hvLater[0].v), "only the settings are kept, not " + k);
  await page.screenshot({ path: path.join(SHOTS, "hvac-holds-phone.png"), fullPage: true });
  await page.click("[data-hvlcan]");
  await page.waitForTimeout(800);
  assert.equal(store().hvLater.length, 0, "canceled");
  // search: typing keeps the focus and narrows the list
  await page.click("#hvSearch");
  await page.keyboard.type("stud");
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.activeElement.id), "hvSearch", "typing doesn't lose the box");
  assert.equal(await page.inputValue("#hvSearch"), "stud");
  assert.equal(await page.locator("[data-hvasw]").count(), 1, "only the matching area");
  assert.deepEqual(errors, []);
  await page.close();
});

test("scenes live in Setup: make one, run it, delete it; the thermostat window has no menu", async () => {
  const { page, errors } = await open(390, 844);
  await page.evaluate(() => { HVT = "setup"; HVSU = null; renderHv.force = true; renderHv(); });
  await page.click('[data-hvsu="scenes"]');
  await page.click("[data-hvqnew]");
  await page.waitForSelector("#hvSaveName");
  assert.equal(await page.locator("#opSheet [data-hvgo]").count(), 0, "a new scene is saved, not started");
  assert.equal(await page.locator("#opSheet [data-hvqlock]").count(), 0);
  await page.evaluate(() => { HVQ.serials = ["T3", "T4"]; HVQ.system = "Heat"; HVQ.heat = 72; HVQ.until = "m120"; hvSheetDraw(); });
  await page.fill("#hvSaveName", "Shiur");
  await page.click("[data-hvsavego]");
  await page.waitForSelector("[data-hvqc]");
  const q = await page.evaluate(() => hvCfg().quick.map((x) => ({ name: x.name, serials: x.serials, until: x.until, mins: x.mins })));
  assert.deepEqual(q, [{ name: "Shiur", serials: ["T3", "T4"], until: "mins", mins: 120 }]);
  pel.sets.length = 0;
  await page.click("[data-hvqc]");
  await page.waitForTimeout(1200);
  assert.ok(pel.sets.some((x) => x.sel.serialNo === "T3"), "running a scene changes its thermostats");
  await page.evaluate(() => hvResume(["T3", "T4"]));
  await page.waitForTimeout(800);
  await page.click("[data-hvqdel]");
  assert.equal(await page.evaluate(() => hvCfg().quick.length), 1, "first tap only asks");
  await page.click("[data-hvqdel]");
  assert.equal(await page.evaluate(() => hvCfg().quick.length), 0, "deleted");
  await page.evaluate(() => { HVT = "now"; renderHv.force = true; renderHv(); });
  await page.click('[data-hvaexp="a1"]');
  await page.click('[data-hvc="T1"]');
  await page.waitForSelector(".cm-dial");
  assert.equal(await page.locator("#mOpen [data-hvmore]").count(), 0, "no menu in the thermostat window");
  assert.deepEqual(errors, []);
  await page.close();
});

test("the area switch: off asks to tap again, then turns the whole area off", async () => {
  const { page, errors } = await open(1280, 900);
  pel.sets.length = 0;
  await page.click('[data-hvasw="a3"]');
  await page.waitForTimeout(300);
  assert.equal(pel.sets.length, 0, "first tap only arms");
  await page.click('[data-hvasw="a3"]');
  await page.waitForTimeout(1200);
  const s = pel.sets.find((x) => x.sel.serialNo === "T5");
  assert.equal(s && s.val.system, "Off");
  await page.screenshot({ path: path.join(SHOTS, "hvac-pc.png"), fullPage: true });
  assert.ok((await wide(page)) <= 1);
  assert.deepEqual(errors, []);
  await page.close();
});
