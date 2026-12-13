"use strict";
// The air handler's week plan. The unit's own clock knows only weekdays (16 on/off times, each with
// its days), so every night Shul Manager works out the coming 7 days by the Jewish calendar and
// candle lighting and writes them into the unit's times. The unit then runs by itself.
//
// A plan: { mode: "off" | "show" | "live", regular: [7 lists, Sunday first], kinds: [...] }
// A list of times: [{ on: true|false, at: { a: "clock", t: "HH:MM" } | { a: "candles"|"sunset"|"tzeis"|"havdalah", o: minutes } }]
// A kind of day: { id, name, days: [day keys], wd: [weekdays it may fall on, Sunday 0], closed, times }
// The first kind (in order) that fits a date sets that date's times; no kind: the regular week.
// Nothing here talks to the unit. No times are built in: the shul sets every time.

const DAY_KEYS = [
  ["shabbos", "Shabbos"], ["friday", "Friday"], ["yt_any", "Yom Tov (any day)"], ["erev_yt_any", "Erev Yom Tov"],
  ["erev_yk", "Erev Yom Kippur"], ["yk", "Yom Kippur"], ["rh", "Rosh Hashana"], ["erev_tisha_bav", "Erev Tisha B'Av"],
  ["tisha_bav", "Tisha B'Av"], ["chanuka", "Chanuka (erev Chanuka to day 7)"], ["zos_chanuka", "Zos Chanuka"],
  ["chol_any", "Chol Hamoed"], ["rc_any", "Rosh Chodesh"], ["fast_any", "Fast day"], ["purim", "Purim"],
];
const DAY_LABEL = Object.fromEntries(DAY_KEYS);
const ANCH = { candles: "candle lighting", sunset: "sunset", tzeis: "tzeis", havdalah: "havdalah" };
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Shabbos"];
const CHANUKA = ["erev_chanuka", "chanuka1", "chanuka2", "chanuka3", "chanuka4", "chanuka5", "chanuka6", "chanuka7"];

// the usual special days, in order, with no times yet (the shul fills them in)
const STARTER = [
  { id: "closed", name: "Mikva closed", days: ["yk", "tisha_bav"], wd: [], closed: true, times: [] },
  { id: "rh", name: "Rosh Hashana on a weekday", days: ["rh"], wd: [0, 1, 2, 3, 4, 5], times: [] },
  { id: "shabbos", name: "Shabbos and Yom Tov", days: ["shabbos", "yt_any"], wd: [], times: [] },
  { id: "erev_yk", name: "Erev Yom Kippur", days: ["erev_yk"], wd: [], times: [] },
  { id: "friday", name: "Friday and Erev Yom Tov", days: ["friday", "erev_yt_any"], wd: [], times: [] },
  { id: "chanuka", name: "Chanuka", days: ["chanuka"], wd: [0, 1, 2, 3, 4], times: [] },
];

function fits(key, info) {
  const k = new Set(info.keys);
  if (key === "shabbos") return info.w === 6;
  if (key === "friday") return info.w === 5;
  if (key === "rh") return k.has("rh1") || k.has("rh2");
  if (key === "chanuka") return CHANUKA.some((x) => k.has(x));
  // an event kept to HVAC counts here too
  return k.has(key) || k.has(String(key).replace(/^(ev|type):/, "$1@hvac:"));
}
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const ampm = (m) => { const h = Math.floor(m / 60), mi = m % 60; return `${h % 12 || 12}:${String(mi).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
// minutes from midnight of one time on one date, and in words
function minuteOf(at, info) {
  if (!at) return null;
  if (at.a === "clock") { const [h, m] = String(at.t || "").split(":").map(Number); return Number.isInteger(h) && Number.isInteger(m) ? h * 60 + m : null; }
  const z = info.z && info.z[at.a];
  return typeof z === "number" ? z + (+at.o || 0) : null;
}
function atText(at) {
  if (!at) return "";
  if (at.a === "clock") { const [h, m] = String(at.t || "0:0").split(":").map(Number); return ampm(h * 60 + m); }
  const o = +at.o || 0, n = Math.abs(o), w = n % 60 === 0 && n ? `${n / 60} hour${n === 60 ? "" : "s"}` : `${n} minute${n === 1 ? "" : "s"}`;
  return o ? `${w} ${o > 0 ? "after" : "before"} ${ANCH[at.a] || at.a}` : `at ${ANCH[at.a] || at.a}`;
}

// what one date runs: { kind, name, times: [{ min, on, how }], closed, warn }
function planDay(plan, info) {
  const kinds = (plan && plan.kinds) || [];
  for (const k of kinds) {
    if (!(k.days || []).some((d) => fits(d, info))) continue;
    if ((k.wd || []).length && !k.wd.includes(info.w)) continue;
    if (k.closed) return { kind: k.id, name: k.name, closed: true, times: [{ min: 0, on: false, how: "closed all day" }] };
    if (!(k.times || []).length) return { ...regularDay(plan, info), warn: `"${k.name}" has no times yet, so the regular times run.`, kind: k.id, name: k.name + " (not set yet)" };
    return { kind: k.id, name: k.name, times: timesOf(k.times, info) };
  }
  return regularDay(plan, info);
}
function regularDay(plan, info) {
  const list = ((plan && plan.regular) || [])[info.w] || [];
  return { kind: "regular", name: "Regular", times: timesOf(list, info) };
}
function timesOf(list, info) {
  return list.map((x) => ({ min: minuteOf(x.at, info), on: !!x.on, how: x.at && x.at.a !== "clock" ? atText(x.at) : "" }))
    .filter((x) => x.min != null && x.min >= 0 && x.min < 1440).sort((a, b) => a.min - b.min);
}

// the coming 7 days from `today` (YYYY-MM-DD), and the unit's times that run them
// engine: { info(date), addDays(date, n) }. Unit days are Monday first.
function planWeek(engine, plan, today) {
  const days = [];
  for (let n = 0; n < 7; n++) {
    const date = engine.addDays(today, n), info = engine.info(date);
    days.push({ date, w: info.w, candles: info.z && info.z.candles, ...planDay(plan, info) });
  }
  // a day with no times stays the way the day before ended (the unit keeps its state): say so
  let on = null;
  for (let n = 1; n <= 7 && on == null; n++) { const t = planDay(plan, engine.info(engine.addDays(today, -n))).times; if (t.length) on = t[t.length - 1].on; }
  for (const d of days) { d.startOn = !!on; if (d.times.length) on = d.times[d.times.length - 1].on; }
  const map = new Map();
  for (const d of days) for (const t of d.times) {
    const key = `${t.min}|${t.on}`;
    if (!map.has(key)) map.set(key, { hour: Math.floor(t.min / 60), min: t.min % 60, on: t.on, days: [false, false, false, false, false, false, false] });
    map.get(key).days[(d.w + 6) % 7] = true;
  }
  const bands = [...map.values()].sort((a, b) => a.hour * 60 + a.min - (b.hour * 60 + b.min) || (a.on === b.on ? 0 : a.on ? 1 : -1));
  const error = bands.length > 16 ? `The coming week needs ${bands.length} times, and the unit holds 16. Use fewer different times.` : bands.length ? "" : "The coming week has no times. Set the regular week first.";
  return { from: today, days, bands, error, warnings: days.filter((d) => d.warn).map((d) => d.warn).filter((x, i, a) => a.indexOf(x) === i) };
}

// the special days coming up (next `n` days), each run of dates that a kind fits as one line:
// { name, from, to, closed, times (of the first date), warn }
function upcoming(engine, plan, today, n = 60) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const date = engine.addDays(today, i), info = engine.info(date), d = planDay(plan, info);
    if (d.kind === "regular") continue;
    const last = out[out.length - 1];
    if (last && last.kind === d.kind && last.to === engine.addDays(date, -1)) { last.to = date; continue; }
    out.push({ kind: d.kind, name: d.name, from: date, to: date, closed: !!d.closed, times: d.closed ? [] : d.times, warn: !!d.warn });
  }
  // Shabbos every week is not news: keep a kind that fits only Shabbos or Friday out, unless it's a Yom Tov too
  return out.filter((x) => !(x.from === x.to && /^(shabbos|friday)$/.test(x.kind) && ![...engine.info(x.from).keys].some((k) => /^(yt_any|erev_yt_any|rh|yk|erev_yk)/.test(k))));
}

// does the unit already have these times? (order doesn't matter)
function bandKey(b) { return `${b.hour}:${b.min}:${b.on ? 1 : 0}:${b.days.map((x) => (x ? 1 : 0)).join("")}`; }
function sameBands(unit, want) {
  if (!unit || !want) return false;
  const a = unit.bands.slice(0, unit.count).map(bandKey).sort(), b = want.map(bandKey).sort();
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
// the unit's times now as a regular week (Sunday first), to start from
function regularFromUnit(unit) {
  const week = [[], [], [], [], [], [], []];
  if (!unit) return week;
  for (const b of unit.bands.slice(0, unit.count)) {
    if (!b.days) continue;
    b.days.forEach((on, d) => { if (on) week[(d + 1) % 7].push({ on: b.on, at: { a: "clock", t: hhmm(b.hour * 60 + b.min) } }); });
  }
  for (const l of week) l.sort((x, y) => x.at.t.localeCompare(y.at.t));
  return week;
}

// a plan from the page, checked
// known: every other day key the calendar has (holidays, your dates, events); without it only the common days
function clean(p, known) {
  const t = (l, where) => {
    if (!Array.isArray(l) || l.length > 8) throw new Error(`${where}: up to 8 times.`);
    return l.map((x, i) => {
      const at = x && x.at;
      if (!at) throw new Error(`${where}: time ${i + 1} has no time.`);
      if (at.a === "clock") { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(at.t))) throw new Error(`${where}: time ${i + 1} isn't a real time.`); return { on: !!x.on, at: { a: "clock", t: at.t } }; }
      if (!ANCH[at.a]) throw new Error(`${where}: time ${i + 1} has an unknown zman.`);
      const o = Math.round(+at.o || 0); if (Math.abs(o) > 600) throw new Error(`${where}: time ${i + 1} is too far from ${ANCH[at.a]}.`);
      return { on: !!x.on, at: { a: at.a, o } };
    });
  };
  const mode = ["off", "show", "live"].includes(p && p.mode) ? p.mode : "off";
  const regular = Array.from({ length: 7 }, (_, w) => t(((p && p.regular) || [])[w] || [], `Regular ${WD[w]}`));
  const kinds = ((p && p.kinds) || []).slice(0, 20).map((k, i) => {
    const name = String((k && k.name) || "").trim().slice(0, 60) || `Special days ${i + 1}`;
    // the common days above, or any day the door rules know: holidays and periods, your own dates, events
    const days = [...new Set((k.days || []).map(String).filter((d) => DAY_LABEL[d] || (known && known.has(d))))].slice(0, 40);
    if (!days.length) throw new Error(`${name}: pick at least one kind of day.`);
    const wd = (k.wd || []).map(Number).filter((w) => w >= 0 && w <= 6);
    return { id: String(k.id || "k" + i).slice(0, 20), name, days, wd: wd.length === 7 ? [] : [...new Set(wd)].sort(), closed: !!k.closed, times: k.closed ? [] : t(k.times || [], name) };
  });
  return { mode, regular, kinds };
}

// A quick turn on: the unit's times with the unit on from minute a to b (b exclusive, up to 1440) on
// unit day d (0 = Monday). The rest of that day, and the other days, run as before. A day with no
// times keeps the state the day before ended with (as the unit does).
function dayEvents(bands, d) { return bands.filter((b) => b.days && b.days[d]).map((b) => ({ min: b.hour * 60 + b.min, on: !!b.on })).sort((x, y) => x.min - y.min); }
function endState(bands, d) { for (let k = 0; k < 7; k++) { const ev = dayEvents(bands, (d + 7 - k) % 7); if (ev.length) return ev[ev.length - 1].on; } return false; }
// was: how the day before ended without the turn on (for the part of a turn on past midnight)
function withRun(bands, d, a, b, was) {
  const carry = endState(bands, (d + 6) % 7), ev = dayEvents(bands, d), on = new Array(1440);
  let s = was == null ? carry : was, j = 0;
  for (let m = 0; m < 1440; m++) { while (j < ev.length && ev[j].min === m) s = ev[j++].on; on[m] = s || (m >= a && m < b); }
  const want = []; s = carry;
  for (let m = 0; m < 1440; m++) if (on[m] !== s) { want.push({ min: m, on: on[m] }); s = on[m]; }
  // the other days keep their times; this day gets the new ones
  const out = bands.map((x) => ({ hour: x.hour, min: x.min, on: !!x.on, days: x.days.map((v, i) => (i === d ? false : !!v)) })).filter((x) => x.days.some(Boolean));
  for (const e of want) {
    const h = Math.floor(e.min / 60), mi = e.min % 60, f = out.find((x) => x.hour === h && x.min === mi && x.on === e.on);
    if (f) f.days[d] = true; else { const days = [false, false, false, false, false, false, false]; days[d] = true; out.push({ hour: h, min: mi, on: e.on, days }); }
  }
  return out.sort((x, y) => x.hour * 60 + x.min - (y.hour * 60 + y.min) || (x.on === y.on ? 0 : x.on ? 1 : -1));
}

module.exports = { planWeek, upcoming, withRun, planDay, sameBands, regularFromUnit, clean, atText, ampm, DAY_KEYS, STARTER, WD, _t: { fits, minuteOf, endState } };
