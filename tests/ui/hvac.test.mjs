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
  st.hvac = { areas: [{ id: "a1", name: "Main room", tstats: ["T1", "T2"] }, { id: "a2", name: "Hall", tstats: ["T3", "T4"] }, { id: "a3", name: "Study", tstats: ["T5"] }] };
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
  await page.selectOption("#hvUntil", { index: 2 });
  await page.click("[data-hvqlock]");
  assert.match(await page.locator("#opSheet").innerText(), /Locked while it's held/);
  await page.click("[data-hvgo]");
  await page.waitForFunction(() => document.querySelector("[data-hvhopen]"), null, { timeout: 8000 });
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
  assert.ok((await wide(page)) <= 1, "no sideways scrolling");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a hold that starts later waits in the list and can be canceled; search finds a thermostat", async () => {
  const { page, errors } = await open(390, 844);
  assert.equal(await page.locator("[data-hvhold]").count(), 0, "the extras stay in the menu");
  await page.click("[data-hvmenu]");
  await page.click("[data-hvhold]");
  await page.waitForSelector("[data-hvqstart]");
  await page.evaluate(() => { HVQ.serials = ["T3", "T4"]; HVQ.system = "Heat"; HVQ.heat = 68; hvSheetDraw(); });
  await page.click('[data-hvqstart="Later"]');
  assert.equal(await page.locator('#hvUntil option[value="next"]').count(), 0, "a later hold can't run until the next change");
  assert.match(await page.locator("[data-hvgo]").innerText(), /later/i);
  pel.sets.length = 0;
  await page.click("[data-hvgo]");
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
