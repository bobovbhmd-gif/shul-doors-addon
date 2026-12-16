// 0.7.2: the air handler's settings (limits, order, read back), the compressors, who changed what
// (and changes made at the unit), the report from the readings log, and the contractor's sign-in check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { req } from "../helpers.mjs";
const { createAhu, SETTINGS, CIRCUIT, showVal } = req("./lib/ahu.js");
const { createAhuChanges } = req("./lib/ahuchg.js");
const { buildReport, buildStats, reportCsv } = req("./lib/ahureport.js");
const { createCfAccess } = req("./lib/cfaccess.js");
const time = req("./lib/time.js");
const fake = fileURLToPath(new URL("../fakes/ahu-device.cjs", import.meta.url));

async function withUnit(fn, ...args) {
  const port = 15000 + Math.floor(Math.random() * 400);
  const p = spawn(process.execPath, [fake, String(port), ...args]);
  await new Promise((r) => p.stdout.once("data", r));
  try { return await fn(port); } finally { p.kill(); }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ahusite-"));

test("every setting has a register, a name, limits or choices, and temperatures come first", () => {
  const regs = new Set();
  for (const x of SETTINGS) {
    assert.ok(x.key && x.name && x.unit && x.reg, x.key);
    assert.ok(!regs.has(x.reg), "two settings on one register: " + x.reg); regs.add(x.reg);
    if (x.f === "c") assert.ok(Object.keys(x.choices).length >= 2); else assert.ok(x.min < x.max && x.step > 0, x.key);
    assert.equal(!!x.adv, x.f !== "t" && x.key !== "humidity", `${x.key}: only temperatures and humidity are up front`);
  }
  // proven on the unit (Dec 12): a change from Shul Manager, or each Set Points value lowered by 1 at the unit
  assert.equal(SETTINGS.filter((x) => x.sure).map((x) => x.reg).join(), "485,486,483,484,504,503,698,577,482,478,477,487,488,490,489,982,480,578,580,582,627,628,629,633,634,635,626,950,963");
});

test("reads every setting from the unit, with the right scale", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    const v = Object.fromEntries((await a.readSettings()).map((x) => [x.key, x.value]));
    assert.equal(v.raClg, 73); assert.equal(v.raHtg, 65); assert.equal(v.roomClg, 69.8); assert.equal(v.htgMode, 60);
    assert.equal(v.saClg, 58); assert.equal(v.saHtg, 65); assert.equal(v.humidity, 55); assert.equal(v.reheat, 68); assert.equal(v.evapOut, 54);
    assert.equal(v.clgRstMin, 55); assert.equal(v.clgRstMax, 68); assert.equal(v.htgRstMin, 72); assert.equal(v.htgRstMax, 85);
    assert.equal(v.mode, 2); assert.equal(v.saFan, 90); assert.equal(v.oaMin, 20); assert.equal(v.raPos, 95);
    assert.equal(v.econ, 5); assert.equal(v.alarmDelay, 25); assert.equal(v.fanDelay, 90); assert.equal(v.backup, 23);
  });
});

test("changes a setting, reads it back, and keeps it in its limits and in order", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    let r = await a.setSetting("saFan", 85);
    assert.deepEqual([r.ok, r.before, r.after], [true, 90, 85]);
    r = await a.setSetting("fanDelay", 120);
    assert.deepEqual([r.ok, r.after], [true, 120]);
    r = await a.setSetting("mode", 1);
    assert.deepEqual([r.ok, r.after], [true, 1]);
    r = await a.setSetting("humidity", 50);
    assert.deepEqual([r.ok, r.before, r.after], [true, 55, 50]);
    r = await a.setSetting("saClg", 57.5);
    assert.deepEqual([r.ok, r.before, r.after], [true, 58, 57.5]);
    await assert.rejects(a.setSetting("dehMode", 51), /Unknown setting/);   // locked on the unit: not offered
    await assert.rejects(a.setSetting("humidity", 80), /from 30% to 70%/);
    r = await a.setSetting("clgMode", 56.5);
    assert.deepEqual([r.ok, r.after], [true, 56.5]);
    await assert.rejects(a.setSetting("saFan", 110), /from 30% to 100%/);
    await assert.rejects(a.setSetting("mode", 5), /Heat only, Cool only, Auto/);
    await assert.rejects(a.setSetting("oaPos", 10), /can't be below fresh air damper, lowest \(20%\)/);
    await assert.rejects(a.setSetting("raHtg", 72), /at least 2° below room cooling \(73\.0°\)/);
    await assert.rejects(a.setSetting("clgRstMin", 70), /can't be above cooling supply, highest \(68\.0°\)/);
    r = await a.setSetting("clgRstMin", 54);
    assert.deepEqual([r.ok, r.before, r.after], [true, 55, 54]);
    await assert.rejects(a.setSetting("saFanMax", 80), /can't be below supply fan speed \(85%\)/);
    await assert.rejects(a.setSetting("nope", 1), /Unknown setting/);
    const v = Object.fromEntries((await a.readSettings()).map((x) => [x.key, x.value]));
    assert.equal(v.oaPos, 20); assert.equal(v.raHtg, 65);   // nothing written when refused
  });
});

test("a setting the unit refuses, or takes without changing, is said plainly", async () => {
  await withUnit(async (port) => {
    await assert.rejects(createAhu({ host: "127.0.0.1", port }).setSetting("saFan", 80), /refused the new supply fan speed \(Modbus error 2\)/);
  }, "", "", "nowrite");
  await withUnit(async (port) => {
    const r = await createAhu({ host: "127.0.0.1", port }).setSetting("saFan", 80);
    assert.equal(r.ok, false); assert.match(r.error, /still shows 90%/);
  }, "", "", "ignore");
});

test("live mode reads only the values that move and both compressors, the same as the full read, in five small reads", async () => {
  await withUnit(async (port) => {
    let reads = 0;
    const a = createAhu({ host: "127.0.0.1", port }), full = await a.read();
    const counted = createAhu({ host: "127.0.0.1", port, makeClient: (o) => { const c = a._modbus(o); return { ...c, readHolding: (s, n) => { reads++; return c.readHolding(s, n); } }; } });
    const live = await counted.readLive();
    assert.equal(reads, 5);
    assert.deepEqual(live.circuits, full.circuits, "both compressors");
    for (const k of ["supplyAir", "returnAir", "outside", "afterCoil", "roomRH", "roomDew", "outsideRH", "outsideDew", "roomTarget", "roomHeatTarget", "status", "statusText", "fan", "raDamper", "oaDamper"]) assert.deepEqual(live[k], full[k], k);
    assert.deepEqual([live.supplyAir, live.returnAir, live.fan, live.oaDamper, live.raDamper, live.statusText], [58.5, 72.4, 90, 100, 60.3, full.statusText]);
    assert.equal(live.bands, undefined, "no schedule or clock in the live read");
  });
});

test("reads both compressors: pressures, temperatures, speed", async () => {
  await withUnit(async (port) => {
    const r = await createAhu({ host: "127.0.0.1", port }).read();
    const [c1, c2] = r.circuits;
    assert.equal(c1.suctionPsi, 101); assert.equal(c1.dischargePsi, 310); assert.equal(c1.suctionTemp, 40.4); assert.equal(c1.dischargeTemp, 86.8);
    assert.equal(c1.superheat, 8.2); assert.equal(c1.condensingTemp, 98.1); assert.equal(c1.speed, 74.4); assert.equal(c1.eev, 47.9); assert.equal(c1.condFan, 19);
    assert.equal(c1.running, true); assert.equal(c2.running, false); assert.equal(c2.suctionPsi, 130.6);
    assert.equal(r.oaDamper, 100); assert.equal(r.raDamper, 60.3);
  });
  assert.equal(CIRCUIT.length, 13);
});

test("the change log: who changed what, not counted twice, and changes made at the unit", () => {
  const d = tmp(), C = createAhuChanges({ file: path.join(d, "c.jsonl") });
  C.wrote({ key: "raClg", before: 73, after: 72.5, ok: true, by: "Joe", where: "Contractor page" });
  // the next reading sees Shul Manager's own change: not a change at the unit
  assert.deepEqual(C.detect({ 485: 730, 578: 900 }, { 485: 725, 578: 900 }), []);
  // someone turns the fan down at the unit's screen
  const f = C.detect({ 485: 725, 578: 900 }, { 485: 725, 578: 800 });
  assert.equal(f.length, 1); assert.equal(f[0].where, "At the unit"); assert.equal(f[0].fromText, "90%"); assert.equal(f[0].toText, "80%");
  // a refused change that changed nothing isn't a change
  assert.equal(C.wrote({ key: "saFan", before: 80, after: 80, ok: false, by: "Joe", where: "Contractor page", error: "refused" }), null);
  // readings with no setting changes, or a missing reading, find nothing
  assert.deepEqual(C.detect(null, { 485: 725 }), []);
  assert.deepEqual(C.detect({ 100: 1 }, { 100: 2 }), []);
  const l = C.list(30);
  assert.deepEqual(l.map((x) => [x.name, x.fromText, x.toText, x.by, x.where]), [["Supply fan speed", "90%", "80%", "", "At the unit"], ["Room cooling", "73.0°", "72.5°", "Joe", "Contractor page"]]);
  // a change at the unit back to what Shul Manager wrote much later is still counted
  const g = C.detect({ 485: 700 }, { 485: 725 }, Date.now() + 20 * 60e3);
  assert.equal(g.length, 1);
  assert.equal(showVal(SETTINGS.find((x) => x.key === "mode"), 2), "Auto");
});

test("the change log: a change is still found when a reading in between missed that part of the unit, or after a restart", () => {
  const d = tmp(), file = path.join(d, "c.jsonl");
  let C = createAhuChanges({ file });
  assert.deepEqual(C.detect(null, { 578: 900, 634: 950 }), []);              // first reading: nothing to compare yet
  assert.equal(C.detect({ 578: 900, 634: 950 }, { 578: 850, 634: 650 }).length, 2);   // changed at the unit
  assert.deepEqual(C.detect({ 578: 850, 634: 650 }, {}), []);               // that part didn't answer
  const back = C.detect({}, { 578: 900, 634: 950 });                         // put back: still found
  assert.deepEqual(back.map((x) => [x.name, x.fromText, x.toText]), [["Supply fan speed", "85%", "90%"], ["Return air damper", "65%", "95%"]]);
  // a restart: the last known values come from disk
  C = createAhuChanges({ file });
  const r = C.detect(null, { 578: 800, 634: 950 });
  assert.deepEqual(r.map((x) => [x.name, x.fromText, x.toText]), [["Supply fan speed", "90%", "80%"]]);
  // a setting seen for the first time (newly added to Shul Manager) isn't a change
  assert.deepEqual(C.detect({ 578: 800 }, { 578: 800, 485: 730 }), []);
});

// a made up day: the unit on 6:00 to 9:00 cooling, a reading every 2 minutes from 5:00 to 10:00
function writeDay(dir, date, { gapFrom, clockJumpAt } = {}) {
  const lines = [];
  for (let m = 5 * 60; m <= 10 * 60; m += 2) {
    if (gapFrom && m >= gapFrom && m < gapFrom + 60) continue;
    const t = time.localToUtc(date, m), on = m >= 6 * 60 && m < 9 * 60, p = time.parts(t + (clockJumpAt && m >= clockJumpAt ? 6 * 3600e3 : 0));
    const h = { 417: on ? 720 : 760, 434: 300, 100: on ? 560 : 700, 442: 400, 446: 600, 481: on ? 3 : 5, 596: on ? 900 : 0, 485: 730, 486: 650, 1007: on ? 744 : 0, 1003: 1010, 1002: on ? 3100 : 1200, 670: p.y, 671: p.m, 672: p.d, 673: p.h, 674: p.mi, 675: p.s };
    lines.push(JSON.stringify(lines.length ? { t, h } : { t, full: true, h, i: {}, c: {}, d: {} }));
  }
  fs.writeFileSync(path.join(dir, `${date}.jsonl`), lines.join("\n") + "\n");
}

test("the report: each day's summary, the readings every 15 minutes, the changes", () => {
  const d = tmp();
  writeDay(d, "2026-12-01"); writeDay(d, "2026-12-02", { gapFrom: 7 * 60, clockJumpAt: 8 * 60 });
  const changes = [{ at: time.localToUtc("2026-12-02", 7 * 60), name: "Room cooling", fromText: "73.0°", toText: "72.5°", by: "Joe", where: "Contractor page" },
    { at: time.localToUtc("2026-11-20", 60), name: "Old", fromText: "1", toText: "2", by: "", where: "At the unit" }];
  const r = buildReport({ dir: d, from: "2026-12-01", to: "2026-12-02", changes, now: time.localToUtc("2026-12-05", 0) });
  const [a, b] = r.days;
  assert.equal(a.hours.on, 3); assert.equal(a.hours.cooling, 3); assert.equal(a.hours.c1, 3); assert.equal(a.hours.heating, 0);
  assert.deepEqual(a.onOff.map((x) => [time.localMinute(x.t), x.on]), [[360, true], [540, false]]);
  assert.equal(a.startedOn, false);
  assert.deepEqual([a.room.min, a.room.max], [72, 76]);
  assert.equal(a.covered, 5.1);              // the last reading counts its 5 minutes
  assert.equal(b.hours.on, 2.1);                  // the hour with no readings isn't counted (the reading before it counts 5 minutes)
  assert.equal(b.covered, 4.1);
  assert.deepEqual(b.clock.map((x) => [time.localMinute(x.t), x.off]), [[480, 360]]);
  // 15 minute rows: 5:00 to 10:00 is 21 a day, minus 7:15, 7:30 and 7:45 (7:00 still has the 6:58 reading)
  assert.equal(r.rows.filter((x) => time.localDate(x.t) === "2026-12-01").length, 21);
  assert.equal(r.rows.filter((x) => time.localDate(x.t) === "2026-12-02").length, 18);
  const row = r.rows.find((x) => time.localMinute(x.t) === 6 * 60 + 15);
  assert.deepEqual([row.room, row.statusText, row.fan, row.c1.suction, row.c1.discharge], [72, "Cooling", 90, 101, 310]);
  assert.deepEqual(r.changes.map((x) => x.name), ["Room cooling"]);   // only the changes in these days
  const csv = reportCsv(r);
  assert.match(csv.split("\n")[0], /^Time,Room °F,Room humidity %,Supply air °F/);
  assert.match(csv, /\nChanges\nTime,Setting,From,To,By,Where\n/);
  assert.match(csv, /,Room cooling,73\.0°,72\.5°,Joe,Contractor page/);
  assert.doesNotMatch(csv, /Settings now/);   // no reading yet: no list
  const sc = reportCsv({ ...r, settings: { at: r.rows[0].t, list: [{ name: "Heat or cool", value: "Auto", unit: "HeatCoolSwitch" }, { name: "Room cooling", value: "73.0°", unit: "RA Clg StPt" }] } });
  assert.match(sc, /\nSettings now \(read [^)]+\)\nSetting,Value,Name on the unit's screen\nHeat or cool,Auto,HeatCoolSwitch\nRoom cooling,73\.0°,RA Clg StPt\n$/);
  assert.throws(() => buildReport({ dir: d, from: "2026-12-03", to: "2026-12-01" }), /first day is after/);
  assert.throws(() => buildReport({ dir: d, from: "2026-10-01", to: "2026-12-01", now: time.localToUtc("2026-12-05", 0) }), /at most 31 days/);
  assert.throws(() => buildReport({ dir: d, from: "x", to: "2026-12-01" }), /Pick the dates/);
  // 0.7.39: slot 0 (the download for a day or two) gives every reading as taken: 151 a day, 121 with the hour gap
  const all = buildReport({ dir: d, from: "2026-12-01", to: "2026-12-02", now: time.localToUtc("2026-12-05", 0), slot: 0 });
  assert.equal(all.rows.filter((x) => time.localDate(x.t) === "2026-12-01").length, 151);
  assert.equal(all.rows.filter((x) => time.localDate(x.t) === "2026-12-02").length, 121);
  assert.equal(time.localMinute(all.rows[1].t) - time.localMinute(all.rows[0].t), 2);
  assert.deepEqual(all.days, r.days, "the day summaries don't change");
  // a day with no log is there, with no readings
  const e = buildReport({ dir: d, from: "2026-12-03", to: "2026-12-03", now: time.localToUtc("2026-12-05", 0) });
  assert.equal(e.days[0].readings, 0); assert.equal(e.rows.length, 0);
});

// ---------- the contractor's sign-in (Cloudflare Access) ----------
function signer() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" };
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const sign = (body, { kid = "k1", key = privateKey } = {}) => { const h = b({ alg: "RS256", kid }), p = b(body); return `${h}.${p}.${crypto.sign("RSA-SHA256", Buffer.from(h + "." + p), key).toString("base64url")}`; };
  return { jwk, sign };
}
export { signer };

test("the contractor's sign-in: right team, right page, not run out, a real signature", async () => {
  const s = signer(), other = signer(), now = 1797000000000;
  let fetched = 0;
  const fetchImpl = async (u) => { fetched++; assert.equal(u, "https://shul.cloudflareaccess.com/cdn-cgi/access/certs"); return { ok: true, json: async () => ({ keys: [s.jwk] }) }; };
  const A = createCfAccess({ team: "shul", aud: "AUD1", fetchImpl, now: () => now });
  const good = { aud: ["AUD1"], email: "Joe@Example.com", exp: now / 1000 + 600, iss: "https://shul.cloudflareaccess.com" };
  assert.equal(await A.verify(s.sign(good)), "joe@example.com");
  await assert.rejects(A.verify(s.sign({ ...good, aud: ["OTHER"] })), /another page/);
  await assert.rejects(A.verify(s.sign({ ...good, exp: now / 1000 - 120 })), /ran out/);
  await assert.rejects(A.verify(s.sign({ ...good, iss: "https://evil.cloudflareaccess.com" })), /another Cloudflare team/);
  await assert.rejects(A.verify(other.sign(good)), /Not signed in/);                  // signed with someone else's key
  await assert.rejects(A.verify(s.sign(good) + "x"), /Not signed in/);
  await assert.rejects(A.verify(""), /Not signed in/);
  await assert.rejects(A.verify(s.sign({ ...good, email: "" })), /no email/);
  const before = fetched;
  await assert.rejects(A.verify(other.sign(good, { kid: "k9" })), /Not signed in/);  // an unknown key: fetched again, still refused
  assert.equal(fetched, before + 1);
  await assert.rejects(createCfAccess({ team: "", aud: "" }).verify(s.sign(good)), /isn't set up/);
});

test("Stats: a day every 5 minutes, a week every 15, 30 days every hour, each day's hours as in the report", async () => {
  const { writeHistory } = await import("../fakes/ahu-history.cjs");
  const d = tmp(), now = time.localToUtc("2026-12-13", 20 * 60);   // Sunday Dec 13, 8 PM
  writeHistory(d, { days: 30, now });
  const day = buildStats({ dir: d, range: "day", now });
  assert.equal(day.from, "2026-12-13"); assert.equal(day.to, "2026-12-13"); assert.equal(day.slot, 5 * 60e3);
  assert.equal(day.days.length, 1);
  assert.ok(day.rows.length >= 230 && day.rows.length <= 241, "a row every 5 minutes up to 8 PM: " + day.rows.length);
  // [time, room, room humidity, outside, outside humidity, status, compressor 1, compressor 2, cool set point, heat set point]
  for (const r of day.rows) { assert.equal(r.length, 11); assert.ok(r[0] < now); assert.equal(r[8], 73); assert.equal(r[9], 65); }
  const wk = buildStats({ dir: d, range: "week", now });
  assert.deepEqual([wk.from, wk.to, wk.days.length, wk.slot], ["2026-12-07", "2026-12-13", 7, 15 * 60e3]);
  const rep = buildReport({ dir: d, from: "2026-12-07", to: "2026-12-13", now });
  assert.deepEqual(wk.days.map((x) => x.hours), rep.days.map((x) => x.hours), "the same hours as the report");
  assert.ok(wk.days[0].hours.cooling > 0 && wk.days[0].hours.on > 0);
  const mo = buildStats({ dir: d, range: "month", now });
  assert.deepEqual([mo.from, mo.days.length, mo.slot], ["2026-11-14", 30, 60 * 60e3]);
  assert.ok(mo.rows.length < 30 * 24 + 1);
  // each run of the compressors, cooling and heating: start and stop, counted; only a day carries the list
  const d10 = buildStats({ dir: d, range: "day", date: "2026-12-10", now }).days[0];
  for (const k of ["cool", "heat", "c1", "c2"]) {
    assert.equal(d10.starts[k], d10.runs[k].length, k);
    for (const [a, b] of d10.runs[k]) assert.ok(b === null || b > a, k);
  }
  assert.ok(d10.starts.c1 > 1, "compressor 1 starts more than once a day");
  const mins = d10.runs.c1.reduce((s, [a, b]) => s + (b - a), 0) / 36e5;
  assert.ok(Math.abs(mins - d10.hours.c1) <= 0.2 + d10.starts.c1 * 0.09, `runs add up to the hours: ${mins} vs ${d10.hours.c1}`);
  assert.equal(wk.days[0].runs, undefined); assert.equal(typeof wk.days[0].starts.c1, "number");
  // each compressor's average speed while running, and its runs under 5 minutes
  for (const k of ["c1", "c2"]) {
    assert.equal(d10.short[k], d10.runs[k].filter(([a, b]) => b && b - a < 5 * 60e3).length, k);
    if (d10.hours[k]) assert.ok(d10.speed[k] > 0 && d10.speed[k] <= 100, k); else assert.equal(d10.speed[k], null);
  }
  // compared with the 7 days before; 30 days has nothing before it yet
  assert.equal(wk.prev.days, 7); assert.ok(wk.prev.on > 0 && wk.prev.room > 60 && wk.prev.starts.c1 > 0);
  assert.equal(day.prev, null); assert.equal(buildStats({ dir: d, range: "month", now }).prev, null);
  const { addDays } = req("./lib/ahureport.js")._t;
  assert.equal(wk.prev.from, addDays(wk.from, -7)); assert.equal(wk.prev.to, addDays(wk.from, -1)); assert.equal(wk.prev.picked, false);
  // compare with days you pick: the week ending that day
  const pk = buildStats({ dir: d, range: "week", cmp: addDays(wk.from, -8), now });
  assert.equal(pk.prev.to, addDays(wk.from, -8)); assert.equal(pk.prev.from, addDays(wk.from, -14)); assert.equal(pk.prev.picked, true);
  assert.equal(buildStats({ dir: d, range: "week", cmp: "2020-01-01", now }).prev, null, "no readings then");
  assert.throws(() => buildStats({ dir: d, range: "week", cmp: "soon", now }));
  // custom: 90 days to start, every 3 hours; a finished day is kept, so asking again gives the same
  const q = buildStats({ dir: d, range: "custom", now }), q2 = buildStats({ dir: d, range: "custom", now });
  assert.equal(q.days.length, 90); assert.equal(q.slot, 3 * 3600e3); assert.deepEqual(q2, q);
  assert.ok(q.days.filter((x) => x.readings).length >= 30); assert.ok(q.rows.length > 200 && q.rows.length <= 90 * 8);
  // any days within a year: fewer points the longer it is; the days before are the same length
  const c10 = buildStats({ dir: d, range: "custom", from: addDays(wk.to, -9), date: wk.to, now });
  assert.equal(c10.days.length, 10); assert.equal(c10.slot, 60 * 60e3); assert.equal(c10.prev.to, addDays(wk.to, -10)); assert.equal(c10.prev.from, addDays(wk.to, -19));
  const yr = buildStats({ dir: d, range: "custom", from: addDays(wk.to, -365), date: wk.to, now });
  assert.equal(yr.days.length, 366); assert.equal(yr.slot, 6 * 3600e3);
  assert.throws(() => buildStats({ dir: d, range: "custom", from: addDays(wk.to, -366), date: wk.to, now }), /at most a year/);
  assert.throws(() => buildStats({ dir: d, range: "custom", from: addDays(wk.to, 1), date: wk.to, now }), /after the last day/);
  assert.equal(wk.rows[0].length, 11, "supply air too");
  // the longest run, in every range
  assert.equal(d10.longest.c1, Math.max(...d10.runs.c1.map(([a, b]) => b - a)));
  assert.equal(wk.days.find((x) => x.date === "2026-12-10").longest.c1, d10.longest.c1);
  // another day; a day after today is today; nothing else
  assert.equal(buildStats({ dir: d, range: "day", date: "2026-12-10", now }).rows.length, 288);
  assert.equal(buildStats({ dir: d, range: "day", date: "2027-01-01", now }).to, "2026-12-13");
  assert.throws(() => buildStats({ dir: d, range: "year", now }), /day, week, 30 days or custom/);
  assert.throws(() => buildStats({ dir: d, range: "day", date: "soon", now }), /Pick a day/);
  // no readings: the days are there with nothing in them
  const empty = buildStats({ dir: tmp(), range: "week", now });
  assert.equal(empty.days.length, 7); assert.equal(empty.rows.length, 0); assert.ok(empty.days.every((x) => x.readings === 0));
});

test("the readings log keeps a year: days older than 35 are compressed and still read; older than a year are removed", async () => {
  const { createAhuLog } = req("./lib/ahulog.js");
  const zlib = await import("node:zlib");
  const d = tmp(), now = Date.now(), day = (n) => time.localDate(now - n * 864e5);
  const line = (n) => JSON.stringify({ t: now - n * 864e5, full: true, h: { 417: 720, 481: 3 } }) + "\n";
  for (const n of [10, 40, 200, 400]) fs.writeFileSync(path.join(d, day(n) + ".jsonl"), line(n));
  const ahu = { configured: () => true, scanAll: async () => ({ t: now, h: { 417: 721 }, i: {}, c: {}, d: {} }) };
  const log = createAhuLog({ ahu, dir: d });
  await log.tick();
  const names = fs.readdirSync(d).filter((n) => /^\d{4}/.test(n)).sort();
  assert.ok(names.includes(day(10) + ".jsonl"), "a recent day stays as it is");
  assert.ok(names.includes(day(40) + ".jsonl.gz") && !names.includes(day(40) + ".jsonl"), "older than 35 days: compressed");
  assert.ok(names.includes(day(200) + ".jsonl.gz"));
  assert.ok(!names.some((n) => n.startsWith(day(400))), "older than a year: removed");
  assert.equal(zlib.gunzipSync(fs.readFileSync(path.join(d, day(40) + ".jsonl.gz"))).toString(), line(40));
  // the report and Stats read compressed days
  const r = buildReport({ dir: d, from: day(40), to: day(40), now });
  assert.equal(r.days[0].readings, 1); assert.equal(r.days[0].room.avg, 72);
});
