"use strict";
// A made up history for the air handler's readings log: one file per day, a reading every 2 minutes,
// in the same form the box keeps (a whole copy first, then what changed). Used by the Stats tests and
// for screenshots. Days: the last `days` days up to `now`. Same numbers every time (fixed seed).
const fs = require("fs");
const path = require("path");
const nyDay = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
const nyHour = (t) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit", weekday: "short" }).formatToParts(t).map((x) => [x.type, x.value])); return { h: +p.hour + +p.minute / 60, wd: p.weekday }; };
function writeHistory(dir, { days = 7, now = Date.now() } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const w = (x) => { const v = Math.round(x * 10); return v < 0 ? v + 65536 : v; };
  const step = 2 * 60e3, start = Math.floor((now - days * 864e5) / step) * step;
  let room = 67.5, st = 0, lastDay = "", last = null;
  for (let t = start; t <= now; t += step) {
    const day = nyDay(t); if (day < nyDay(now - (days - 1) * 864e5)) continue;
    const { h, wd } = nyHour(t), fri = wd === "Fri", sat = wd === "Sat";
    const on = sat ? h >= 18.5 && h < 23.5 : fri ? h >= 6 && h < 15.5 : (h >= 6 && h < 9.5) || (h >= 16 && h < 23.5);
    const out = 49 + 7 * Math.sin(((h - 9) / 24) * 2 * Math.PI) + rnd() * 1.2, busy = on && h >= 19 && h < 22.5;
    let ns = 5;
    if (on) { if (room < 67.5 || (st === 2 && room < 69)) ns = 2; else if (room > 72.6 || busy) ns = 3; else if (st === 4 ? rnd() < 0.85 : rnd() < 0.06) ns = 4; else ns = 1; }
    st = ns;
    const tgt = on ? (st === 3 ? 71.4 : st === 2 ? 70 : room + (busy ? 0.2 : 0.02)) : Math.max(61.5, room - 0.02);
    room += (tgt - room) * 0.05 + (rnd() - 0.5) * 0.06 + (busy && st !== 3 ? 0.1 : 0);
    const rh = on ? (st === 3 || st === 4 ? 44 : 52) + rnd() * 5 + (busy ? 6 : 0) : 55 + rnd() * 4;
    const c1 = st === 3 ? 60 + rnd() * 30 : st === 4 ? 40 : 0, c2 = st === 3 && busy && rnd() < 0.6 ? 55 + rnd() * 20 : 0;
    const hh = { 417: w(room), 434: w(rh), 442: w(out), 446: w(62 + 10 * Math.cos(((h - 5) / 24) * 2 * Math.PI)), 481: st, 596: w(on ? 90 : 0), 485: w(73), 486: w(65), 100: w(on ? 60 : room), 422: w(on ? 64 : room), 1007: w(c1), 2007: w(c2) };
    const file = path.join(dir, day + ".jsonl");
    if (day !== lastDay) { fs.writeFileSync(file, JSON.stringify({ t, full: true, h: hh }) + "\n"); lastDay = day; }
    else { const ch = {}; for (const k of Object.keys(hh)) if (hh[k] !== last[k]) ch[k] = hh[k]; fs.appendFileSync(file, JSON.stringify({ t, h: ch }) + "\n"); }
    last = hh;
  }
}
module.exports = { writeHistory };
