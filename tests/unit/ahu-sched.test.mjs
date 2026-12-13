// 0.7.3: the air handler's own on and off times: each band's days (coils), reading them, changing
// them (only what differs, read back), the limits, and logging who changed them (or the unit itself).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { req } from "../helpers.mjs";
const { createAhu, schedFrom, schedText, daysText } = req("./lib/ahu.js");
const { createAhuChanges } = req("./lib/ahuchg.js");
const fake = fileURLToPath(new URL("../fakes/ahu-device.cjs", import.meta.url));

async function withUnit(fn, ...args) {
  const port = 15400 + Math.floor(Math.random() * 400);
  const p = spawn(process.execPath, [fake, String(port), ...args]);
  await new Promise((r) => p.stdout.once("data", r));
  try { return await fn(port); } finally { p.kill(); }
}
const ALL = [1, 1, 1, 1, 1, 1, 1].map(Boolean), FRI = [0, 0, 0, 0, 1, 0, 0].map(Boolean), NOTFRI = ALL.map((_, d) => d !== 4);

test("days in words, Sunday first", () => {
  assert.equal(daysText(ALL), "every day");
  assert.equal(daysText(NOTFRI), "Sun to Thu, Sat");
  assert.equal(daysText(FRI), "Fri");
  assert.equal(daysText([1, 1, 1, 1, 1, 0, 0].map(Boolean)), "Mon to Fri");
  assert.equal(daysText([0, 0, 0, 0, 1, 1, 0].map(Boolean)), "Fri, Sat");
  assert.equal(daysText([0, 0, 0, 0, 0, 0, 1].map(Boolean)), "Sun");
  assert.equal(daysText(null), "days not known");
});

test("reads each band's days from the coils, as on the unit's Scheduler screen", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    const s = await a.readSchedule();
    assert.equal(s.count, 5);
    assert.deepEqual(s.bands[0].days, ALL);
    assert.deepEqual(s.bands[1].days, NOTFRI);
    assert.deepEqual(s.bands[2].days, FRI);
    assert.equal(s.enabled, true);
    const r = await a.read();
    assert.deepEqual(r.bands.map((b) => b.days && b.days.filter(Boolean).length), [7, 6, 1, 0, 0]);
    assert.equal(r.schedEnabled, true);
    assert.match(schedText(s), /^On 3:00 AM every day; Off 12:00 PM Sun to Thu, Sat; Off 7:00 PM Fri; On 4:00 PM no days/);
  });
});

test("changes the times: only what differs is written, then read back", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    const want = [
      { hour: 3, min: 0, on: true, days: ALL },
      { hour: 12, min: 0, on: false, days: NOTFRI },
      { hour: 19, min: 0, on: false, days: FRI },
      { hour: 23, min: 15, on: false, days: ALL },
    ];
    let r = await a.setSchedule(want);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.after.count, 4);
    assert.deepEqual([r.after.bands[3].hour, r.after.bands[3].min, r.after.bands[3].on], [23, 15, false]);
    assert.deepEqual(r.after.bands[3].days, ALL);
    // band 4 was On 4:00 PM no days: hour, minute, mode, 7 days and the count = 11 writes
    assert.equal(r.writes, 11);
    // the same again writes nothing
    r = await a.setSchedule(want);
    assert.deepEqual([r.ok, r.writes], [true, 0]);
    // back to three: only the count changes
    r = await a.setSchedule(want.slice(0, 3));
    assert.deepEqual([r.ok, r.writes, r.after.count], [true, 1, 3]);
    // moving Friday's off time to 8:30 PM
    r = await a.setSchedule([want[0], want[1], { hour: 20, min: 30, on: false, days: FRI }]);
    assert.deepEqual([r.ok, r.writes, r.after.bands[2].hour, r.after.bands[2].min], [true, 2, 20, 30]);
  });
});

test("refuses times that aren't real, a time with no days, none at all, or more than 16", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    const ok = { hour: 3, min: 0, on: true, days: ALL };
    await assert.rejects(a.setSchedule([]), /at least one time/);
    await assert.rejects(a.setSchedule([{ ...ok, hour: 24 }]), /isn't a real time/);
    await assert.rejects(a.setSchedule([{ ...ok, min: 60 }]), /isn't a real time/);
    await assert.rejects(a.setSchedule([{ ...ok, hour: 2.5 }]), /isn't a real time/);
    await assert.rejects(a.setSchedule([{ ...ok, days: ALL.map(() => false) }]), /no days/);
    await assert.rejects(a.setSchedule([{ ...ok, days: [true] }]), /needs its days/);
    await assert.rejects(a.setSchedule(new Array(17).fill(ok)), /1 to 16/);
    // nothing was written
    assert.equal((await a.readSchedule()).count, 5);
  });
});

test("a unit that refuses or ignores the change says so", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    const r = await a.setSchedule([{ hour: 4, min: 0, on: true, days: ALL }]);
    assert.equal(r.ok, false); assert.match(r.error, /refused/);
  }, "", "", "nowrite");
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    const r = await a.setSchedule([{ hour: 4, min: 0, on: true, days: ALL }]);
    assert.equal(r.ok, false); assert.match(r.error, /reads back different/);
  }, "", "", "ignore");
});

test("the change log: who changed the times, not counted twice, and changes made at the unit", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ahusched-")), file = path.join(dir, "c.jsonl");
  const chg = createAhuChanges({ file });
  const snap = (count, b3hour, friB2) => {
    const h = { 215: count }, c = {};
    [[3, 0, 1], [12, 0, 0], [b3hour, 0, 0]].forEach((b, i) => { h[216 + i * 3] = b[0]; h[217 + i * 3] = b[1]; h[218 + i * 3] = b[2]; });
    for (let i = 9; i < 48; i++) h[216 + i] = 0;
    for (let a = 647; a <= 759; a++) c[a] = 0;
    for (let d = 0; d < 7; d++) { c[647 + 16 * d] = 1; if (d !== 4 || friB2) c[648 + 16 * d] = 1; }
    c[647 + 64 + 2] = 1;
    return { h, c };
  };
  const s1 = snap(3, 19, false), s2 = snap(3, 20, false);
  const e = chg.wroteSchedule({ before: schedFrom(s1.h, s1.c), after: schedFrom(s2.h, s2.c), ok: true, by: "Tester", where: "Shul Manager" });
  assert.equal(e.name, "On and off times"); assert.equal(e.by, "Tester");
  assert.match(e.fromText, /Off 7:00 PM Fri$/); assert.match(e.toText, /Off 8:00 PM Fri$/);
  // the next reading shows our own change: not counted again
  assert.equal(chg.detectSchedule(s1, s2), null);
  // someone at the unit gives Friday band 2 as well
  const s3 = snap(3, 20, true);
  const u = chg.detectSchedule(s2, s3);
  assert.equal(u.where, "At the unit"); assert.match(u.toText, /Off 12:00 PM every day/);
  // nothing moved: nothing logged
  assert.equal(chg.detectSchedule(s3, snap(3, 20, true)), null);
  // a band past the count changing isn't a change to the times the unit uses
  const s4 = snap(3, 20, true); s4.h[225] = 9;
  assert.equal(chg.detectSchedule(s3, s4), null);
  // a read that skipped part of the unit (no answer) isn't a change either
  const s5 = snap(3, 20, false); delete s5.h[222];
  assert.equal(chg.detectSchedule(s3, s5), null);
  const s6 = snap(3, 20, false); delete s6.c[650];
  assert.equal(chg.detectSchedule(s3, s6), null);
  assert.equal(chg.list().length, 2);
  // a change that didn't take and changed nothing isn't logged
  assert.equal(chg.wroteSchedule({ before: schedFrom(s3.h, s3.c), after: schedFrom(s3.h, s3.c), ok: false, by: "x", where: "Shul Manager", error: "no" }), null);
});
