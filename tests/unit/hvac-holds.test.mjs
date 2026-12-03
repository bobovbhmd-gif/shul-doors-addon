// Holds on the Pelican thermostats (lib/hvac.js): keypad lock while held, +30 min, holds that start later.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appRequire, engine, baseState, ny } from "../helpers.mjs";

const { createHvac } = appRequire("lib/hvac.js");
const { createPelican } = appRequire("lib/pelican.js");

// a pretend Pelican site with two thermostats; records every "set" it gets
function fakeSite() {
  const sets = [];
  const T = { A1: { name: "Main Front", serialNo: "A1", temperature: "67", heatSetting: "70", coolSetting: "76", system: "Heat", fan: "Auto", frontKeypad: "On", statusDisplay: "Heating", schedule: "On" },
    B2: { name: "Main Back", serialNo: "B2", temperature: "71", heatSetting: "72", coolSetting: "76", system: "Heat", fan: "Auto", frontKeypad: "On", statusDisplay: "Idle", schedule: "On" } };
  const fetchImpl = async (url) => {
    const q = Object.fromEntries(new URL(url).searchParams);
    let body = "";
    if (q.request === "get" && q.object === "Thermostat") body = Object.values(T).map((t) => "<Thermostat>" + Object.entries(t).map(([k, v]) => `<${k}>${v}</${k}>`).join("") + "</Thermostat>").join("");
    if (q.request === "set") sets.push({ sel: q.selection, val: q.value });
    return { ok: true, text: async () => `<result>${body}<success>1</success></result>` };
  };
  return { sets, pelican: createPelican({ site: "https://test.officeclimatecontrol.net", username: "u", password: "p", fetchImpl }) };
}
function setup(at = "2026-12-02 10:00") {
  const site = fakeSite(), state = baseState(), store = {}, e = engine(state, at);
  let t = ny(at);
  const hv = createHvac({ pelican: site.pelican, engine: { info: (d) => e.info(d), addDays: (d, n) => e.addDays(d, n), cond: (n, x, d) => e.cond(n, x, d) },
    getState: () => state, getStore: () => store, save: () => {}, saveState: () => {}, mode: "live", now: () => t,
    nyParts: (ms) => { const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)); const g = (k) => p.find((x) => x.type === k).value; return { d: `${g("year")}-${g("month")}-${g("day")}`, m: +g("hour") * 60 + +g("minute") }; } });
  return { hv, site, store, state, setNow: (s) => { t = ny(s); } };
}

test("a hold can lock the keypad, and ending the hold unlocks it", async () => {
  const { hv, site, store } = setup();
  await hv.poll();
  const r = await hv.setNow(["A1", "B2"], { system: "Heat", heat: 72, fan: "On" }, ny("2026-12-02 12:00"), "Tester", { lock: true });
  assert.ok(r.every((x) => x.ok));
  assert.match(site.sets[0].val, /frontKeypad:Off;/, "keypad locked with the hold");
  assert.match(site.sets[0].val, /fan:On;/);
  assert.equal(store.hvHold.A1.grp, store.hvHold.B2.grp, "made together: one group");
  assert.equal(store.hvHold.A1.lock, true);
  site.sets.length = 0;
  await hv.resume(["A1"], "Tester");
  assert.match(site.sets[0].val, /frontKeypad:On;/, "unlocked when it ends");
  assert.match(site.sets[0].val, /schedule:On;/);
});

test("+30 min moves a timed hold's end; a hold until the next change can't be stretched", async () => {
  const { hv, store } = setup();
  await hv.poll();
  await hv.setNow(["A1"], { system: "Heat", heat: 72 }, ny("2026-12-02 12:00"), "Tester");
  await hv.setNow(["B2"], { system: "Heat", heat: 72 }, "next", "Tester");
  const r = hv.extend(["A1", "B2"], 30, "Tester");
  assert.equal(r[0].ok, true);
  assert.equal(store.hvHold.A1.until, ny("2026-12-02 12:30"));
  assert.equal(r[1].ok, false);
  assert.equal(hv.extend(["A1"], 0, "Tester")[0].ok, false, "nothing to add");
});

test("a hold set for later starts at its time, ends at its time, and can be canceled before", async () => {
  const { hv, site, store, setNow } = setup("2026-12-02 09:00");
  await hv.poll();
  const r = hv.later(["A1"], { system: "Cool", cool: 70, fan: "Auto" }, ny("2026-12-02 23:00"), ny("2026-12-02 17:00"), "Tester", { lock: false });
  assert.equal(r.ok, true);
  assert.equal(store.hvLater.length, 1);
  assert.equal(hv.status().later.length, 1, "shown as waiting");
  setNow("2026-12-02 16:59"); await hv.tick();
  assert.equal(site.sets.length, 0, "not yet");
  setNow("2026-12-02 17:00"); await hv.tick();
  assert.equal(site.sets.length, 1, "started");
  assert.match(site.sets[0].val, /system:Cool;coolSetting:70;fan:Auto;schedule:Off;/);
  assert.equal(store.hvHold.A1.until, ny("2026-12-02 23:00"));
  assert.equal(store.hvLater.length, 0);
  setNow("2026-12-02 23:00"); await hv.tick();
  assert.equal(store.hvHold.A1, undefined, "ended by itself, back to the schedule");
  // canceled before it starts: nothing is sent
  const r2 = hv.later(["B2"], { system: "Heat", heat: 75 }, "perm", ny("2026-12-03 08:00"), "Tester");
  assert.equal(hv.cancelLater(r2.id, "Tester").ok, true);
  setNow("2026-12-03 08:01"); site.sets.length = 0; await hv.tick();
  assert.equal(site.sets.length, 0);
  // a start in the past, or an end before the start, is refused
  assert.equal(hv.later(["A1"], { system: "Heat" }, "perm", ny("2026-12-03 07:00"), "Tester").ok, false);
  assert.equal(hv.later(["A1"], { system: "Heat" }, ny("2026-12-03 09:00"), ny("2026-12-03 10:00"), "Tester").ok, false);
});

test("the keypad can be locked with no hold, and it stays locked through the schedule until unlocked", async () => {
  const { hv, site, store, state } = setup();
  const E = (t, h) => ({ at: { a: "clock", t }, system: "Heat", heat: h, cool: 78, fan: "Auto" });
  const wk = [{ days: [0, 1, 2, 3, 4, 5, 6], list: [E("06:00", 70), E("22:00", 62)] }];
  state.hvac = { v3: true, areas: [{ id: "a1", name: "Main", tstats: ["A1"] }],
    v4: { seasons: [{ id: "winter", name: "Winter", mode: "hand", on: true, paused: false, lo: -40, hi: 55, from: "11-15", to: "03-15" }], groups: [{ id: "g1", name: "Main", area: "a1", tstats: ["A1"], week: { winter: wk } }], days: {}, own: [], one: {} } };
  await hv.poll();
  assert.deepEqual(hv.plan("A1", "2026-12-03").entries.map((e) => e.keypad), ["On", "On"], "the schedule leaves it open");
  const r = await hv.keypad(["A1"], true, "Tester");
  assert.equal(r[0].ok, true);
  assert.match(site.sets[0].val, /frontKeypad:Off;/, "locked now");
  assert.doesNotMatch(site.sets[0].val, /schedule:/, "no hold: the schedule keeps running");
  assert.ok(store.hvLock.A1, "remembered");
  assert.equal(store.hvHold && store.hvHold.A1, undefined, "not a hold");
  assert.deepEqual(hv.plan("A1", "2026-12-03").entries.map((e) => e.keypad), ["Off", "Off"], "every change the schedule loads keeps it locked");
  assert.equal(hv.status().tstats.find((t) => t.serial === "A1").lock.by, "Tester");
  // a hold that locks and ends doesn't unlock a keypad that is locked on its own
  await hv.setNow(["A1"], { system: "Heat", heat: 72 }, ny("2026-12-02 12:00"), "Tester", { lock: true });
  site.sets.length = 0;
  await hv.resume(["A1"], "Tester");
  assert.match(site.sets[0].val, /frontKeypad:Off;/, "still locked after the hold");
  site.sets.length = 0;
  await hv.keypad(["A1"], false, "Tester");
  assert.match(site.sets[0].val, /frontKeypad:On;/, "unlocked");
  assert.equal(store.hvLock.A1, undefined);
  assert.deepEqual(hv.plan("A1", "2026-12-03").entries.map((e) => e.keypad), ["On", "On"], "the schedule is back to open");
});
