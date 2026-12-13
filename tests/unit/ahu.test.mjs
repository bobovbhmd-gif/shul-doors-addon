// The mikva air handler reader (Modbus TCP, read only). Scales by 10, flags sensor faults,
// reads the unit's own time bands, and caps bands to the active count.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { req } from "../helpers.mjs";
const { createAhu, _t } = req("./lib/ahu.js");
const fake = fileURLToPath(new URL("../fakes/ahu-device.cjs", import.meta.url));

async function withUnit(fn, ...args){
  const port = 14500 + Math.floor(Math.random()*400);
  const p = spawn(process.execPath,[fake,String(port),...args]);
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
    assert.deepEqual(r.bands[0], { n: 1, hour: 3, min: 0, on: true, days: [true, true, true, true, true, true, true] });
    assert.deepEqual(r.bands[3], { n: 4, hour: 16, min: 0, on: true, days: [false, false, false, false, false, false, false] });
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

test("a part of the unit that doesn't answer is skipped and listed, the rest still read (Dec 12)", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port, timeoutMs: 300 });
    const s = await a.scanAll();
    assert.deepEqual(s.noAnswer, ["holding 3000 to 3009"]);
    assert.equal(s.h[100], 585); assert.equal(s.h[7000], 127); assert.equal(s.c[122], 1);   // before and after the quiet part
    assert.equal(s.h[3010], 0); assert.equal(s.h[3000], undefined);
    assert.deepEqual(s.gaps, ["h2500"]);   // not remembered as refused: tried again next time
  }, "x", "x", "x", "silent");
});

test("a unit that stops answering part way stops the scan, with a plain message", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port, timeoutMs: 200 });
    await assert.rejects(a.scanAll(), /stopped answering part way \(holding 3/);
  }, "x", "x", "x", "deaf");
});

test("a wrong address stops the full scan at once instead of reading nothing (seen with a typo in the address)", async () => {
  const a = createAhu({ host: "no-such-unit.invalid" });
  const slow = new Promise((_, no) => setTimeout(() => no(new Error("still scanning after 8 seconds")), 8000).unref());
  await assert.rejects(() => Promise.race([a.scanAll(), slow]), (e) => { assert.doesNotMatch(e.message, /^Modbus error|still scanning/); return true; });
});

test("reads the humidity, dew points, status, fan and how far off the unit's clock is", async () => {
  await withUnit(async (port) => {
    const r = await createAhu({ host: "127.0.0.1", port }).read();
    assert.equal(r.roomRH, 24.9); assert.equal(r.roomDew, 42);
    assert.equal(r.outsideRH, 51.3); assert.equal(r.outsideDew, 29.2);
    assert.equal(r.status, 3); assert.equal(r.statusText, "Cooling");
    assert.equal(r.fan, 90);
    assert.equal(r.roomTarget, 73);                        // RA Clg StPt on the unit's setup screen
    assert.equal(r.roomHeatTarget, 65);                    // RA Htg StPt
    assert.ok(Math.abs(r.clockOff) <= 1, "clock on time: " + r.clockOff);
  });
});

test("clockOff: a clock 6 hours ahead (Dec 12) and one 3 minutes behind", () => {
  const now = Date.UTC(2026, 11, 12, 15, 17, 0);           // 10:17 AM in New York (winter clock)
  assert.equal(_t.clockOff({ y: 2026, mo: 12, d: 12, h: 16, mi: 17, s: 0 }, now), 360);
  assert.equal(_t.clockOff({ y: 2026, mo: 12, d: 12, h: 10, mi: 14, s: 0 }, now), -3);
  assert.equal(_t.clockOff({ y: 2026, mo: 12, d: 13, h: 0, mi: 17, s: 0 }, now), 840);   // the day counts too
  assert.equal(_t.clockOff(null, now), null);
  assert.equal(_t.STATUS[5], "Off");
});

test("Set unit clock now: a clock 6 hours ahead is set to the real time and read back", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    assert.equal((await a.read()).clockOff, 360);
    const r = await a.setClock();
    assert.equal(r.ok, true, r.error);
    assert.equal(r.before.off, 360);
    assert.ok(Math.abs(r.after.off) <= 1);
    assert.ok(Math.abs((await a.read()).clockOff) <= 1);
    assert.equal((await a.read()).supplyAir, 58.5);          // nothing else changed
  }, "still", "ahead");
});

test("Set unit clock now: a unit that refuses writes says so and nothing changes", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    await assert.rejects(a.setClock(), /refused the new time/);
    assert.equal((await a.read()).clockOff, 360);
  }, "still", "ahead", "nowrite");
});

test("Set unit clock now: a unit that takes the write but keeps its clock says it didn't work", async () => {
  await withUnit(async (port) => {
    const r = await createAhu({ host: "127.0.0.1", port }).setClock();
    assert.equal(r.ok, false);
    assert.match(r.error, /didn't change/);
    assert.equal(r.after.off, 360);
  }, "still", "ahead", "ignore");
});

test("setpoints: cooling and heating are written, read back, and kept in range with a 2° gap", async () => {
  await withUnit(async (port) => {
    const a = createAhu({ host: "127.0.0.1", port });
    let r = await a.setSetpoint("cool", 74.5);
    assert.equal(r.ok, true, r.error); assert.equal(r.before, 73); assert.equal(r.after, 74.5);
    r = await a.setSetpoint("heat", 66);
    assert.equal(r.ok, true, r.error); assert.equal(r.after, 66);
    const now = await a.read();
    assert.equal(now.roomTarget, 74.5); assert.equal(now.roomHeatTarget, 66);
    await assert.rejects(a.setSetpoint("cool", 67), /at least 2° above heating/);
    await assert.rejects(a.setSetpoint("heat", 73), /at least 2° below cooling/);
    await assert.rejects(a.setSetpoint("cool", 90), /from 60° to 85°/);
    await assert.rejects(a.setSetpoint("cool", "x"), /from 60° to 85°/);
    await assert.rejects(a.setSetpoint("fan", 70), /Unknown setpoint/);
    assert.equal((await a.read()).roomTarget, 74.5, "refused changes leave the unit as it was");
    assert.equal((await a.read()).supplyAir, 58.5, "nothing else changed");
  });
});

test("setpoints: a unit that refuses or ignores the write says so", async () => {
  await withUnit(async (port) => {
    await assert.rejects(createAhu({ host: "127.0.0.1", port }).setSetpoint("cool", 74), /refused the new cooling setpoint/);
  }, "still", "", "nowrite");
  await withUnit(async (port) => {
    const r = await createAhu({ host: "127.0.0.1", port }).setSetpoint("cool", 74);
    assert.equal(r.ok, false); assert.match(r.error, /still shows 73\.0°/);
  }, "still", "", "ignore");
});

test("status names: 1 fan only, 2 heating, 3 cooling, 4 drying, 5 off", () => {
  assert.deepEqual(_t.STATUS, { 1: "Fan only", 2: "Heating", 3: "Cooling", 4: "Drying the air", 5: "Off", 7: "Off by BMS" });
});
