"use strict";
// The air handler report: built from the readings log (one file per day, a whole copy first, then
// what changed every 2 minutes). For each day: the room, humidity and outside, how long the unit
// ran, cooled, heated and dried, when it turned on and off, the compressors, and the unit clock.
// Plus the readings every 15 minutes with plain names, and the changes made to the settings.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const time = require("./time");
const { _t: { temp, pct, signed, clockOff, STATUS }, CIRCUIT, CIRCUIT_BASE } = require("./ahu");

const STEP = 5 * 60e3;        // a reading counts for at most 5 minutes (the log reads every 2)
const SLOT = 15 * 60e3;       // the readings table: every 15 minutes
const FRESH = 10 * 60e3;      // a 15 minute row needs a reading from the 10 minutes before it
const MAX_DAYS = 31;
const CACHE = new Map(), CACHE_MAX = 500;   // finished days, by folder, date and step
const SHORT_RUN = 5 * 60e3;   // a compressor run shorter than this is a short run

const addDays = (d, n) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const circ = (h, n, key) => { const x = CIRCUIT.find((c) => c.key === key), w = h[CIRCUIT_BASE[n] + x.at]; return w == null ? null : x.f === "t" ? temp(w) : Math.round(signed(w)) / 10; };

// what a reading says, in plain names
function readingOf(h, t) {
  const v = (a, f) => (h[a] == null ? null : f(h[a]));
  return {
    t, room: v(417, temp), roomRH: v(434, pct), supply: v(100, temp), afterCoil: v(422, temp), outside: v(442, temp), outsideRH: v(446, pct),
    status: h[481] == null ? null : h[481], statusText: STATUS[h[481]] || "", fan: v(596, pct), cool: v(485, temp), heat: v(486, temp),
    c1: { speed: circ(h, 0, "speed"), suction: circ(h, 0, "suctionPsi"), discharge: circ(h, 0, "dischargePsi"), superheat: circ(h, 0, "superheat") },
    c2: { speed: circ(h, 1, "speed"), suction: circ(h, 1, "suctionPsi"), discharge: circ(h, 1, "dischargePsi"), superheat: circ(h, 1, "superheat") },
    clockOff: clockOff({ y: h[670], mo: h[671], d: h[672], h: h[673], mi: h[674], s: h[675] }, t),
  };
}

// one day's readings, in order, from its log file
function dayReadings(dir, date) {
  let text = "";
  try { text = fs.readFileSync(path.join(dir, `${date}.jsonl`), "utf8"); }
  catch { try { text = zlib.gunzipSync(fs.readFileSync(path.join(dir, `${date}.jsonl.gz`))).toString("utf8"); } catch { return []; } }   // older days are compressed
  const h = {}, out = [];
  for (const line of text.split("\n")) {
    if (!line) continue; let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.full) for (const k of Object.keys(h)) delete h[k];
    Object.assign(h, e.h || {});
    out.push(readingOf(h, e.t));
  }
  return out;
}

const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
function stats(list, key) {
  let min = null, max = null, sum = 0, w = 0;
  for (const { r, dt } of list) { const x = r[key]; if (x == null) continue; if (min === null || x < min) min = x; if (max === null || x > max) max = x; sum += x * dt; w += dt; }
  return { min, max, avg: w ? round1(sum / w) : null };
}

function buildReport({ dir, from, to, changes = [], now = Date.now(), slot = SLOT, max = MAX_DAYS }) {
  const today = time.localDate(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(to))) throw new Error("Pick the dates for the report.");
  if (to > today) to = today;
  if (from > to) throw new Error("The first day is after the last day.");
  let n = 0; for (let d = from; d <= to; d = addDays(d, 1)) if (++n > max) throw new Error(`Pick at most ${max} days.`);
  const days = [], rows = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const start = time.localToUtc(d, 0), end = Math.min(time.localToUtc(addDays(d, 1), 0), now);
    // a finished day never changes: keep it, so 90 days and its comparison stay quick
    const key = `${dir}|${d}|${slot}`, done = end < now, hit = done && CACHE.get(key);
    if (hit) { days.push(hit.day); for (const r of hit.rows) rows.push(r); continue; }
    const rowsAt = rows.length;
    const rs = dayReadings(dir, d).filter((r) => r.t >= start && r.t < end);
    const timed = rs.map((r, i) => ({ r, dt: Math.max(0, Math.min((i + 1 < rs.length ? rs[i + 1].t : end) - r.t, STEP)) }));
    const hrs = (f) => round1(timed.reduce((s, x) => s + (f(x.r) ? x.dt : 0), 0) / 3600e3);
    // on and off times: when the fan started and stopped
    const onOff = []; let was = null;
    for (const r of rs) { const on = r.fan == null ? null : r.fan > 0; if (on === null) continue; if (was !== null && on !== was) onOff.push({ t: r.t, on }); was = on; }
    // the unit clock: when it went more than 5 minutes off, and when it was right again
    const clock = []; let off = false;
    for (const r of rs) { const bad = r.clockOff != null && Math.abs(r.clockOff) > 5; if (bad !== off) clock.push({ t: r.t, off: bad ? r.clockOff : 0 }); off = bad; }
    // each run: when it started and stopped (stop null: still on at the end of the readings)
    const runsOf = (f) => { const out = []; let st = null; for (const r of rs) { const on = f(r); if (on == null) continue; if (on && st == null) st = r.t; else if (!on && st != null) { out.push([st, r.t]); st = null; } } if (st != null) out.push([st, null]); return out; };
    const runs = { cool: runsOf((r) => (r.status == null ? null : r.status === 3)), heat: runsOf((r) => (r.status == null ? null : r.status === 2)),
      c1: runsOf((r) => (r.c1.speed == null ? null : r.c1.speed > 0)), c2: runsOf((r) => (r.c2.speed == null ? null : r.c2.speed > 0)) };
    // each compressor's average speed while it ran, and its runs shorter than 5 minutes (hard on a compressor)
    const spd = (k) => { let a = 0, w = 0; for (const x of timed) { const v = x.r[k].speed; if (v > 0) { a += v * x.dt; w += x.dt; } } return w ? Math.round(a / w) : null; };
    const short = (list) => list.filter(([a, b]) => b != null && b - a < SHORT_RUN).length;
    days.push({
      date: d, readings: rs.length, covered: hrs(() => true), speed: { c1: spd("c1"), c2: spd("c2") }, short: { c1: short(runs.c1), c2: short(runs.c2) },
      room: stats(timed, "room"), roomRH: stats(timed, "roomRH"), outside: stats(timed, "outside"), outsideRH: stats(timed, "outsideRH"), supply: stats(timed, "supply"),
      hours: { on: hrs((r) => r.fan > 0), cooling: hrs((r) => r.status === 3), heating: hrs((r) => r.status === 2), drying: hrs((r) => r.status === 4), fanOnly: hrs((r) => r.status === 1),
        c1: hrs((r) => r.c1.speed > 0), c2: hrs((r) => r.c2.speed > 0) },
      startedOn: rs.length ? rs[0].fan > 0 : null, onOff, clock, runs,
      setpoints: rs.length ? { cool: rs[rs.length - 1].cool, heat: rs[rs.length - 1].heat } : null,
    });
    let i = 0;
    // slot 0: every reading as it was taken (the download for a day or two)
    if (!slot) for (const r of rs) rows.push(r);
    else for (let s = start; s < end; s += slot) {
      while (i + 1 < rs.length && rs[i + 1].t <= s) i++;
      const r = rs[i];
      if (r && r.t <= s && s - r.t <= FRESH) rows.push({ ...r, t: s });
    }
    if (done) { CACHE.set(key, { day: days[days.length - 1], rows: rows.slice(rowsAt) }); if (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value); }
  }
  const lo = time.localToUtc(from, 0), hi = time.localToUtc(addDays(to, 1), 0);
  return { from, to, made: now, days, rows, changes: changes.filter((c) => c.at >= lo && c.at < hi).sort((a, b) => a.at - b.at) };
}

// the report as a spreadsheet, with plain names
const ny = (t) => new Date(t).toLocaleString("en-US", { timeZone: "America/New_York", hour12: false }).replace(",", "");
const cell = (x) => (x == null ? "" : /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x));
function reportCsv(r) {
  const head = ["Time", "Room °F", "Room humidity %", "Supply air °F", "Air after the coil °F", "Outside °F", "Outside humidity %", "Status", "Supply fan %", "Cooling setpoint °F", "Heating setpoint °F",
    "Compressor 1 speed %", "Compressor 1 suction psi", "Compressor 1 discharge psi", "Compressor 1 superheat °F", "Compressor 2 speed %", "Compressor 2 suction psi", "Compressor 2 discharge psi", "Compressor 2 superheat °F", "Unit clock off (minutes)"];
  const out = [head.join(",")];
  for (const x of r.rows) out.push([ny(x.t), x.room, x.roomRH, x.supply, x.afterCoil, x.outside, x.outsideRH, x.statusText, x.fan, x.cool, x.heat,
    x.c1.speed, x.c1.suction, x.c1.discharge, x.c1.superheat, x.c2.speed, x.c2.suction, x.c2.discharge, x.c2.superheat, x.clockOff].map(cell).join(","));
  if (r.changes.length) {
    out.push("", "Changes", "Time,Setting,From,To,By,Where");
    for (const c of r.changes) out.push([ny(c.at), c.name, c.fromText, c.toText, c.by, c.where].map(cell).join(","));
  }
  // every setting's value at the last reading, so one download shows where everything stands
  if (r.settings && r.settings.list.length) {
    out.push("", "Settings now (read " + ny(r.settings.at) + ")", "Setting,Value,Name on the unit's screen");
    for (const x of r.settings.list) out.push([x.name, x.value, x.unit].map(cell).join(","));
  }
  return out.join("\n") + "\n";
}

// the Stats page: a day (every 5 minutes), a week (every 15) or 30 days (every hour), with each day's
// hours and ranges. Rows are short lists to keep it small:
// [time, room, room humidity, outside, outside humidity, status, compressor 1 speed, compressor 2 speed, cool set point, heat set point]
// the days before, to compare with: totals and averages (null when too few days have readings)
function summary(days) {
  const have = days.filter((d) => d.readings > 0); if (have.length < Math.ceil(days.length / 2)) return null;
  const sum = (f) => have.reduce((a, d) => a + (f(d) || 0), 0), wavg = (k) => { let a = 0, w = 0; for (const d of have) if (d[k] && d[k].avg != null) { a += d[k].avg * (d.covered || 1); w += d.covered || 1; } return w ? round1(a / w) : null; };
  return { days: have.length, on: round1(sum((d) => d.hours.on)), heating: round1(sum((d) => d.hours.heating)), room: wavg("room"), roomRH: wavg("roomRH"),
    starts: Object.fromEntries(["cool", "heat", "c1", "c2"].map((k) => [k, sum((d) => d.runs[k].length)])) };
}
const RANGES = { day: { days: 1, slot: 5 * 60e3 }, week: { days: 7, slot: SLOT }, month: { days: 30, slot: 60 * 60e3 }, custom: {} };
const YEAR = 366;
// a longer time gets fewer points, so the page stays quick: a week every 15 minutes, a year every 6 hours
const slotFor = (n) => (n <= 7 ? SLOT : n <= 31 ? 60 * 60e3 : n <= 120 ? 3 * 60 * 60e3 : 6 * 60 * 60e3);
const daysBetween = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 864e5) + 1;
// date: the last day shown (today when empty). from: the first day, for custom. cmp: the last day of the days to compare with (the days just before when empty)
function buildStats({ dir, range = "week", date, from: cFrom, cmp, now = Date.now() }) {
  let R = RANGES[range]; if (!R) throw new Error("Pick day, week, 30 days or custom.");
  const today = time.localDate(now);
  if (!date) date = today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error("Pick a day.");
  if (date > today) date = today;
  if (range === "custom") {
    if (!cFrom) cFrom = addDays(date, -89);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(cFrom))) throw new Error("Pick the first day.");
    if (cFrom > date) throw new Error("The first day is after the last day.");
    const n = daysBetween(cFrom, date); if (n > YEAR) throw new Error("Pick at most a year.");
    R = { days: n, slot: slotFor(n) };
  }
  const from = addDays(date, -(R.days - 1));
  const r = buildReport({ dir, from, to: date, now, slot: R.slot, max: R.days });
  if (cmp && !/^\d{4}-\d{2}-\d{2}$/.test(String(cmp))) throw new Error("Pick a day to compare with.");
  if (cmp > today) cmp = today;
  const pTo = cmp || addDays(r.from, -1), pFrom = addDays(pTo, -(R.days - 1));
  return {
    range, from: r.from, to: r.to, today, slot: R.slot,
    days: r.days.map((d) => ({ date: d.date, readings: d.readings, covered: d.covered, room: d.room, roomRH: d.roomRH, outside: d.outside, hours: d.hours, startedOn: d.startedOn, onOff: d.onOff,
      speed: d.speed, short: d.short, supply: d.supply,
      starts: Object.fromEntries(Object.entries(d.runs).map(([k, v]) => [k, v.length])),
      longest: Object.fromEntries(Object.entries(d.runs).map(([k, v]) => [k, v.reduce((m, [a, b]) => Math.max(m, (b == null ? Math.min(now, time.localToUtc(addDays(d.date, 1), 0)) : b) - a), 0)])), ...(range === "day" ? { runs: d.runs } : {}) })),
    rows: r.rows.map((x) => [x.t, x.room, x.roomRH, x.outside, x.outsideRH, x.status, x.c1.speed, x.c2.speed, x.cool, x.heat, x.supply]),
    prev: range === "day" ? null : (() => { const p = summary(buildReport({ dir, from: pFrom, to: pTo, now, slot: 864e5, max: R.days }).days); return p && { ...p, from: pFrom, to: pTo, picked: !!cmp }; })(),
  };
}

module.exports = { buildReport, buildStats, reportCsv, dayReadings, readingOf, slotFor, daysBetween, YEAR, _t: { addDays, STEP, SLOT, FRESH, MAX_DAYS } };
