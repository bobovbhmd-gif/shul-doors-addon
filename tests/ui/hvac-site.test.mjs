// 0.7.2: the HVAC contractor's own page. The real server, a pretend air handler, and a pretend
// Cloudflare sign-in. The contractor reaches the mikva HVAC page and nothing else; super admins
// open the same page inside Shul Manager. On a phone: Now, compressors, settings (Advanced tucked
// away and confirmed twice), changes, the report. Screenshots land in tests/screens/.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { APP, baseState, freePorts } from "../helpers.mjs";
import { fakeHa } from "../fakes/ha.mjs";

const require = createRequire(import.meta.url);
function playwright() {
  try { return require("playwright"); } catch { /* not installed here */ }
  return createRequire(path.join(execSync("npm root -g").toString().trim(), "noop.js"))("playwright");
}
const { chromium } = playwright();
const here = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(here, "..", "screens");
const fake = path.join(here, "..", "fakes", "ahu-device.cjs");

// a pretend Cloudflare team: its public key, and sign-ins made with its private key
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(email, over = {}) {
  const h = b64({ alg: "RS256", kid: "k1" }), p = b64({ aud: ["AUD1"], email, iss: "https://shul.cloudflareaccess.com", exp: Math.floor(Date.now() / 1000) + 3600, ...over });
  return `${h}.${p}.${crypto.sign("RSA-SHA256", Buffer.from(h + "." + p), privateKey).toString("base64url")}`;
}

let ha, srv, unit, unit2, certs, browser, port, outPort, data, out = "", mail, mailPort;
const mails = [];
before(async () => {
  ha = await fakeHa();
  let unitPort, unit2Port, certPort; [port, outPort, unitPort, certPort, unit2Port] = await freePorts(5);
  unit = spawn(process.execPath, [fake, String(unitPort)]);
  await new Promise((r) => unit.stdout.once("data", r));
  unit2 = spawn(process.execPath, [fake, String(unit2Port), "schedoff"]);   // the gas unit: the same kind of controller, its Schedule Enable off (as found Dec 15)
  await new Promise((r) => unit2.stdout.once("data", r));
  // a pretend SMTP2GO: keeps what would be sent
  mailPort = (await freePorts(1))[0];
  mail = http.createServer((q, s) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { mails.push(JSON.parse(b)); s.writeHead(200, { "content-type": "application/json" }); s.end(JSON.stringify({ data: { succeeded: 1, email_id: "m" + mails.length } })); }); }).listen(mailPort, "127.0.0.1");
  certs = http.createServer((q, s) => { s.writeHead(200, { "content-type": "application/json" }); s.end(JSON.stringify({ keys: [JWK] })); }).listen(certPort, "127.0.0.1");
  data = fs.mkdtempSync(path.join(os.tmpdir(), "sd-hvac-"));
  const st = baseState();
  st.users = [{ name: "Tester", role: "Super admin", email: "tester@example.com" },
    { name: "Gabbai", role: "Restricted", email: "gabbai@example.com", perm: {}, sched: "none", can: {} },
    { name: "Joe Contractor", role: "Restricted", textOnly: "hvac", login: false, email: "joe@example.com", perm: {}, sched: "none", can: { ahuWrite: true } },
    { name: "Sam Viewer", role: "Restricted", textOnly: "hvac", login: false, email: "sam@example.com", perm: {}, sched: "none", can: { ahuWrite: false } }];
  fs.writeFileSync(path.join(data, "state.json"), JSON.stringify(st));
  fs.writeFileSync(path.join(data, "options.json"), JSON.stringify({ mode: "practice", ahu_host: "127.0.0.1", ahu_port: unitPort, ahu2_host: "127.0.0.1", ahu2_port: unit2Port, contractor_access_team: "shul", contractor_access_aud: "AUD1",
    smtp2go_api_key: "x", email_from: "Shul <office@example.org>", email_bcc: "records@example.org", contractor_url: "https://hvac.example.org", contractor_company: "Cool Co" }));
  // a made up readings log for the report (yesterday and today, the unit on 6:00 to 9:00)
  fs.mkdirSync(path.join(data, "ahulog"), { recursive: true });
  const time = createRequire(path.join(APP, "server.js"))("./lib/time.js");
  for (const date of [time.localDate(Date.now() - 864e5)]) {
    const lines = [];
    for (let m = 5 * 60; m <= 10 * 60; m += 2) { const t = time.localToUtc(date, m), on = m >= 360 && m < 540; const h = { 417: on ? 720 : 760, 434: 300, 100: on ? 560 : 700, 442: 400, 481: on ? 3 : 5, 596: on ? 900 : 0, 485: 730, 486: 650, 1007: on ? 744 : 0, 1003: 1010, 1002: on ? 3100 : 1200 };
      lines.push(JSON.stringify(lines.length ? { t, h } : { t, full: true, h, i: {}, c: {}, d: {} })); }
    fs.writeFileSync(path.join(data, "ahulog", `${date}.jsonl`), lines.join("\n") + "\n");
  }
  srv = spawn(process.execPath, ["server.js"], { cwd: APP, env: { ...process.env, SD_DATA: data, SD_PORT: String(port), SD_TEXT_PORT: String(outPort), SD_ANY_IP: "1", SD_HVAC_DEV_EMAIL: "",
    SD_CF_CERTS_URL: `http://127.0.0.1:${certPort}/certs`, SD_AHU_LOG_MS: "3600000", SD_HA_URL: `http://127.0.0.1:${ha.port}/api`, SD_HA_TOKEN: "x", SD_HA_WS: "", SD_SMTP2GO_URL: `http://127.0.0.1:${mailPort}/send` } });
  srv.stdout.on("data", (d) => { out += d; }); srv.stderr.on("data", (d) => { out += d; });
  for (let i = 0; i < 100 && !/texts from Twilio on port/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(out, /texts from Twilio on port/, "server did not start:\n" + out);
  browser = await chromium.launch();
  fs.mkdirSync(SHOTS, { recursive: true });
});
after(async () => { await browser?.close(); srv?.kill(); unit?.kill(); unit2?.kill(); certs?.close(); mail?.close(); ha?.close(); if (data) fs.rmSync(data, { recursive: true, force: true }); });

const outside = (p, { email, tok, method = "GET", body } = {}) => fetch(`http://127.0.0.1:${outPort}${p}`, { method, headers: { ...(email || tok ? { "cf-access-jwt-assertion": tok || token(email) } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
const inside = (p, who, opts = {}) => fetch(`http://127.0.0.1:${port}${p}`, { ...opts, headers: { "x-remote-user-name": who, ...(opts.headers || {}) } });

test("the contractor's address lets in only HVAC contractors and super admins, and reaches nothing else", async () => {
  let r = await outside("/");
  assert.equal(r.status, 403); assert.match(await r.text(), /Not signed in/);
  r = await outside("/", { tok: token("joe@example.com", { aud: ["SOMEONE ELSE"] }) });
  assert.equal(r.status, 403); assert.match(await r.text(), /another page/);
  r = await outside("/", { email: "stranger@example.com" });
  assert.equal(r.status, 403); assert.match(await r.text(), /You're not added/);
  r = await outside("/", { email: "joe@example.com" });
  assert.equal(r.status, 200); const html = await r.text();
  assert.match(html, /<title>Mikva HVAC<\/title>/); assert.match(html, /"name":"Joe Contractor","write":true,"sched":false,"outside":true/); assert.match(html, /"company":"Cool Co"/);
  assert.equal((await outside("/", { email: "TESTER@example.com" })).status, 200);   // a super admin may look too
  assert.equal((await outside("/", { email: "gabbai@example.com" })).status, 403);   // other Shul Manager users may not
  // nothing else in Shul Manager, signed in or not
  for (const [p, m] of [["/api/state", "GET"], ["/api/doors", "GET"], ["/api/ahu/regs", "GET"], ["/api/ahu/clock", "POST"], ["/api/ahu/clockauto", "POST"], ["/api/ahu/checked", "POST"], ["/api/ahu/setpoint", "POST"], ["/api/chats", "GET"], ["/hvac", "GET"]]) {
    const x = await outside(p, { email: "joe@example.com", method: m, body: m === "POST" ? {} : undefined });
    assert.equal(x.status, 404, p);
  }
  assert.equal((await outside("/api/ahu/settings")).status, 403);
  // the Twilio address still only takes Twilio's posts
  assert.equal((await outside("/twilio/sms/x")).status, 403);
});

test("the contractor reads everything and changes a setting; a view only contractor can't", async () => {
  const a = await (await outside("/api/ahu", { email: "joe@example.com" })).json();
  assert.equal(a.ok, true); assert.equal(a.circuits[0].dischargePsi, 310);
  const v = await (await outside("/api/ahu/values", { email: "joe@example.com" })).json();
  assert.ok(v.regs.length > 10);
  const s = await (await outside("/api/ahu/settings", { email: "joe@example.com" })).json();
  assert.equal(s.write, true); assert.equal(s.list.find((x) => x.key === "saFan").value, 90);
  let r = await outside("/api/ahu/setting", { email: "joe@example.com", method: "POST", body: { key: "saFan", value: 85 } });
  assert.equal(r.status, 200); assert.equal((await r.json()).after, 85);
  r = await outside("/api/ahu/setting", { email: "joe@example.com", method: "POST", body: { key: "raHtg", value: 72 } });
  assert.equal(r.status, 400); assert.match((await r.json()).error, /at least 2° below/);
  r = await outside("/api/ahu/setting", { email: "sam@example.com", method: "POST", body: { key: "saFan", value: 80 } });
  assert.equal(r.status, 403);
  assert.equal((await (await outside("/api/ahu/settings", { email: "sam@example.com" })).json()).write, false);
  const c = await (await outside("/api/ahu/changes", { email: "joe@example.com" })).json();
  assert.deepEqual(c.list.map((x) => [x.name, x.fromText, x.toText, x.by, x.where]), [["Supply fan speed", "90%", "85%", "Joe Contractor", "Contractor page"]]);
  const csv = await (await outside(`/api/ahu/report.csv?from=2026-12-01&to=2026-12-01`, { email: "joe@example.com" })).text();
  assert.match(csv, /^Time,Room °F/);
  // the report takes any days within a year (every hour when longer than a month), not more
  const yr = await (await outside(`/api/ahu/report?from=${new Date(Date.now() - 300 * 864e5).toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}`, { email: "joe@example.com" })).json();
  assert.ok(yr.days.length >= 300, JSON.stringify(yr).slice(0, 200)); assert.equal(yr.slot, 3600e3);
  const tooLong = await outside(`/api/ahu/report?from=2024-01-01&to=2025-12-31`, { email: "joe@example.com" });
  assert.equal(tooLong.status, 400); assert.match((await tooLong.json()).error, /at most 366 days/);
  assert.match(csv, /\nSettings now \(read [^)]+\)\nSetting,Value,Name on the unit's screen\n/);
  assert.match(csv, /\nHeat or cool,(Heat only|Cool only|Auto),HeatCoolSwitch\n/);
});

test("inside Shul Manager: a contractor has no sign-in, and the same page is for super admins only", async () => {
  let r = await inside("/", "Joe Contractor");
  assert.match(await r.text(), /You're not added yet/);
  assert.equal((await inside("/api/state", "Joe Contractor")).status, 403);
  r = await inside("/hvac", "Tester");
  assert.equal(r.status, 200); assert.match(await r.text(), /"outside":false/);
  assert.equal((await inside("/hvac", "Gabbai")).status, 403);
  assert.equal((await inside("/api/ahu/settings", "Gabbai")).status, 403);
  // a super admin's change from Shul Manager is logged with their name
  r = await inside("/api/ahu/setting", "Tester", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "fanDelay", value: 95 }) });
  assert.equal(r.status, 200);
  const c = await (await inside("/api/ahu/changes", "Tester")).json();
  assert.deepEqual([c.list[0].name, c.list[0].by, c.list[0].where], ["Fan start delay", "Tester", "Shul Manager"]);
});

test("the contractor's page on a phone: Now, compressors, settings with Advanced tucked away, changes, report", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route(`http://127.0.0.1:${outPort}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "cf-access-jwt-assertion": token("joe@example.com") } }));
  const dialogs = []; page.on("dialog", (d) => { dialogs.push(d.message()); d.accept(); });
  await page.goto(`http://127.0.0.1:${outPort}/#u1`);
  await page.waitForSelector(".hero2");
  assert.equal(await page.locator("#back").isVisible(), false, "no way back into Shul Manager from the contractor's page");
  assert.equal(await page.locator("#powered").innerText(), "Powered by Cool Co", "the contractor's company, from Configuration");
  // the air diagram: running, so the air moves; the room, outside, the coil, the fan and the supply air
  assert.equal(await page.locator(".flow.run").count(), 1);
  // the same places and labels as the unit's own main screen
  assert.match(await page.locator(".flow").innerHTML(), /Exhaust damper[\s\S]*0%[\s\S]*Closed[\s\S]*72\.4[\s\S]*24\.9%[\s\S]*humidity[\s\S]*Return[\s\S]*Return air damper[\s\S]*60%[\s\S]*Outside air damper[\s\S]*100%[\s\S]*53\.8[\s\S]*51\.3%[\s\S]*humidity[\s\S]*Ambient[\s\S]*64\.6[\s\S]*90\.0[\s\S]*CFM[\s\S]*Supply[\s\S]*58\.5[\s\S]*Compressor 1 <tspan class="vb">On[\s\S]*Compressor 2 <tspan class="vb">Off/);
  // this unit has no exhaust: that part is grayed out; and no stray "%rh" or loose damper numbers
  assert.equal(await page.locator(".flow .nax").count(), 1);
  assert.doesNotMatch(await page.locator(".flow").innerHTML(), /%rh|60\.3|100\.0/);
  // the outside air duct lines up with the supply section (same top and height)
  assert.deepEqual(await page.locator(".flow rect.duct").evaluateAll((r) => r.slice(1).map((x) => [x.getAttribute("y"), x.getAttribute("height")])), [["368", "104"], ["368", "104"]]);
  assert.equal(await page.locator(".flow .fanc").count(), 2, "exhaust fan and supply fan, as on the unit");
  // the supply fan turns while it runs; the exhaust fan (this unit has none) stays still
  assert.equal(await page.locator(".flow .blades").nth(1).evaluate((g) => getComputedStyle(g).animationName), "hvspin");
  assert.equal(await page.locator(".flow .blades").nth(0).evaluate((g) => getComputedStyle(g).animationName), "none");
  // the dampers' blades turn with them: fresh air 100% open (along the air), exhaust shut (across), room air 60% in between
  const turns = await page.locator(".flow ellipse.bl").evaluateAll((els) => els.map((e) => +e.getAttribute("transform").match(/rotate\(([\d.]+)/)[1]));
  assert.deepEqual(turns.slice(0, 4), [90, 90, 90, 90], "exhaust damper shut");
  assert.ok(turns.slice(4, 8).every((t) => Math.abs(t - 125.7) < 0.2), "room air damper 60% open: " + turns.slice(4, 8));
  assert.deepEqual(turns.slice(8, 12), [0, 0, 0, 0], "fresh air damper fully open");
  assert.match(await page.locator("#main").innerText(), /Cooling[\s\S]*72\.4°[\s\S]*Fans and dampers[\s\S]*Supply fan/i);
  await page.screenshot({ path: path.join(SHOTS, "contractor-now.png"), fullPage: true });
  await page.click('[data-tab="set"]'); await page.click('[data-sub="comp"]');
  await page.waitForSelector("text=Compressor 1");
  assert.match(await page.locator("#main").innerText(), /Discharge pressure\s+310 psi/);
  await page.click("[data-back]"); await page.click('[data-sub="sp"]');
  await page.waitForSelector('[data-edit="raClg"]');
  assert.doesNotMatch(await page.locator("#main").innerText(), /Not yet checked/, "every setting is proven, so no tag and no note");
  // the temperatures are up front; the rest are closed under Advanced
  assert.equal(await page.locator('[data-edit="raClg"]').isVisible(), true);
  assert.equal(await page.locator('[data-edit="oaPos"]').count(), 0);
  await page.screenshot({ path: path.join(SHOTS, "contractor-settings.png"), fullPage: true });
  await page.click("[data-back]"); await page.click('[data-sub="adv"]');
  await page.click('[data-edit="saFan"]');
  await page.click('[data-st="-1"]');
  assert.equal(await page.locator("#edv").inputValue(), "80");
  assert.equal(await page.locator("[data-save]").isDisabled(), true, "an advanced change needs the second confirm");
  await page.check("[data-ack]");
  assert.equal(await page.locator("[data-save]").isDisabled(), false);
  await page.locator(".sheet").screenshot({ path: path.join(SHOTS, "contractor-advanced-change.png") });
  await page.click("[data-save]");
  await page.waitForSelector(".toast");
  assert.match(await page.locator(".toast").innerText(), /Supply fan speed: 80% on the unit now/);
  assert.match(dialogs.at(-1), /from 85% to 80%/);
  // a temperature: no second confirm
  await page.click("[data-back]"); await page.click('[data-sub="sp"]'); await page.click('[data-edit="raClg"]');
  await page.click('[data-st="-1"]');
  assert.equal(await page.locator("#edv").inputValue(), "72.5");
  assert.equal(await page.locator("[data-ack]").count(), 0);
  await page.click("[data-close]");
  await page.click("[data-back]"); await page.click('[data-sub="hist"]');
  await page.waitForSelector(".chg");
  assert.match(await page.locator("#main").innerText(), /Supply fan speed: 85% to 80%[\s\S]*Joe Contractor, Contractor page/);
  await page.click('[data-sub="rep"]');
  await page.click('[data-q="6"]');
  await page.click("[data-mkrep]");
  await page.waitForSelector(".dsum h4");
  const rep = await page.locator("#rep").innerText();
  assert.match(rep, /Air handler report/);
  assert.match(rep, /6:00 AM to 9:00 AM/);
  assert.match(rep, /3 h running/);
  await page.screenshot({ path: path.join(SHOTS, "contractor-report.png"), fullPage: true });
  await page.click('[data-tab="set"]'); await page.click('[data-sub="values"]'); await page.waitForSelector(".search");
  await page.fill("[data-vq]", "compressor 1: discharge");
  assert.match(await page.locator("#main").innerText(), /Compressor 1: Discharge pressure/);
  // show named or unnamed only; the search works with it
  await page.fill("[data-vq]", "");
  const opts = await page.locator("[data-vf] option").allInnerTexts();
  const n = (i) => Number(opts[i].match(/\((\d+)\)/)[1]);
  assert.equal(n(0), n(1) + n(2)); assert.ok(n(1) > 0 && n(2) > 0);
  await page.selectOption("[data-vf]", "unnamed");
  assert.equal(await page.locator("#main .card .row").count(), n(2));
  assert.match(await page.locator("#main .card").innerText(), /^No name yet/);
  await page.selectOption("[data-vf]", "named");
  assert.equal(await page.locator("#main .card .row").count(), n(1));
  assert.doesNotMatch(await page.locator("#main .card").innerText(), /No name yet/);
  await page.fill("[data-vq]", "compressor 1: discharge");
  assert.match(await page.locator("#main").innerText(), /Compressor 1: Discharge pressure/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.deepEqual(errors, []);
  await page.close();
});

test("the air handler page on its own address inside Shul Manager has a way back", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.waitForSelector(".hero2");
  assert.equal(await page.locator("#back").isVisible(), true);
  // every setting is proven now; pretend one isn't, to see the button a super admin uses after checking
  await page.route("**/api/ahu/settings", async (rt) => { const r = await rt.fetch({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }); const j = await r.json(); (j.list || []).forEach((x) => { if (x.key === "roomClg") x.sure = false; }); await rt.fulfill({ response: r, json: j }); });
  await page.click('[data-tab="set"]'); await page.click('[data-sub="sp"]'); await page.click('[data-edit="roomClg"]');
  assert.equal(await page.locator("[data-checked]").count(), 1, "a super admin can mark a setting checked on the unit's screen");
  await page.click("[data-close]");
  assert.match(await page.locator("#main").innerText(), /"Not yet checked" means/, "the note comes back while a setting isn't checked");
  await page.click("#back");
  await page.waitForFunction(() => typeof showTab === "function");
  assert.deepEqual(errors, []);
  await page.close();
});

test("the unit's on and off times: a super admin changes them on a phone; the contractor only sees them", async () => {
  // the contractor can't change the times
  let r = await outside("/api/ahu/schedule", { email: "joe@example.com", method: "POST", body: { bands: [{ hour: 3, min: 0, on: true, days: [1, 1, 1, 1, 1, 1, 1] }] } });
  assert.equal(r.status, 403);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  const dialogs = []; page.on("dialog", (d) => { dialogs.push(d.message()); d.accept(); });
  await page.route(`http://127.0.0.1:${outPort}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "cf-access-jwt-assertion": token("joe@example.com") } }));
  await page.goto(`http://127.0.0.1:${outPort}/#u1`);
  await page.click('[data-tab="sch"]');
  await page.waitForSelector("text=On and off times");
  assert.match(await page.locator("#main").innerText(), /On at 3:00 AM\s+Every day[\s\S]*Off at 12:00 PM\s+Sun to Thu, Sat[\s\S]*Off at 7:00 PM\s+Fri/);
  assert.equal(await page.locator("[data-band]").count(), 0, "the contractor can't open a time");
  assert.equal(await page.locator(".schoff").count(), 0, "the first unit's schedule is on: no warning");
  assert.equal(await page.locator("[data-addband]").count(), 0);
  // a super admin inside Shul Manager
  await page.unrouteAll(); await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.click('[data-tab="sch"]');
  await page.waitForSelector("[data-band]");
  // the two spare times with no days go first
  for (const i of [4, 3]) { await page.click(`[data-band="${i}"]`); await page.click("[data-brm]"); }
  await page.click("[data-addband]");
  await page.click('[data-bon="0"]');
  await page.fill("#btime", "23:15");
  await page.click('[data-ball="0"]');
  await page.click("[data-bdone]");
  assert.match(await page.locator(".sheet .err").innerText(), /at least one day/);
  await page.click('[data-ball="1"]');
  await page.click('[data-bday="6"]');     // not Sunday
  await page.locator(".sheet").screenshot({ path: path.join(SHOTS, "schedule-time.png") });
  await page.click("[data-bdone]");
  assert.match(await page.locator("#main").innerText(), /Off at 11:15 PM\s+Mon to Sat[\s\S]*Not on the unit yet/);
  await page.screenshot({ path: path.join(SHOTS, "schedule-draft.png"), fullPage: true });
  // undo puts it back as the unit has it
  await page.click("[data-schundo]");
  assert.equal(await page.locator("[data-schsave]").count(), 0);
  assert.equal(await page.locator("[data-band]").count(), 5);
  // again, and save
  for (const i of [4, 3]) { await page.click(`[data-band="${i}"]`); await page.click("[data-brm]"); }
  await page.click("[data-addband]"); await page.click('[data-bon="0"]'); await page.fill("#btime", "23:15"); await page.click('[data-bday="6"]'); await page.click("[data-bdone]");
  await page.click("[data-schsave]");
  await page.waitForSelector(".toast");
  assert.match(await page.locator(".toast").innerText(), /Saved/);
  assert.match(dialogs.at(-1), /Off at 11:15 PM, Mon to Sat/);
  assert.equal(await page.locator("[data-band]").count(), 4);
  await page.screenshot({ path: path.join(SHOTS, "schedule-saved.png"), fullPage: true });
  // the unit has it, and Changes says who
  const a = await (await inside("/api/ahu", "Tester")).json();
  assert.equal(a.activeBands, 4);
  assert.deepEqual([a.bands[3].hour, a.bands[3].min, a.bands[3].on, a.bands[3].days.join()], [23, 15, false, "true,true,true,true,true,true,false"]);
  const c = await (await inside("/api/ahu/changes", "Tester")).json();
  assert.deepEqual([c.list[0].name, c.list[0].by, c.list[0].where], ["On and off times", "Tester", "Shul Manager"]);
  assert.match(c.list[0].toText, /Off 11:15 PM Mon to Sat$/);
  await page.click('[data-tab="set"]'); await page.click('[data-sub="hist"]');
  await page.waitForSelector(".chg");
  assert.match(await page.locator("#main").innerText(), /On and off times changed\s+Was: [\s\S]*Now: [\s\S]*Off 11:15 PM Mon to Sat/);
  await page.screenshot({ path: path.join(SHOTS, "schedule-change-log.png"), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.deepEqual(errors, []);
  await page.close();
});

test("inside Home Assistant's taller frame the pop-ups and tabs stay on the screen (Dec 12, cut off at the bottom)", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  // like Home Assistant on a phone: a top bar, then the page in a frame much taller than the screen, in a scrolling area
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.request().url().endsWith("/hastyle")
    ? rt.fulfill({ contentType: "text/html", body: `<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div style="height:120px;background:#ddd">Home Assistant</div><div id="sc" style="height:724px;overflow:auto"><iframe id="f" src="/hvac#u1" style="width:100%;height:1900px;border:0;display:block"></iframe></div></body>` })
    : rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/hastyle`);
  const fr = page.frameLocator("#f");
  await fr.locator(".flow").waitFor();
  const onScreen = async (sel) => {
    const box = await fr.locator(sel).first().boundingBox();     // in the screen's own measures
    return box && box.y >= 120 - 1 && box.y + box.height <= 844 + 1 ? true : `${sel}: ${box && Math.round(box.y)} to ${box && Math.round(box.y + box.height)}`;
  };
  await page.waitForTimeout(700);
  assert.equal(await onScreen("nav.tabs"), true, "the tabs show at the bottom of the screen");
  await fr.locator('[data-tab="set"]').click(); await fr.locator('[data-sub="sp"]').click();
  await fr.locator('[data-edit="raClg"]').click();
  await page.waitForTimeout(400);
  assert.equal(await onScreen(".sheet"), true, "a setting's pop-up fits on the screen");
  assert.equal(await fr.locator("[data-close]").isVisible(), true);
  await page.screenshot({ path: path.join(SHOTS, "ha-frame-setting.png") });
  await fr.locator("[data-close]").click();
  // scrolled down in Home Assistant's area, a time's pop-up still fits
  await page.evaluate(() => { document.getElementById("sc").scrollTop = 500; });
  await page.waitForTimeout(500);
  await fr.locator('[data-tab="sch"]').click(); await fr.locator("[data-addband]").click();
  await page.waitForTimeout(400);
  assert.equal(await onScreen(".sheet"), true, "the on and off time pop-up fits on the screen");
  await page.screenshot({ path: path.join(SHOTS, "ha-frame-time.png") });
  assert.deepEqual(errors, []);
  await page.close();
});

test("the week plan: special days and the regular week set on a phone, shown, then written to the unit", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  const dialogs = []; page.on("dialog", (d) => { dialogs.push(d.message()); d.accept(); });
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.click('[data-tab="sch"]');
  await page.click("[data-plan]");
  await page.waitForSelector("text=Regular week");
  assert.equal(await page.locator('[data-pmode="off"].on').count(), 1, "off until the shul turns it on");
  await page.click("[data-pstarter]");
  assert.equal(await page.locator("[data-pkind]").count(), 6);
  await page.click("[data-pfromunit]");
  assert.match(dialogs.pop(), /regular week/);
  assert.match(await page.locator("#main").innerText(), /Friday\s+On 3:00 AM/);
  // Shabbos and Yom Tov: on 3:30 AM, off 10:15 AM (made up times)
  await page.click('[data-pkind="2"]');
  await page.click("[data-tadd]"); await page.fill('[data-tt="0"]', "10:15"); await page.click('[data-ton="0:0"]');
  await page.click("[data-tadd]"); await page.fill('[data-tt="1"]', "03:30"); await page.click('[data-ton="1:1"]');
  await page.click("[data-pdone]");
  // Friday and erev Yom Tov: off 45 minutes after candle lighting
  await page.click('[data-pkind="4"]');
  await page.click("[data-tadd]"); await page.fill('[data-tt="0"]', "03:00");
  await page.click("[data-tadd]"); await page.selectOption('[data-ta="1"]', "candles"); await page.fill('[data-to="1"]', "45");
  await page.locator(".sheet").screenshot({ path: path.join(SHOTS, "plan-kind.png") });
  await page.click("[data-pdone]");
  // the closed days have no times to set
  await page.click('[data-pkind="0"]');
  assert.equal(await page.locator("[data-kclosed]").isChecked(), true);
  assert.equal(await page.locator("[data-tadd]").count(), 0);
  await page.click("[data-pclose]");
  // the holiday list, the same as the door rules: grouped, picked days show as chips
  await page.click("[data-paddk]"); await page.fill("[data-kname]", "Pesach");
  const groups = await page.locator("[data-kadd] optgroup").evaluateAll((gs) => gs.map((g) => g.label));
  assert.equal(groups[0], "Most used"); assert.ok(groups.includes("Pesach") && groups.includes("Fasts") && groups.includes("Event types"));
  await page.selectOption("[data-kadd]", "yt_any"); await page.selectOption("[data-kadd]", "chol_any");
  assert.deepEqual(await page.locator(".sheet [data-kday]").allInnerTexts(), ["Yom Tov (any day) ×", "Chol Hamoed ×"]);
  await page.click('.sheet [data-kday="yt_any"]');
  assert.deepEqual(await page.locator(".sheet [data-kday]").allInnerTexts(), ["Chol Hamoed ×"]);
  await page.click("[data-pclose]");
    // a kind needs a kind of day
  await page.click("[data-paddk]"); await page.fill("[data-kname]", "Purim"); await page.click("[data-pdone]");
  assert.match(await page.locator(".sheet .err").innerText(), /at least one kind of day/);
  await page.click("[data-pclose]");
  let main = await page.locator("#main").innerText();
  assert.match(main, /Shabbos and Yom Tov[\s\S]*On 3:30 AM · Off 10:15 AM/);
  assert.match(main, /Friday and Erev Yom Tov[\s\S]*On 3:00 AM · Off 45 min after candle lighting/);
  assert.match(main, /Not saved yet/);
  await page.click('[data-pmode="show"]');
  await page.click("[data-psave]");
  await page.waitForSelector("text=Coming 7 days");
  await page.waitForFunction(() => !document.body.innerText.includes("Not saved yet"));
  main = await page.locator("#main").innerText();
  assert.match(main, /Shabbos and Yom Tov\s+On 3:30 AM · Off 10:15 AM/);
  assert.match(main, /Friday and Erev Yom Tov\s+On 3:00 AM · Off \d+:\d\d PM \(45 minutes after candle lighting\)/);
  assert.match(main, /The unit has different times now\. This week uses \d+ of the unit's 16 times/);
  await page.screenshot({ path: path.join(SHOTS, "plan-week.png"), fullPage: true });
  // nothing went to the unit
  const before = await (await page.request.get(`http://127.0.0.1:${port}/api/ahu`, { headers: { "x-remote-user-name": "Tester" } })).json();
  // runs the unit: asked first, then written and read back
  await page.click('[data-pmode="live"]');
  await page.click("[data-psave]");
  await page.waitForFunction(() => /Last (written|checked)/.test(document.body.innerText));
  assert.match(dialogs.pop(), /run the unit\?[\s\S]*replaced/);
  const plan = await (await page.request.get(`http://127.0.0.1:${port}/api/ahu/plan`, { headers: { "x-remote-user-name": "Tester" } })).json();
  assert.equal(plan.last.ok, true);
  const now = await (await page.request.get(`http://127.0.0.1:${port}/api/ahu`, { headers: { "x-remote-user-name": "Tester" } })).json();
  const key = (b) => `${b.hour}:${b.min}:${b.on}:${b.days.join("")}`;
  assert.deepEqual(now.bands.map(key).sort(), plan.week.bands.map(key).sort(), "the unit has the coming week");
  assert.notDeepEqual(now.bands.map(key).sort(), before.bands.map(key).sort());
  const ch = await (await page.request.get(`http://127.0.0.1:${port}/api/ahu/changes`, { headers: { "x-remote-user-name": "Tester" } })).json();
  assert.match(ch.list[0].where, /Week plan/);
  // the settings page says the plan writes the times
  await page.click("[data-back]");
  await page.waitForSelector("text=The week plan writes these every night");
  // the contractor sees the plan but can't change it
  await page.unrouteAll(); await page.route(`http://127.0.0.1:${outPort}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "cf-access-jwt-assertion": token("joe@example.com") } }));
  await page.goto(`http://127.0.0.1:${outPort}/#u1`);
  await page.click('[data-tab="sch"]'); await page.click("[data-plan]");
  await page.waitForSelector("text=Regular week");
  assert.equal(await page.locator("[data-pkind]").count(), 0);
  assert.equal(await page.locator('[data-pmode="off"]').isDisabled(), true);
  const r = await page.request.post(`http://127.0.0.1:${outPort}/api/ahu/plan`, { data: { plan: { mode: "off" } }, headers: { "cf-access-jwt-assertion": token("joe@example.com") } });
  assert.equal(r.status(), 403);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.deepEqual(errors, []);
  await page.close();
});

test("turn on for a while: one drop-down on Now, written to the unit, then back to the schedule", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  const dialogs = []; page.on("dialog", (d) => { dialogs.push(d.message()); d.accept(); });
  const H = { "x-remote-user-name": "Tester" };
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), ...H } }));
  const get = async (p) => (await page.request.get(`http://127.0.0.1:${port}${p}`, { headers: H })).json();
  const key = (b) => `${b.hour}:${b.min}:${b.on}:${b.days.join("")}`;
  // the week plan off and the unit off all day, so the run adds an on whatever time the test runs
  const plan0 = await get("/api/ahu/plan");
  assert.equal((await page.request.post(`http://127.0.0.1:${port}/api/ahu/plan`, { headers: H, data: { plan: { ...plan0.plan, mode: "off" } } })).status(), 200);
  assert.equal((await page.request.post(`http://127.0.0.1:${port}/api/ahu/schedule`, { headers: H, data: { bands: [{ hour: 0, min: 0, on: false, days: [true, true, true, true, true, true, true] }] } })).status(), 200);
  const before = (await get("/api/ahu")).bands.map(key).sort();
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.waitForSelector("[data-run]");
  assert.match(await page.locator("[data-run] option").first().innerText(), /Turn on now, outside the schedule/);
  await page.screenshot({ path: path.join(SHOTS, "hvac-turn-on.png") });
  await page.selectOption("[data-run]", "30");
  await page.waitForFunction(() => /Change or stop/.test(document.querySelector("[data-run] option")?.textContent || ""));
  assert.match(dialogs.pop(), /on now for 30 minutes/);
  const a = await get("/api/ahu");
  assert.equal(a.run.minutes, 30);
  assert.notDeepEqual(a.bands.map(key).sort(), before, "the unit has an extra on and off today");
  assert.ok(a.bands.some((b) => b.on && b.days.filter(Boolean).length === 1), "an on time for today only");
  await page.selectOption("[data-run]", "stop");
  await page.waitForFunction(() => /Turn on now, outside the schedule/.test(document.querySelector("[data-run] option")?.textContent || ""));
  const b = await get("/api/ahu");
  assert.equal(b.run, null);
  const plan = await get("/api/ahu/plan");
  assert.deepEqual(b.bands.map(key).sort(), plan.plan.mode === "live" ? plan.week.bands.map(key).sort() : before, "back to the schedule");
  const ch = await get("/api/ahu/changes");
  assert.match(ch.list.map((c) => c.where).join("|"), /turn on for 30 minutes/);
  // the contractor without settings rights can't
  const r = await page.request.post(`http://127.0.0.1:${outPort}/api/ahu/run`, { data: { minutes: 30 }, headers: { "cf-access-jwt-assertion": token("sam@example.com") } });
  assert.equal(r.status(), 403);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a super admin renames the units; the names show at the top and stay", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.click('[data-tab="set"]');
  await page.click('[data-uname="ahu"]'); await page.fill("#unin", "North side"); await page.click("[data-unsave]");
  await page.click('[data-uname="rtu"]'); await page.fill("#unin", "South side"); await page.click("[data-unsave]");
  await page.goto(`http://127.0.0.1:${port}/hvac`); await page.waitForSelector(".hero2.mini .mtop");
  assert.match((await page.locator(".hero2.mini .mtop b").allInnerTexts()).join("|"), /North side · AHU-2B\|South side · RTU-C1/);
  await page.screenshot({ path: path.join(SHOTS, "hvac-unit-names.png") });
  const r = await page.request.post(`http://127.0.0.1:${outPort}/api/ahu/names`, { data: { ahu: "x" }, headers: { "cf-access-jwt-assertion": token("joe@example.com") } });
  assert.equal(r.status(), 403, "a contractor can't rename");
  assert.deepEqual(errors, []);
  await page.close();
});

test("the readings log downloads as a file (super admin only)", async () => {
  const r = await inside("/api/ahu/log.csv?days=2", "Tester");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-disposition") || "", /attachment; filename="air-handler-readings\.csv"/);
  assert.match(await r.text(), /^time,kind,register,value/);
  assert.equal((await inside("/api/ahu/log.csv", "Gabbai")).status, 403);
});

test("live mode: the Now screen updates every 5 seconds while it's open, and only there", async () => {
  // the live read: super admins inside, contractors on their own address; nobody else
  let r = await (await inside("/api/ahu/live", "Tester")).json();
  assert.equal(r.ok, true); assert.equal(r.supplyAir, 58.5); assert.equal(r.oaDamper, 100);
  assert.equal((await inside("/api/ahu/live", "Gabbai")).status, 403);
  assert.equal((await (await outside("/api/ahu/live", { email: "joe@example.com" })).json()).ok, true);
  // viewers share one read: two asks a moment apart get the same reading
  const [x, y] = await Promise.all([inside("/api/ahu/live", "Tester").then((q) => q.json()), inside("/api/ahu/live", "Tester").then((q) => q.json())]);
  assert.equal(x.at, y.at);

  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  const asks = []; page.on("request", (q) => { if (/api\/ahu\/live/.test(q.url())) asks.push(Date.now()); });
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.waitForSelector(".hero2");
  await page.waitForFunction(() => /Live · read .*Updates every 5 seconds/.test(document.querySelector(".note.live")?.textContent || ""), null, { timeout: 12000 });
  assert.equal(await page.locator(".note.live.on .ldot").isVisible(), true, "the green dot shows it's live");
  const first = await page.locator(".note.live").textContent();
  await page.waitForFunction((t) => document.querySelector(".note.live")?.textContent !== t, first, { timeout: 12000 });
  // a redraw keeps the page where it was: the hero (with its drop-down) isn't replaced when nothing in it changed
  const hero = await page.locator(".hero2").elementHandle();
  await page.waitForTimeout(5500);
  assert.equal(await hero.evaluate((e) => e.isConnected), true, "the parts that didn't change stay as they are");
  await page.locator(".note.live").scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 200)); await page.screenshot({ path: path.join(SHOTS, "hvac-live.png") });
  // the Compressors page is live too
  await page.click('[data-tab="set"]'); await page.click('[data-sub="comp"]');
  await page.waitForFunction(() => /Live · read .*Updates every 5 seconds/.test(document.querySelector(".note.live")?.textContent || "") && /Compressor 1/.test(document.querySelector("#main").textContent), null, { timeout: 12000 });
  const c1 = await page.locator(".note.live").textContent();
  await page.waitForFunction((t) => document.querySelector(".note.live")?.textContent !== t, c1, { timeout: 12000 });
  await page.click("[data-back]");
  // on another page it stops asking
  await page.waitForTimeout(500); const n = asks.length;
  await page.waitForTimeout(6000);
  assert.equal(asks.length, n, "no live reads away from Now");
  assert.deepEqual(errors, []);
  await page.close();
});

test("the 3 tabs; Now shows °F and no dew points; the week plan copies a day and shows the week before saving", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }));
  // start from an empty regular week (other tests leave times on it); put it back at the end
  const H = { "x-remote-user-name": "Tester" };
  const plan0 = (await (await page.request.get(`http://127.0.0.1:${port}/api/ahu/plan`, { headers: H })).json()).plan;
  assert.equal((await page.request.post(`http://127.0.0.1:${port}/api/ahu/plan`, { headers: H, data: { plan: { ...plan0, mode: "off", regular: [[], [], [], [], [], [], []] } } })).status(), 200);
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.waitForSelector(".hero2");
  assert.deepEqual(await page.locator("nav.tabs button span").allInnerTexts(), ["Now", "Schedule", "Settings"]);
  const now = await page.locator("#main").innerText();
  assert.match(now, /Room temperature[\s\S]*Heats below[\s\S]*Cools above[\s\S]*Humidity[\s\S]*Compressor 1 · 74%/);
  assert.match(now, /Room\s+72\.4°F/);
  assert.doesNotMatch(now, /dew point/i);
  // the diagram is last on Now
  assert.ok(await page.evaluate(() => { const h = [...document.querySelectorAll("#main h2")].map((x) => x.textContent); return h[h.length - 1] === "How the air moves"; }));
  // Settings: one list
  await page.click('[data-tab="set"]');
  await page.waitForSelector('[data-sub="hist"]');
  assert.deepEqual(await page.locator("[data-sub] b").allInnerTexts(), ["Set points", "Advanced settings", "Compressors", "Every value", "Stats", "Changes and reports"]);
  // the week plan in 4 steps; copy Sunday to Mon to Thu; the week shows before saving
  await page.click('[data-tab="sch"]'); await page.click("[data-plan]"); await page.waitForSelector(".stephd");
  assert.deepEqual(await page.locator(".stephd b").allInnerTexts(), ["Regular week", "Special days", "Check it", "Turn it on"]);
  await page.click('[data-preg="0"]');
  await page.click("[data-tadd]"); await page.fill('[data-tt="0"]', "03:00"); await page.click('[data-ton="0:1"]');
  await page.click("[data-tadd]"); await page.fill('[data-tt="1"]', "12:00");
  await page.click('[data-pcopyset="0,1,2,3,4"]');
  await page.click("[data-pdone]");
  const main = await page.locator("#main").innerText();
  assert.match(main, /Sunday\s+On 3:00 AM · Off 12:00 PM\s+Monday\s+On 3:00 AM · Off 12:00 PM[\s\S]*Thursday\s+On 3:00 AM · Off 12:00 PM\s+Friday\s+No times: stays as the day before ended/);
  assert.match(main, /Not saved yet/);
  await page.waitForFunction(() => /Coming 7 days[\s\S]*On 3:00 AM · Off 12:00 PM/.test(document.querySelector("#main").innerText), null, { timeout: 5000 });
  assert.match(await page.locator("#main").innerText(), /Special days coming up \(next 60 days\)/);
  await page.click("[data-pundo]");
  assert.equal((await page.request.post(`http://127.0.0.1:${port}/api/ahu/plan`, { headers: H, data: { plan: plan0 } })).status(), 200);
  assert.deepEqual(errors, []);
  await page.close();
});

test("an on or off time by candle lighting from the unit's times goes into the week plan as a draft", async () => {
  const H = { "x-remote-user-name": "Tester" };
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), ...H } }));
  const all = [true, true, true, true, true, true, true], fri = [false, false, false, false, true, false, false];
  assert.equal((await page.request.post(`http://127.0.0.1:${port}/api/ahu/schedule`, { headers: H, data: { bands: [{ hour: 3, min: 0, on: true, days: all }, { hour: 19, min: 0, on: false, days: fri }] } })).status(), 200);
  const plan0 = (await (await page.request.get(`http://127.0.0.1:${port}/api/ahu/plan`, { headers: H })).json()).plan;
  assert.equal((await page.request.post(`http://127.0.0.1:${port}/api/ahu/plan`, { headers: H, data: { plan: { ...plan0, mode: "off", regular: [[], [], [], [], [], [], []] } } })).status(), 200);
  const unit0 = (await (await page.request.get(`http://127.0.0.1:${port}/api/ahu`, { headers: H })).json()).bands;
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.click('[data-tab="sch"]'); await page.waitForSelector("[data-band]");
  await page.locator("[data-band]", { hasText: "Off at 7:00 PM" }).click();
  await page.selectOption("[data-bza]", "candles");
  assert.match(await page.locator(".sheet").innerText(), /only knows clock times[\s\S]*Week plan/);
  await page.fill("[data-bzo]", "45");
  await page.click("[data-bdone]");
  await page.waitForSelector("text=Not saved yet");
  const main = await page.locator("#main").innerText();
  assert.match(main, /Thursday\s+On 3:00 AM\s+Friday\s+On 3:00 AM · Off 45 min after candle lighting\s+Shabbos\s+On 3:00 AM/);
  assert.doesNotMatch(main, /Friday\s+[^\n]*7:00 PM/);
  // nothing went to the unit, and nothing was saved
  assert.deepEqual((await (await page.request.get(`http://127.0.0.1:${port}/api/ahu`, { headers: H })).json()).bands, unit0);
  assert.deepEqual((await (await page.request.get(`http://127.0.0.1:${port}/api/ahu/plan`, { headers: H })).json()).plan.regular, [[], [], [], [], [], [], []]);
  await page.click("[data-pundo]");
  assert.equal((await page.request.post(`http://127.0.0.1:${port}/api/ahu/plan`, { headers: H, data: { plan: plan0 } })).status(), 200);
  assert.deepEqual(errors, []);
  await page.close();
});

test("the contractor welcome email: how to sign in (14 days), what each tab shows, a blind copy to the shul", async () => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => typeof contractorEmail === "function" && typeof S !== "undefined" && S && S.users && S.users.length);
  const m = await page.evaluate(async () => { WEL_EMAIL = await (await fetch("api/email")).json(); const u = S.users.find((x) => x.name === "Joe Contractor"), v = S.users.find((x) => x.name === "Sam Viewer");
    return { joe: welcomeEmail(u, "", "Tester"), sam: welcomeEmail(v, "", "Tester") }; });
  assert.equal(m.joe.subject, "Your access to the mikva HVAC units");
  assert.match(m.joe.text, /Hi Joe,[\s\S]*Open the page: hvac\.example\.org[\s\S]*joe@example\.com[\s\S]*14 days/);
  assert.match(m.joe.text, /Settings: set points and advanced settings\. Every change is written to the unit/);
  assert.match(m.sam.text, /Settings: set points and advanced settings, to see/);
  assert.doesNotMatch(m.joe.text + m.joe.html, /password|Home Assistant|60 days/i);
  assert.match(m.joe.html, /href="https:\/\/hvac\.example\.org"/);
  // sent with a blind copy to the shul's address
  const j = await (await page.request.post(`http://127.0.0.1:${port}/api/email/welcome`, { headers: { "x-remote-user-name": "Tester" }, data: { to: "joe@example.com", subject: m.joe.subject, html: m.joe.html, text: m.joe.text } })).json();
  assert.equal(j.ok, true);
  const sent = mails[mails.length - 1];
  assert.deepEqual(sent.to, ["joe@example.com"]); assert.deepEqual(sent.bcc, ["records@example.org"]);
  // the contractor card has the button
  assert.match(await page.evaluate(() => uHvacCard(S.users.find((x) => x.name === "Joe Contractor"), 2)), /data-uwel="2">Send welcome email/);
  assert.deepEqual(errors, []);
  await page.close();
});

test("Stats (Settings, History): a week of cards, a day hour by hour, 30 days; contractors get them too", async () => {
  // a made up month of readings, worked out by the real report code, in place of the box's log
  const { writeHistory } = require("../fakes/ahu-history.cjs");
  const { buildStats } = createRequire(path.join(APP, "server.js"))("./lib/ahureport.js");
  const hist = fs.mkdtempSync(path.join(os.tmpdir(), "sd-stats-")); writeHistory(hist, { days: 30 });
  // the real endpoint, inside and on the contractor's address
  let r = await inside("/api/ahu/stats?range=day", "Tester"); assert.equal(r.status, 200); assert.equal((await r.json()).days.length, 1);
  r = await outside("/api/ahu/stats?range=week", { email: "joe@example.com" }); assert.equal(r.status, 200); assert.equal((await r.json()).days.length, 7);
  r = await inside("/api/ahu/stats?range=year", "Tester"); assert.equal(r.status, 400);
  for (const [w, h, n] of [[390, 844, "phone"], [1280, 900, "pc"]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    const asked = [];
    await page.route(`http://127.0.0.1:${port}/**`, async (rt) => {
      const u = new URL(rt.request().url());
      if (u.pathname.endsWith("/api/ahu/stats")) { asked.push(u.search); return rt.fulfill({ json: buildStats({ dir: hist, range: u.searchParams.get("range"), date: u.searchParams.get("date") || "", from: u.searchParams.get("from") || "", cmp: u.searchParams.get("cmp") || "" }) }); }
      return rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } });
    });
    await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
    await page.click('[data-tab="set"]');
    assert.match(await page.locator('[data-sub="stats"]').innerText(), /Stats/);
    await page.click('[data-sub="stats"]');
    await page.waitForSelector("#main:not(.stwait) #stR");
    // the week: 4 cards, 7 days of columns, totals in the legend
    let t = await page.locator("#main").innerText();
    for (const x of ["Room temperature", "Humidity", "Running time by day", "Compressor hours by day", "a day on average", "Cooling", "Drying", "Fan only", "Compressor 1", "Between the set points, 65° to 73°"]) assert.ok(t.includes(x), x);
    assert.equal(await page.locator("#stR .hit").count(), 7);
    assert.equal(await page.locator("#stC .hit").count(), 7);
    // the same tiles and on and off times as a day, over the week; each day listed, and a tap opens it
    for (const x of ["Ran", "a day on average", "Humidity", "Heating", "On and off times", "average speed", "under 5 minutes", "than the week before", "Compare with"]) assert.ok(t.includes(x), x);
    assert.match(t, /Ran\s*[\dhm ]+\s*[\dhm ]+ a day on average\s*([\dhm ]+ (more|less) than the week before|Same as the week before)/);
    assert.equal(await page.locator(".stc .hd").count(), 0, "no big numbers on the graphs: the tiles have them");
    assert.match(t, /Compressor 1\s*Started \d+ times, about \d+ a day, longest [\dhm ]+/);
    await page.locator("details.strun", { hasText: "Compressor 1" }).locator("summary").click();
    assert.equal(await page.locator("details.strun[open] .stday").count(), 7);
    await page.locator("details.strun").first().evaluate((e) => { e.open = false; });
    await page.locator("details.strun[open]").evaluate((e) => { e.open = false; });
    // pointing at a graph shows the time and the numbers
    if (n === "pc") {
      await page.locator("#stT").scrollIntoViewIfNeeded();
      const b = await page.locator("#stT").boundingBox(); await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.4);
      await page.waitForSelector(".sttip", { state: "visible" });
      assert.match(await page.locator(".sttip").innerText(), /Room \d+\.\d°F · Outside \d+\.\d°F/);
      await page.locator("#stR").scrollIntoViewIfNeeded();
      const c = await page.locator("#stR .hit").nth(2).boundingBox(); await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
      assert.match(await page.locator(".sttip").innerText(), /Cooling .*\n?.*Heating/s);
    }
    await page.screenshot({ path: path.join(SHOTS, `hvac-stats-week-${n}.png`), fullPage: true });
    // tap a day: that day, hour by hour
    const day = await page.locator("#stR .hit").nth(5).getAttribute("data-day");
    await page.locator("#stR .hit").nth(5).click();
    await page.waitForSelector("#stT .hit");
    if (n === "pc") {   // the speed graph has numbers when you point at it
      await page.locator("#stS").scrollIntoViewIfNeeded();
      const b = await page.locator("#stS").boundingBox(); await page.mouse.move(b.x + b.width * 0.85, b.y + b.height * 0.5);
      await page.waitForSelector(".sttip", { state: "visible" });
      assert.match(await page.locator(".sttip").innerText(), /Compressor 1 (\d+%|Off)\s*Compressor 2 (\d+%|Off)/);
    }
    t = await page.locator("#main").innerText();
    const long = new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
    assert.ok(t.includes(long), "the day's name: " + long);
    for (const x of ["Ran", "What it was doing", "Compressor speed", "0% is off, 100% is full speed", "Supply air (out of the unit)", "Set points", "Off", "Humidity", "Heating", "On and off times", "Didn't heat", "average speed"]) assert.ok(t.includes(x), x);
    // each part: total, starts, longest; tap for every run
    assert.match(t, /Compressor 1\s*Started \d+ times, longest [\dhm ]+\s*[\dhm ]+/);
    await page.locator("details.strun", { hasText: "Compressor 1" }).locator("summary").click();
    const runs = await page.locator("details.strun[open] .stlist div").allInnerTexts();
    assert.ok(runs.length > 1 && runs.every((x) => /^\d{1,2}:\d\d [AP]M to \d{1,2}:\d\d [AP]M\s+[\dhm ]+$/.test(x.trim())), runs.join(" | "));
    assert.equal(await page.locator('[data-strange="day"].on').count(), 1);
    await page.screenshot({ path: path.join(SHOTS, `hvac-stats-day-${n}.png`), fullPage: true });
    // the day before, and no going past today
    await page.click('[data-stday="-1"]'); await page.waitForSelector("#main:not(.stwait) #stT");
    assert.ok(asked.at(-1).includes("date=" + new Date(Date.parse(day + "T12:00:00Z") - 864e5).toISOString().slice(0, 10)), asked.at(-1));
    // 30 days
    // switching keeps the page where it was (no jump to the top)
    await page.evaluate(() => scrollTo(0, 150)); const y0 = await page.evaluate(() => scrollY);
    assert.ok(y0 > 100);
    await page.locator('[data-strange="month"]').dispatchEvent("click"); await page.waitForSelector("#main:not(.stwait) #stR");
    assert.ok(Math.abs((await page.evaluate(() => scrollY)) - y0) < 3, "stays where it was");
    assert.equal(await page.locator("#stR .hit").count(), 30);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), w);
    // custom: 90 days to start, ‹ moves back the same length, From and To pick any days
    await page.click('[data-strange="custom"]'); await page.waitForSelector("#main:not(.stwait) #stR");
    assert.equal(await page.locator("#stR .hit").count(), 90);
    assert.ok(asked.at(-1).includes("range=custom"), asked.at(-1));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), w);
    const f10 = new Date(Date.parse(day + "T12:00:00Z") - 9 * 864e5).toISOString().slice(0, 10);
    await page.fill("#stfrom", f10); await page.locator("#stfrom").dispatchEvent("change"); await page.waitForSelector("#main:not(.stwait) #stR");
    await page.fill("#stto", day); await page.locator("#stto").dispatchEvent("change"); await page.waitForSelector("#main:not(.stwait) #stR");
    assert.ok(asked.at(-1).includes(`range=custom&date=${day}&from=${f10}`), asked.at(-1));
    assert.equal(await page.locator("#stR .hit").count(), 10);
    assert.match(await page.locator("#main").innerText(), /than the 10 days before|Same as the 10 days before/);
    await page.click('[data-stday="-1"]'); await page.waitForFunction(() => /No readings for these days|Ran/.test(document.querySelector("#main").innerText) && !/Loading/.test(document.querySelector("#main").innerText));
    const back = new URL("http://x/" + asked.at(-1)).searchParams.get("date");
    assert.equal((Date.parse(day) - Date.parse(back)) / 864e5, 10, asked.at(-1));
    assert.ok(asked.at(-1).includes("&from=" + new Date(Date.parse(back + "T12:00:00Z") - 9 * 864e5).toISOString().slice(0, 10)), asked.at(-1));
    assert.match(await page.locator("#main").innerText(), /No readings for these days|Ran/);
    await page.click('[data-strange="week"]'); await page.waitForSelector("#main:not(.stwait) #stdate");
    await page.fill("#stdate", day); await page.locator("#stdate").dispatchEvent("change"); await page.waitForSelector("#main:not(.stwait) #stR");
    assert.ok(asked.at(-1).includes("range=week&date=" + day), asked.at(-1));
    await page.selectOption("#stcmpsel", "pick"); await page.waitForSelector("#main:not(.stwait) #stcmp");
    const before = new Date(Date.parse(day + "T12:00:00Z") - 7 * 864e5).toISOString().slice(0, 10);
    await page.fill("#stcmp", before); await page.locator("#stcmp").dispatchEvent("change"); await page.waitForSelector("#main:not(.stwait) #stR");
    assert.ok(asked.at(-1).includes("&cmp=" + before), asked.at(-1));
    const pd = (x) => new Date(x + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    assert.ok((await page.locator("#main").innerText()).includes(`${pd(new Date(Date.parse(before + "T12:00:00Z") - 6 * 864e5).toISOString().slice(0, 10))} to ${pd(before)}`));
    await page.fill("#stcmp", "2025-12-20"); await page.locator("#stcmp").dispatchEvent("change"); await page.waitForSelector("#main:not(.stwait) #stR");
    assert.match(await page.locator("#main").innerText(), /No readings to compare with for those days/);
    assert.deepEqual(errors, []);
    await page.close();
  }
  fs.rmSync(hist, { recursive: true, force: true });
});

test("Stats with no readings yet says so; the day after today can't be picked", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => /\/api\/ahu\/stats/.test(rt.request().url())
    ? rt.fulfill({ json: { range: "day", from: "2026-12-13", to: "2026-12-13", today: "2026-12-13", slot: 300000, days: [{ date: "2026-12-13", readings: 0, hours: {} }], rows: [] } })
    : rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.click('[data-tab="set"]'); await page.click('[data-sub="stats"]');
  await page.click('[data-strange="day"]');
  await page.waitForFunction(() => /No readings for this day/.test(document.querySelector("#main").innerText));
  assert.equal(await page.locator('[data-stday="1"]').isDisabled(), true);
  assert.deepEqual(errors, []);
  await page.close();
});

test("super admin tools on the page: set the unit's clock, the automatic fix, mark, name a value, the readings log", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  let set = false, auto = null;
  await page.route(`http://127.0.0.1:${port}/**`, async (rt) => {
    const u = rt.request().url(), h = { ...rt.request().headers(), "x-remote-user-name": "Tester" };
    if (/\/api\/ahu\/clock$/.test(u)) { set = true; return rt.fulfill({ json: { ok: true } }); }
    if (/\/api\/ahu\/clockauto$/.test(u)) { auto = JSON.parse(rt.request().postData()).on; return rt.fulfill({ json: { ok: true } }); }
    if (/\/api\/ahu$/.test(u)) { const r = await rt.fetch({ headers: h }); const j = await r.json(); j.clockOff = set ? 0 : 360; j.clockFix = { auto: !!auto, test: set ? { at: Date.now(), ok: true } : null }; return rt.fulfill({ response: r, json: j }); }
    return rt.continue({ headers: h });
  });
  page.on("dialog", (d) => d.accept());
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.click('[data-tab="sch"]');
  await page.waitForSelector("[data-ckset]");
  assert.match(await page.locator("#main").innerText(), /6 h ahead/);
  assert.equal(await page.locator("[data-ckauto]").isDisabled(), true, "no automatic fix before Set unit clock now worked once");
  await page.click("[data-ckset]");
  await page.waitForFunction(() => document.querySelector("[data-ckauto]") && !document.querySelector("[data-ckauto]").disabled);
  assert.equal(set, true);
  await page.check("[data-ckauto]");
  await page.waitForFunction(() => /set right by itself/.test(document.querySelector(".toast")?.innerText || ""));
  assert.equal(auto, true);
  // Every value: mark, see what moved, name one, download the log
  await page.click('[data-tab="set"]'); await page.click('[data-sub="values"]');
  await page.waitForSelector("[data-vmark]");
  await page.click("[data-vmark]");
  await page.waitForFunction(() => /Moved since the mark/.test(document.querySelector("[data-vf]").innerText));
  assert.equal(await page.locator("[data-vf]").inputValue(), "mark");
  await page.selectOption("[data-vf]", "all");
  const key = await page.locator("[data-vname]").first().getAttribute("data-vname");
  await page.locator("[data-vname]").first().click();
  await page.fill("#vnin", "A test name"); await page.check("#vnok"); await page.click("[data-vnsave]");
  await page.waitForFunction((k) => /A test name\s*Checked/.test(document.querySelector(`[data-vname="${k}"]`)?.innerText || ""), key);
  assert.equal(await page.locator("[data-vcsv]").getAttribute("href"), "api/ahu/log.csv?days=30");
  await page.click("[data-vclear]");
  await page.waitForFunction(() => !document.querySelector("[data-vclear]"));
  // put the name back as it was
  await inside("/api/ahu/label", "Tester", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ k: key[0], a: +key.slice(1), name: "", ok: false }) });
  // contractors get none of these
  for (const p of ["/api/ahu/clock", "/api/ahu/mark", "/api/ahu/label"]) assert.notEqual((await outside(p, { email: "joe@example.com", method: "POST", body: {} })).status, 200, p);
  assert.deepEqual(errors, []);
  await page.close();
});

test("the second unit (gas unit): its own readings, settings, clock, times and turn on", async () => {
  // the server: reads work, every write is refused before it reaches the unit
  let r = await (await inside("/api/ahu?u=2", "Tester")).json();
  assert.equal(r.ok, true); assert.equal(r.canRun, true, "a super admin can turn it on now"); assert.equal(r.readOnly, true);
  const s = await (await inside("/api/ahu/settings?u=2", "Tester")).json();
  assert.equal(s.write, true, "0.7.40: its settings can be changed"); assert.ok(s.list.length);
  // 0.7.38: its report download lists its settings now, like the first unit's
  await inside("/api/ahu/values?u=2", "Tester");
  const rc = await (await inside("/api/ahu/report.csv?u=2&from=2026-12-01&to=2026-12-01", "Tester")).text();
  assert.match(rc, /\nSettings now \(read [^)]+\)\nSetting,Value,Name on the unit's screen\n[\s\S]*Free cooling: outside colder by,/);
  for (const p of ["/api/ahu/schedule", "/api/ahu/setpoint", "/api/ahu/plan", "/api/ahu/mark", "/api/ahu/label"]) {
    const x = await inside(p + "?u=2", "Tester", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(x.status, 403, p);
  }
  const rn = await inside("/api/ahu/run?u=2", "Tester", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(rn.status, 400, "turn on is allowed, but needs 15 minutes to 12 hours");
  // 0.7.40: its settings are changed like the first unit's: checked, written, read back, and kept in its own Changes
  const h0 = s.list.find((x) => x.key === "humidity").value, h1 = h0 === 50 ? 51 : 50;
  let c = await outside("/api/ahu/setting?u=2", { email: "joe@example.com", method: "POST", body: { key: "humidity", value: h1 } });
  assert.equal(c.status, 200); assert.equal((await c.json()).after, h1);
  assert.equal((await (await outside("/api/ahu/settings?u=2", { email: "joe@example.com" })).json()).list.find((x) => x.key === "humidity").value, h1);
  c = await outside("/api/ahu/setting?u=2", { email: "joe@example.com", method: "POST", body: { key: "humidity", value: 90 } });
  assert.equal(c.status, 400, "outside its limits");
  c = await outside("/api/ahu/setting?u=2", { email: "sam@example.com", method: "POST", body: { key: "humidity", value: 55 } });
  assert.equal(c.status, 403, "a contractor without changes can't");
  const ch2 = await (await outside("/api/ahu/changes?u=2", { email: "joe@example.com" })).json();
  assert.deepEqual(ch2.list.map((x) => [x.name, x.toText, x.by, x.where]), [["Room humidity", h1 + "%", "Joe Contractor", "Contractor page"]]);
  assert.ok(!(await (await outside("/api/ahu/changes", { email: "joe@example.com" })).json()).list.some((x) => x.name === "Room humidity" && x.toText === h1 + "%"), "kept apart from the first unit's changes");
  await inside("/api/ahu/setting?u=2", "Tester", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "humidity", value: h0 }) });
  for (const p of ["/api/ahu/follow", "/api/ahu/clock"]) assert.equal((await outside(p + "?u=2", { email: "joe@example.com", method: "POST", body: { on: true } })).status, 403, p);
  // same times as the first unit: off until turned on, then the first unit's times are copied (a turn on run is not)
  assert.equal(r.follow, false);
  const post = (p, body) => inside(p, "Tester", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json());
  const days = [1, 1, 1, 1, 1, 0, 1].map(Boolean);
  const w = await post("/api/ahu/schedule", { bands: [{ hour: 5, min: 30, on: true, days }, { hour: 21, min: 15, on: false, days }] });
  assert.equal(w.ok, true, JSON.stringify(w));
  const f = await post("/api/ahu/follow?u=2", { on: true });
  assert.equal(f.ok, true, JSON.stringify(f)); assert.equal(f.follow, true);
  const two = await (await inside("/api/ahu?u=2", "Tester")).json();
  // the week plan's week when the plan runs the unit, else the first unit's own times
  const pl = await (await inside("/api/ahu/plan", "Tester")).json();
  const want = pl.plan.mode === "live" ? pl.week.bands.map((x) => [x.hour, x.min, x.on]) : [[5, 30, true], [21, 15, false]];
  const key = (l) => l.map((x) => x.join(":")).sort();
  assert.deepEqual(key(two.bands.map((x) => [x.hour, x.min, x.on])), key(want));
  assert.equal((await post("/api/ahu/follow?u=2", { on: false })).follow, false);
  // the page: switch to it, a read only note, no controls that write, and back to the first unit
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route(`http://127.0.0.1:${port}/**`, (rt) => rt.continue({ headers: { ...rt.request().headers(), "x-remote-user-name": "Tester" } }));
  await page.goto(`http://127.0.0.1:${port}/hvac#u1`);
  await page.waitForSelector(".hero2");
  assert.equal(await page.locator(".u2note").count(), 0);
  // the first unit's cooling coil fills blue by its compressor demand (the fake's 74.4%: 68 of 92)
  assert.equal(await page.locator('.flow rect[fill="#3aa0e8"]').first().getAttribute("height"), "68");
  // 0.7.36: with two units the page opens on both: a card each, the other readings side by side, each drawing,
  // no tabs; tapping a card opens that unit's own pages, and "Both units" goes back
  await page.goto(`http://127.0.0.1:${port}/hvac`);
  await page.waitForSelector(".cmp");
  assert.equal(await page.locator(".hero2.mini").count(), 2);
  assert.equal(await page.locator("[data-run]").count(), 2, "a turn on for each unit");
  assert.equal(await page.locator(".cmp .cr").count(), 8, "a heading row and 7 readings side by side");
  assert.equal(await page.locator(".flow").count(), 2, "both drawings");
  assert.equal(await page.locator(".hero2.mini .mwarn", { hasText: "schedule is turned off" }).count(), 1, "only the gas unit's card says its schedule is off");
  assert.ok(await page.locator("#tabs").isHidden() && await page.locator("#units").isHidden());
  await page.click('[data-jump="2"] .ht');
  await page.waitForSelector(".hero2:not(.mini)");
  assert.equal(await page.locator(".u2note").count(), 0, "no read only note: only when it follows the first unit's times");
  assert.ok(await page.locator("#tabs").isVisible());
  assert.match(await page.locator(".uhere").innerText(), /RTU-C1/);
  assert.equal(await page.locator("[data-run]").count(), 1, "a super admin can turn the gas unit on now");
  assert.equal(await page.locator(".flow .nax").count(), 0, "the gas unit has a roof exhaust: nothing grayed out");
  assert.equal(await page.locator('.flow rect[fill="#3aa0e8"]').first().getAttribute("height"), "68", "the gas unit's coil fills too (checked on its Circuit screen Dec 15)");
  await page.click('[data-tab="sch"]'); await page.waitForSelector("text=On and off times");
  assert.equal(await page.locator("[data-band], [data-addband], [data-plan]").count(), 0, "its times are shown, not changed by hand");
  assert.equal(await page.locator(".schoff").count(), 1, "the gas unit's Schedule Enable is off: the Schedule tab says so");
  assert.equal(await page.locator("[data-follow]").count(), 1, "the switch to follow the first unit");
  assert.equal(await page.locator("[data-ckset]").count(), 1, "a super admin can set its clock");
  await page.click('[data-tab="set"]'); await page.click('[data-sub="sp"]'); await page.waitForSelector('[data-edit="humidity"]');
  assert.equal(await page.locator("text=You can see the settings but not change them").count(), 0, "a super admin can change the gas unit's settings");
  await page.click('[data-edit="humidity"]'); await page.waitForSelector("[data-save]");
  await page.click("[data-close]"); await page.click("[data-back]");
  // Every value: a number finds the values that start with it, to match what the unit's screen shows
  await page.click('[data-sub="values"]'); await page.waitForSelector("[data-vq]"); await page.waitForSelector(".card .row .v");
  const vals = await page.$$eval(".card .row .v", (e) => e.map((x) => x.textContent));
  const pick = vals.find((v) => /^\d+(\.\d)?$/.test(v) && +v >= 10) || vals[0];
  await page.fill("[data-vq]", pick.split(".")[0]);
  const hits = await page.$$eval(".card .row .v", (e) => e.map((x) => x.textContent));
  assert.ok(hits.includes(pick) && hits.length < vals.length, "the value is found and the list narrows: " + hits.join(","));
  await page.click("[data-back]");
  await page.click("[data-home]"); await page.waitForSelector(".cmp");
  await page.click('[data-jump="1"] .ht'); await page.waitForSelector(".hero2:not(.mini)");
  await page.click('[data-tab="sch"]'); await page.waitForSelector("[data-plan], [data-uname]");
  assert.equal(await page.locator(".u2note").count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});
