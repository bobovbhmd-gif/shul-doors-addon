"use strict";
// The air handler readings log (read only). Every few minutes Shul Manager reads every value the
// unit shares and keeps what changed, one file per day, a year (days older than 35 are compressed). The log, the ranges and
// "mark now, change one thing on the unit's own screen, see what moved" are how each value gets
// its name. Nothing here ever writes to the unit.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const ZIP_AFTER = 35;   // days: older day files are kept compressed (.jsonl.gz), about a tenth of the size

// names confirmed against the unit's own screens (see the handover notes)
const KNOWN = {
  h100: "Supply air", h417: "Return air (the room)", h442: "Outside (Ambient on the unit)", h422: "Air after the coil",
  h434: "Room humidity", h438: "Room dew point", h446: "Outside humidity", h450: "Outside dew point",
  h481: "Status (3 Cooling, 5 Off)", h596: "Supply fan now (Supply Fan output)",
  // the gas unit's roof exhaust and energy wheel (checked on its screen Dec 15)
  h454: "Air after the wheel (gas unit, ERW SA Exit)", h458: "Exhaust air (gas unit, ERW EA Exit)",
  h610: "Exhaust fan now (gas unit)", h644: "Exhaust damper now (gas unit)",
  // settings, named as on the unit's own setup screens (checked Dec 12)
  h477: "Heating Mode StPt (Start Set Up)", h478: "Cooling Mode StPt (Start Set Up)", h479: "Dehum Mode StPt (Start Set Up)",
  h503: "SA Htg StPt", h504: "SA Clg StPt", h577: "Reheat StPt",
  h482: "Evap Out StPt", h483: "Room Clg StPt", h484: "Room Htg StPt",
  h485: "RA Clg StPt: keeps the room at this", h486: "RA Htg StPt",
  h487: "Htg Rst Max", h488: "Htg Rst Min", h489: "Clg Rst Max", h490: "Clg Rst Min",
  h698: "Humidity StPt", h950: "Alarm Inhibit Delay", h963: "Fan Start Delay",
  h578: "SA Fan Spd (setting)", h580: "SA Fan Min", h582: "SA Fan Max",
  h626: "Econ Enbl Stpt", h627: "OA Dmpr Min", h628: "OA Dmpr Pos (setting)", h629: "OA Dmpr Max",
  h633: "RA Dmpr Min", h634: "RA Dmpr Pos (setting)", h635: "RA Dmpr Max",
  h646: "Return air damper now (RA Damper output)", h642: "Fresh air damper now (OA Damper output)", h982: "Back Up Htg StPt",
  h670: "Unit clock: year", h671: "Unit clock: month", h672: "Unit clock: day",
  h673: "Unit clock: hour", h674: "Unit clock: minute", h675: "Unit clock: second", h215: "Active on/off times",
};
// the two compressor circuits, in the points list's order (see CIRCUIT in ahu.js)
for (const [n, base] of [[1, 1000], [2, 2000]]) for (const x of require("./ahu").CIRCUIT) KNOWN["h" + (base + x.at)] = `Compressor ${n}: ${x.name}`;
for (let i = 0; i < 16; i++) { KNOWN["h" + (216 + i * 3)] = `On/off time ${i + 1}: hour`; KNOWN["h" + (217 + i * 3)] = `On/off time ${i + 1}: minute`; KNOWN["h" + (218 + i * 3)] = `On/off time ${i + 1}: on or off`; }

const nyDay = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(t);

function createAhuLog({ ahu, dir, keepDays = 366, log = () => {}, labels = () => ({}) }) {
  fs.mkdirSync(dir, { recursive: true });
  const f = (n) => path.join(dir, n);
  const rd = (n, d) => { try { return JSON.parse(fs.readFileSync(f(n), "utf8")); } catch { return d; } };
  const wr = (n, v) => fs.writeFileSync(f(n), JSON.stringify(v));
  const KS = ["h", "i", "c", "d"], KNAME = { h: "holding", i: "input", c: "coil", d: "discrete" };
  let last = rd("last.json", null), stats = rd("stats.json", { since: 0 }), mark = rd("mark.json", null);
  let busy = false, lastErr = "", fullDay = "";

  function note(kind, a, v, t, changed) {
    const sk = stats[kind] || (stats[kind] = {}), st = sk[a] || (sk[a] = { min: v, max: v, n: 0, at: 0 });
    if (v < st.min) st.min = v; if (v > st.max) st.max = v;
    if (changed) { st.n++; st.at = t; }
  }
  async function tick() {
    if (busy || !ahu.configured()) return null;
    busy = true;
    try {
      const snap = await ahu.scanAll(), t = snap.t, day = nyDay(t), file = `${day}.jsonl`;
      if (!stats.since) stats.since = t;
      // a whole copy starts each day, and again after each restart (so the values that never move are always in the log)
      const fresh = !fs.existsSync(f(file)) || fullDay !== day, ch = {};
      let any = false;
      for (const kind of KS) for (const [a, v] of Object.entries(snap[kind] || {})) {
        const was = last && last[kind] ? last[kind][a] : undefined, changed = was !== undefined && was !== v;
        note(kind, a, v, t, changed);
        if (changed) { (ch[kind] || (ch[kind] = {}))[a] = v; any = true; }
      }
      if (fresh) fs.appendFileSync(f(file), JSON.stringify({ t, full: true, h: snap.h, i: snap.i, c: snap.c, d: snap.d }) + "\n");   // each day starts whole
      else if (any) fs.appendFileSync(f(file), JSON.stringify({ t, ...ch }) + "\n");
      if (fresh) fullDay = day;
      last = snap; wr("last.json", last); wr("stats.json", stats); lastErr = "";
      // keep a year; compress the days older than 35
      const cut = nyDay(t - keepDays * 864e5), zcut = nyDay(t - ZIP_AFTER * 864e5);
      for (const n of fs.readdirSync(dir)) {
        if (!/^\d{4}-\d{2}-\d{2}\.jsonl(\.gz)?$/.test(n)) continue;
        if (n.slice(0, 10) < cut) { fs.unlinkSync(f(n)); continue; }
        if (n.endsWith(".jsonl") && n.slice(0, 10) < zcut) { fs.writeFileSync(f(n + ".gz"), zlib.gzipSync(fs.readFileSync(f(n)))); fs.unlinkSync(f(n)); }
      }
      return snap;
    } catch (e) { lastErr = e.message; log("warn", "air handler log: " + e.message); return null; }
    finally { busy = false; }
  }

  // every value that is not zero, ever changed, or has a name; mirrors (same history as one
  // listed earlier) are folded under it
  function regs() {
    const out = [], L = labels() || {}, first = new Map();
    if (!last) return { since: stats.since || null, at: null, mark: mark && { t: mark.t }, error: lastErr, regs: [] };
    for (const kind of KS) {
      const addrs = Object.keys(last[kind] || {}).map(Number).sort((x, y) => x - y);
      for (const a of addrs) {
        const v = last[kind][a], st = (stats[kind] || {})[a] || { min: v, max: v, n: 0, at: 0 }, key = kind + a;
        const lab = L[key] || {}, name = lab.name || KNOWN[key] || "";
        if (!v && !st.n && !name) continue;
        const r = { k: kind, a, v, min: st.min, max: st.max, n: st.n, at: st.at || null, name, known: !!KNOWN[key], ok: !!lab.ok };
        if (mark && mark[kind] && mark[kind][a] !== undefined && mark[kind][a] !== v) r.was = mark[kind][a];
        if (st.n) {
          const sig = `${kind}|${v}|${st.min}|${st.max}|${st.n}`;
          if (first.has(sig) && !lab.name && !KNOWN[key]) { first.get(sig).also.push(a); continue; }
          r.also = []; first.set(sig, r);
        }
        out.push(r);
      }
    }
    return { since: stats.since || null, at: last.t, mark: mark && { t: mark.t }, error: lastErr, gaps: last.gaps || [], noAnswer: last.noAnswer || [], regs: out };
  }
  function setMark() { if (!last) return null; mark = { t: last.t, h: last.h, i: last.i, c: last.c, d: last.d }; wr("mark.json", mark); return mark.t; }
  function clearMark() { mark = null; try { fs.unlinkSync(f("mark.json")); } catch { /* none */ } }

  // the changes as a spreadsheet: time, kind, register, value, value / 10, name
  function csv(days = 7) {
    const L = labels() || {}, rows = ["time,kind,register,value,value_div_10,name"];
    const from = nyDay(Date.now() - (days - 1) * 864e5);
    const files = fs.readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n) && n.slice(0, 10) >= from).sort();
    const ny = (t) => new Date(t).toLocaleString("en-US", { timeZone: "America/New_York", hour12: false }).replace(",", "");
    for (const n of files) for (const line of fs.readFileSync(f(n), "utf8").split("\n")) {
      if (!line) continue; let e; try { e = JSON.parse(line); } catch { continue; }
      for (const kind of KS) for (const [a, v] of Object.entries(e[kind] || {})) {
        if (e.full && !v) continue;   // a day's first full copy: leave out the zeros
        const key = kind + a, nm = ((L[key] || {}).name || KNOWN[key] || "").replace(/[",\n]/g, " ");
        rows.push(`${ny(e.t)},${KNAME[kind]},${a},${v},${kind === "h" || kind === "i" ? v / 10 : ""},${nm}`);
      }
    }
    return rows.join("\n") + "\n";
  }
  return { tick, regs, setMark, clearMark, csv, lastSnap: () => last, dir };
}

module.exports = { createAhuLog, KNOWN, _t: { nyDay } };
