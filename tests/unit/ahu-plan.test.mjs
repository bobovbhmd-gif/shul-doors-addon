// 0.7.7: the air handler's week plan. The coming 7 days by the Jewish calendar and candle lighting,
// turned into the unit's own on and off times (16, each with its days). Real calendar dates:
// Pesach 2027 (a 3 day Yom Tov), Rosh Hashana on Shabbos and Sunday, Yom Kippur, Tisha B'Av pushed
// to Sunday in 2029, Chanuka 2027. The times here are made up (the shul's own live only on the box).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { req, engine, baseState } from "../helpers.mjs";
const { planWeek, upcoming, withRun, planDay, sameBands, regularFromUnit, clean, atText, STARTER } = req("./lib/ahuplan.js");
const { createAhuWarm } = req("./lib/ahuwarm.js");

const e = engine(baseState(), "2026-12-13 12:00");
const C = (t) => ({ a: "clock", t }), Z = (a, o) => ({ a, o });
const on = (at) => ({ on: true, at }), off = (at) => ({ on: false, at });
const reg = [0, 1, 2, 3, 4, 5, 6].map((w) => w === 5 ? [on(C("02:30")), off(C("18:00"))] : w === 6 ? [on(C("02:30")), off(C("10:00"))] : [on(C("02:30")), off(C("11:30"))]);
function plan(mode = "show") {
  const k = JSON.parse(JSON.stringify(STARTER));
  const set = (id, times) => { k.find((x) => x.id === id).times = times; };
  set("rh", [on(C("10:30")), off(C("13:15"))]);
  set("shabbos", [on(C("03:30")), off(C("10:15"))]);
  set("erev_yk", [on(C("02:30")), off(Z("candles", 20))]);
  set("friday", [on(C("02:30")), off(Z("candles", 45))]);
  set("chanuka", [on(C("02:30")), off(C("11:30")), on(C("15:30")), off(C("19:30"))]);
  return { mode, regular: reg, kinds: k };
}
const P = plan();
const day = (d) => planDay(P, e.info(d));
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const txt = (d) => { const x = day(d); return x.name + ": " + x.times.map((t) => (t.on ? "on " : "off ") + hm(t.min)).join(", "); };

test("the usual special days come with no times: the shul sets every one", () => {
  assert.deepEqual(STARTER.map((k) => k.name), ["Mikva closed", "Rosh Hashana on a weekday", "Shabbos and Yom Tov", "Erev Yom Kippur", "Friday and Erev Yom Tov", "Chanuka"]);
  assert.ok(STARTER.every((k) => k.times.length === 0));
});

test("Pesach 2027: erev on Wednesday, Yom Tov Thursday and Friday, then Shabbos", () => {
  const cl = e.info("2027-04-21").z.candles;
  assert.equal(txt("2027-04-21"), `Friday and Erev Yom Tov: on 02:30, off ${hm(cl + 45)}`);
  assert.equal(txt("2027-04-22"), "Shabbos and Yom Tov: on 03:30, off 10:15");
  assert.equal(txt("2027-04-23"), "Shabbos and Yom Tov: on 03:30, off 10:15", "a Friday that is Yom Tov runs as Yom Tov");
  assert.equal(txt("2027-04-24"), "Shabbos and Yom Tov: on 03:30, off 10:15");
  assert.equal(txt("2027-04-25"), "Regular: on 02:30, off 11:30", "Chol Hamoed Sunday runs the regular week");
  assert.equal(day("2027-04-21").times[1].how, "45 minutes after candle lighting");
});

test("Rosh Hashana on Shabbos runs as Shabbos; on Sunday it is a weekday", () => {
  assert.equal(txt("2027-10-01"), `Friday and Erev Yom Tov: on 02:30, off ${hm(e.info("2027-10-01").z.candles + 45)}`);
  assert.equal(txt("2027-10-02"), "Shabbos and Yom Tov: on 03:30, off 10:15");
  assert.equal(txt("2027-10-03"), "Rosh Hashana on a weekday: on 10:30, off 13:15");
});

test("Yom Kippur is closed, erev Yom Kippur has its own time, the day after is regular", () => {
  assert.equal(txt("2027-10-10"), `Erev Yom Kippur: on 02:30, off ${hm(e.info("2027-10-10").z.candles + 20)}`);
  const yk = day("2027-10-11");
  assert.equal(yk.closed, true);
  assert.deepEqual(yk.times.map((t) => [t.min, t.on]), [[0, false]]);
  assert.equal(txt("2027-10-12"), "Regular: on 02:30, off 11:30");
});

test("Tisha B'Av: closed, and pushed to Sunday when the 9th of Av is Shabbos (2029)", () => {
  assert.equal(day("2027-08-12").closed, true);
  assert.equal(txt("2027-08-11"), "Regular: on 02:30, off 11:30", "erev Tisha B'Av is a regular day");
  assert.equal(txt("2029-07-21"), "Shabbos and Yom Tov: on 03:30, off 10:15");
  assert.equal(day("2029-07-22").closed, true);
});

test("Chanuka: Sunday to Thursday, from erev Chanuka to the 7th day, never Friday or Zos Chanuka", () => {
  // 2027: erev Chanuka Friday Dec 24, day 1 Shabbos Dec 25, day 7 Friday Dec 31, Zos Chanuka Shabbos Jan 1
  assert.equal(txt("2027-12-24"), `Friday and Erev Yom Tov: on 02:30, off ${hm(e.info("2027-12-24").z.candles + 45)}`);
  assert.equal(txt("2027-12-26"), "Chanuka: on 02:30, off 11:30, on 15:30, off 19:30");
  assert.equal(txt("2027-12-30"), "Chanuka: on 02:30, off 11:30, on 15:30, off 19:30");
  assert.equal(txt("2027-12-31"), `Friday and Erev Yom Tov: on 02:30, off ${hm(e.info("2027-12-31").z.candles + 45)}`);
  assert.equal(txt("2028-01-02"), "Regular: on 02:30, off 11:30");
  // 2028: erev Chanuka Tuesday Dec 12, Zos Chanuka Wednesday Dec 20
  assert.match(txt("2028-12-12"), /^Chanuka/);
  assert.match(txt("2028-12-19"), /^Chanuka/);
  assert.equal(txt("2028-12-20"), "Regular: on 02:30, off 11:30");
});

test("special days with no times yet run the regular week and say so", () => {
  const p = { ...P, kinds: JSON.parse(JSON.stringify(STARTER)) };
  const d = planDay(p, e.info("2027-04-22"));
  assert.match(d.warn, /"Shabbos and Yom Tov" has no times yet/);
  assert.deepEqual(d.times.map((t) => hm(t.min)), ["02:30", "11:30"]);
});

test("the week becomes the unit's times: one per time, its days Monday first, sorted", () => {
  const w = planWeek(e, P, "2027-04-18");   // Sunday Apr 18 to Shabbos Apr 24
  assert.equal(w.error, "");
  assert.equal(w.days.length, 7);
  const cl = e.info("2027-04-21").z.candles + 45;
  const b = (h, m, o) => w.bands.find((x) => x.hour === h && x.min === m && x.on === o);
  assert.deepEqual(b(2, 30, true).days, [true, true, true, false, false, false, true], "Mon to Wed and Sun");
  assert.deepEqual(b(3, 30, true).days, [false, false, false, true, true, true, false], "Thu, Fri, Shabbos");
  assert.deepEqual(b(Math.floor(cl / 60), cl % 60, false).days, [false, false, true, false, false, false, false], "Wednesday only");
  assert.equal(w.bands.length, 5);
  const mins = w.bands.map((x) => x.hour * 60 + x.min);
  assert.deepEqual(mins, [...mins].sort((x, y) => x - y));
});

test("a day with no times says whether it stays on or off (the unit keeps the day before's state)", () => {
  const r = [[on(C("03:00")), off(C("12:00"))], [], [], [on(C("03:00"))], [], [off(C("19:00"))], []];
  const w = planWeek(e, { mode: "show", kinds: [], regular: r }, "2027-05-02");   // Sunday May 2
  assert.deepEqual(w.days.map((d) => d.startOn), [false, false, false, false, true, true, false]);
  assert.deepEqual(w.days.map((d) => d.times.length), [2, 0, 0, 1, 0, 1, 0]);
});

test("the special days coming up: each run of dates once, with its times; plain Shabbos and Fridays left out", () => {
  const s = upcoming(e, P, "2027-03-25", 60);   // Purim 2027 is Mar 23; Pesach starts Apr 21 at night
  const names = s.map((x) => `${x.name} ${x.from}${x.to !== x.from ? " to " + x.to : ""}`);
  assert.ok(names.includes("Friday and Erev Yom Tov 2027-04-21"), names.join(" | "));
  assert.ok(names.includes("Shabbos and Yom Tov 2027-04-22 to 2027-04-24"), names.join(" | "));
  assert.ok(!names.some((n) => n.startsWith("Shabbos and Yom Tov 2027-03-27")), "a plain Shabbos isn't listed");
  assert.ok(!names.some((n) => n.startsWith("Friday and Erev Yom Tov 2027-03-26")), "a plain Friday isn't listed");
  const yt = s.find((x) => x.from === "2027-04-22");
  assert.deepEqual(yt.times.map((t) => [t.on, hm(t.min)]), [[true, "03:30"], [false, "10:15"]]);
  // a kind with no times yet says so
  const k = JSON.parse(JSON.stringify(STARTER));
  assert.ok(upcoming(e, { mode: "show", regular: reg, kinds: k }, "2027-04-15", 14).filter((x) => x.kind === "shabbos").every((x) => x.warn));
});

test("more than the unit's 16 times is refused; no times at all is refused", () => {
  const many = { mode: "show", kinds: [], regular: [0, 1, 2, 3, 4, 5, 6].map((w) => [on(C(`0${w}:01`)), off(C(`0${w}:02`)), on(C(`1${w}:03`))]) };
  assert.match(planWeek(e, many, "2027-05-02").error, /needs 21 times, and the unit holds 16/);
  assert.match(planWeek(e, { mode: "show", kinds: [], regular: [[], [], [], [], [], [], []] }, "2027-05-02").error, /no times/);
});

test("the unit's times now become the regular week, and the same week matches the unit", () => {
  const unit = { count: 3, bands: [
    { hour: 3, min: 0, on: true, days: [true, true, true, true, true, true, true] },
    { hour: 12, min: 0, on: false, days: [true, true, true, true, false, true, true] },
    { hour: 19, min: 0, on: false, days: [false, false, false, false, true, false, false] },
    ...Array.from({ length: 13 }, () => ({ hour: 0, min: 0, on: false, days: [false, false, false, false, false, false, false] }))] };
  const r = regularFromUnit(unit);
  assert.deepEqual(r[5].map((x) => [x.on, x.at.t]), [[true, "03:00"], [false, "19:00"]]);
  assert.deepEqual(r[0].map((x) => [x.on, x.at.t]), [[true, "03:00"], [false, "12:00"]]);
  const w = planWeek(e, { mode: "show", kinds: [], regular: r }, "2027-05-02");
  assert.equal(sameBands(unit, w.bands), true);
  assert.equal(sameBands(unit, w.bands.slice(1)), false);
  const moved = w.bands.map((b, i) => (i === 0 ? { ...b, min: b.min + 5 } : b));
  assert.equal(sameBands(unit, moved), false, "same number of times, one at a different minute");
});

test("a plan from the page is checked", () => {
  assert.throws(() => clean({ mode: "live", regular: [[{ on: true, at: { a: "clock", t: "25:00" } }]], kinds: [] }), /isn't a real time/);
  assert.throws(() => clean({ mode: "show", regular: [], kinds: [{ name: "X", days: [], times: [] }] }), /pick at least one kind of day/);
  assert.throws(() => clean({ mode: "show", regular: [], kinds: [{ name: "X", days: ["friday"], times: [{ on: false, at: { a: "moon", o: 5 } }] }] }), /unknown zman/);
  const c = clean({ mode: "weird", regular: [], kinds: [{ name: "Closed", days: ["yk", "nope"], wd: [0, 1, 2, 3, 4, 5, 6], closed: true, times: [on(C("03:00"))] }] });
  assert.equal(c.mode, "off");
  assert.deepEqual(c.kinds[0].days, ["yk"]);
  assert.deepEqual(c.kinds[0].wd, [], "all seven weekdays is the same as any day");
  assert.deepEqual(c.kinds[0].times, [], "a closed day has no times");
  assert.equal(c.regular.length, 7);
});

test("times in words", () => {
  assert.equal(atText({ a: "candles", o: 60 }), "1 hour after candle lighting");
  assert.equal(atText({ a: "candles", o: 30 }), "30 minutes after candle lighting");
  assert.equal(atText({ a: "sunset", o: -15 }), "15 minutes before sunset");
  assert.equal(atText({ a: "clock", t: "16:00" }), "4:00 PM");
});

test("warm up: minutes from turning on until the room reaches its set temperature", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sd-warm-")), "w.json");
  const w = createAhuWarm({ file: f });
  const T0 = Date.UTC(2027, 0, 3, 8, 0);
  const snap = (min, st, ra) => ({ t: T0 + min * 60e3, h: { 481: st, 417: ra * 10, 485: 730, 486: 650 } });
  w.feed(snap(0, 5, 76));            // off
  w.feed(snap(2, 3, 76));            // on, room above cooling: cooling start
  assert.equal(w.list().now.need, "cool");
  w.feed(snap(30, 3, 74.2));
  w.feed(snap(42, 3, 73));           // reached
  let l = w.list().list;
  assert.equal(l.length, 1);
  assert.deepEqual([l[0].minutes, l[0].need, l[0].from, l[0].target], [40, "cool", 76, 73]);
  // a part of the unit that didn't answer is skipped, not counted as off
  w.feed({ t: T0 + 50 * 60e3, h: { 417: 730 } });
  w.feed(snap(60, 5, 74));           // off
  w.feed(snap(62, 3, 60));           // on, room below heating
  w.feed(snap(80, 5, 62));           // off before reaching
  l = createAhuWarm({ file: f }).list().list;   // kept across a restart
  assert.equal(l.length, 2);
  w.feed({ t: T0 + 82 * 60e3, h: { 417: 600, 485: 730, 486: 650 } });   // while off, a read without the status
  w.feed(snap(84, 5, 62));
  assert.equal(w.list().list.length, 2, "a quiet read while off isn't a start");
  assert.equal(w.list().now, null);
  assert.deepEqual([l[0].reached, l[0].minutes, l[0].need], [null, 18, "heat"]);
  w.feed(snap(90, 3, 70));           // on, already between the set temperatures
  assert.equal(w.list().list[0].minutes, 0);
});

test("a quick turn on adds an on and off to that day only, and joins times it overlaps", () => {
  const A = [1, 1, 1, 1, 1, 1, 1].map(Boolean), base = [{ hour: 3, min: 0, on: true, days: A }, { hour: 12, min: 0, on: false, days: A }];
  const k = (l) => l.map((b) => `${b.on ? "on" : "off"} ${b.hour}:${String(b.min).padStart(2, "0")} ${b.days.map((x) => (x ? 1 : 0)).join("")}`);
  assert.deepEqual(k(withRun(base, 2, 14 * 60 + 5, 14 * 60 + 35)), ["on 3:00 1111111", "off 12:00 1111111", "on 14:05 0010000", "off 14:35 0010000"]);
  assert.deepEqual(k(withRun(base, 2, 11 * 60, 12 * 60 + 30)), ["on 3:00 1111111", "off 12:00 1101111", "off 12:30 0010000"], "runs past the off time");
  assert.deepEqual(k(withRun(base, 2, 23 * 60, 1440)), ["on 3:00 1111111", "off 12:00 1111111", "on 23:00 0010000"], "past midnight it stays on into the next day");
  assert.deepEqual(k(withRun(withRun(base, 2, 23 * 60, 1440), 3, 0, 30, false)), ["off 0:30 0001000", "on 3:00 1111111", "off 12:00 1111111", "on 23:00 0010000"]);
  assert.deepEqual(k(withRun(base, 4, 5 * 60, 6 * 60)), k(base), "already on: nothing changes");
});

test("special days can be any day the door rules know: holidays, your own dates, events (HVAC events too)", () => {
  const p = clean({ mode: "show", regular: [], kinds: [{ name: "Pesach and events", days: ["pesach1", "chol_any", "type:Wedding", "hd:x1", "ev:e9", "<b>", "bad key!"], times: [on(C("05:00"))] }] }, new Set(["pesach1", "chol_any", "type:Wedding", "hd:x1", "ev:e9"]));
  assert.deepEqual(p.kinds[0].days, ["pesach1", "chol_any", "type:Wedding", "hd:x1", "ev:e9"]);
  assert.throws(() => clean({ kinds: [{ name: "Nothing", days: ["<b>"] }] }), /at least one kind of day/);
  const { _t: { fits } } = req("./lib/ahuplan.js");
  assert.equal(fits("type:Wedding", { w: 2, keys: ["type@hvac:Wedding"] }), true, "an event kept to HVAC");
  assert.equal(fits("type:Wedding", { w: 2, keys: ["type@doors:Wedding"] }), false, "an event kept to the doors");
  assert.equal(fits("pesach1", { w: 4, keys: ["pesach1", "yt_any"] }), true);
});
