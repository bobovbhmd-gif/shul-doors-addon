// The mikva air handler reader (Modbus TCP, read only). Scales by 10, flags sensor faults,
// reads the unit's own time bands, and caps bands to the active count.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { req } from "../helpers.mjs";
const { createAhu, _t } = req("./lib/ahu.js");
const fake = fileURLToPath(new URL("../fakes/ahu-device.cjs", import.meta.url));

async function withUnit(fn){
  const port = 14500 + Math.floor(Math.random()*400);
  const p = spawn(process.execPath,[fake,String(port)]);
  await new Promise(r=>p.stdout.once("data",r));
  try { return await fn(port); } finally { p.kill(); }
}

test("scaling and sensor-fault helpers", () => {
  assert.equal(_t.temp(585), 58.5);      // reading x10
  assert.equal(_t.temp(65496), null);    // -40 open sensor -> fault
  assert.equal(_t.pct(382), 38.2);
  assert.equal(_t.signed(65496), -40);
});

test("reads supply, return, after the coil, outside and the on/off times from the unit", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    assert.deepEqual(await a.test(), { ok: true });
    const r = await a.read();
    assert.equal(r.ok, true);
    assert.equal(r.supplyAir, 58.5);
    assert.equal(r.returnAir, 72.4);
    assert.equal(r.outside, 53.8);                         // "Ambient" on the unit's screen
    assert.equal(r.afterCoil, 64.6);
    assert.equal(r.ambientRH, undefined);                  // 1005 isn't humidity (checked on the unit)
    assert.equal(r.activeBands, 5);
    assert.equal(r.bands.length, 5);                       // capped to the active count
    assert.deepEqual(r.bands[0], { n: 1, hour: 3, min: 0, on: true });
    assert.deepEqual(r.bands[3], { n: 4, hour: 16, min: 0, on: true });
  });
});

test("an unset address is a friendly error, not a crash", async () => {
  const a = createAhu({ host: "" });
  assert.equal(a.configured(), false);
  const t = await a.test();
  assert.equal(t.ok, false);
  await assert.rejects(() => a.read(), /isn't set/);
});

test("a full scan reads all four kinds, skips a kind the unit doesn't offer and remembers refused ranges", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    const s = await a.scanAll();
    assert.equal(s.h[100], 585);
    assert.equal(s.h[7000], 127);                 // high numbers are read too (up to 9999)
    assert.equal(s.c[122], 1);
    assert.equal(s.d[7], 1);
    assert.deepEqual(Object.keys(s.i), []);      // this unit has no input registers (Modbus error 1)
    assert.deepEqual(s.gaps, ["h2500"]);          // 2500..2509 refused, the rest of that block read
    assert.equal(s.h[2510], 0); assert.equal(s.h[2499], 0);
  });
});

test("a wrong address stops the full scan at once instead of reading nothing (seen with a typo in the address)", async () => {
  const a = createAhu({ host: "no-such-unit.invalid" });
  const slow = new Promise((_, no) => setTimeout(() => no(new Error("still scanning after 8 seconds")), 8000).unref());
  await assert.rejects(() => Promise.race([a.scanAll(), slow]), (e) => { assert.doesNotMatch(e.message, /^Modbus error|still scanning/); return true; });
});
