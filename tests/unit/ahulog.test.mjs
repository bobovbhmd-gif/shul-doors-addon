// The air handler readings log: what changed is kept per day, mirrors fold under the first,
// mark and compare, names, the spreadsheet download, and 30 days kept. Read only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { req } from "../helpers.mjs";
const { createAhuLog, _t } = req("./lib/ahulog.js");

function unit() {
  const v = { h: { 100: 585, 200: 585, 417: 724, 480: 720, 999: 0 }, i: {}, c: { 122: 0 }, d: {} };
  let t = Date.parse("2026-12-11T17:00:00Z");
  return { v, step(ms = 120000) { t += ms; }, ahu: { configured: () => true, scanAll: async () => ({ t, ...structuredClone(v), gaps: [] }) } };
}

test("the log keeps a full copy once a day, then only what changed; mirrors fold; mark and compare", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ahulog-")), U = unit(), labels = {};
  const L = createAhuLog({ ahu: U.ahu, dir, labels: () => labels });
  await L.tick();
  U.step(); U.v.h[100] = 590; U.v.h[200] = 590; U.v.c[122] = 1; await L.tick();
  U.step(); await L.tick();                                      // nothing changed: nothing written
  const lines = fs.readFileSync(path.join(dir, "2026-12-11.jsonl"), "utf8").trim().split("\n").map((x) => JSON.parse(x));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].full, true);
  assert.deepEqual(lines[1].h, { 100: 590, 200: 590 });
  assert.deepEqual(lines[1].c, { 122: 1 });

  let r = L.regs();
  const sup = r.regs.find((x) => x.k === "h" && x.a === 100);
  assert.equal(sup.name, "Supply air");
  assert.deepEqual(sup.also, [200]);                             // the copy folds under it
  assert.ok(!r.regs.find((x) => x.k === "h" && x.a === 200));
  assert.ok(r.regs.find((x) => x.k === "h" && x.a === 480 && x.n === 0));   // a setting that never moves still shows
  assert.ok(!r.regs.find((x) => x.k === "h" && x.a === 999));    // zero and never changed: left out

  L.setMark();
  U.step(); U.v.h[480] = 730; await L.tick();                   // someone moves a setting on the unit's screen
  r = L.regs();
  const moved = r.regs.filter((x) => x.was !== undefined);
  assert.deepEqual(moved.map((x) => [x.a, x.was, x.v]), [[480, 720, 730]]);

  labels.h480 = { name: "Room setpoint", ok: true };
  r = L.regs();
  assert.equal(r.regs.find((x) => x.a === 480).name, "Room setpoint");
  const csv = L.csv(30);
  assert.match(csv, /^time,kind,register,value,value_div_10,name\n/);
  assert.match(csv, /,holding,480,730,73,Room setpoint\n/);
  assert.match(csv, /,coil,122,1,,\n/);
});

test("a day older than 30 is deleted; a unit that doesn't answer is noted, not a crash", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ahulog-")), U = unit();
  fs.writeFileSync(path.join(dir, "2026-10-01.jsonl"), "{}\n");
  fs.writeFileSync(path.join(dir, "2026-11-20.jsonl"), "{}\n");
  const L = createAhuLog({ ahu: U.ahu, dir });
  await L.tick();
  assert.equal(fs.existsSync(path.join(dir, "2026-10-01.jsonl")), false);
  assert.equal(fs.existsSync(path.join(dir, "2026-11-20.jsonl")), true);
  const L2 = createAhuLog({ ahu: { configured: () => true, scanAll: async () => { throw new Error("The air handler didn't answer."); } }, dir });
  assert.equal(await L2.tick(), null);
  assert.match(L2.regs().error, /didn't answer/);
  assert.equal(_t.nyDay(Date.parse("2026-12-12T03:00:00Z")), "2026-12-11");   // the day is New York's
});

test("after a restart the log writes a whole copy again, even when the day's file is already there", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ahulog-")), U = unit();
  fs.writeFileSync(path.join(dir, "2026-12-11.jsonl"), JSON.stringify({ t: 1, full: true, h: {}, c: {} }) + "\n");   // an empty copy from before
  const L = createAhuLog({ ahu: U.ahu, dir });
  await L.tick();
  U.step(); await L.tick();
  const lines = fs.readFileSync(path.join(dir, "2026-12-11.jsonl"), "utf8").trim().split("\n").map((x) => JSON.parse(x));
  assert.equal(lines.length, 2);
  assert.equal(lines[1].full, true);
  assert.equal(lines[1].h[480], 720);                 // a value that never moves is in the log
  assert.match(L.csv(30), /,holding,480,720,72,\n/);
});
