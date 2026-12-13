"use strict";
// How long the air handler takes from turning on until the room (return air) reaches its set
// temperature, every start, kept a year. Fed by the 2 minute readings log; read only.
// On: status (481) isn't 5 (Off). Cooling start: room above "RA Clg StPt" (485), done when at or
// below it. Heating start: room below "RA Htg StPt" (486), done when at or above it.
const fs = require("fs");

const KEEP = 400;   // starts kept

function createAhuWarm({ file, log = () => {} }) {
  let st = { list: [], cur: null, was: null };
  try { st = { ...st, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch { /* first run */ }
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(st)); } catch (e) { log("warn", "air handler warm up log: " + e.message); } };
  const add = (x) => { st.list.push(x); if (st.list.length > KEEP) st.list = st.list.slice(-KEEP); };

  function feed(snap) {
    const h = (snap && snap.h) || {};
    if (h[481] == null || h[417] == null || h[485] == null || h[486] == null) return;   // part of the unit didn't answer
    const t = snap.t, on = h[481] !== 5, ra = h[417] / 10, clg = h[485] / 10, htg = h[486] / 10;
    if (on && st.was === false) {
      const need = ra > clg ? "cool" : ra < htg ? "heat" : "";
      if (!need) add({ start: t, reached: t, minutes: 0, from: ra, to: ra, target: null, need: "" });
      else st.cur = { start: t, from: ra, need, target: need === "cool" ? clg : htg };
    } else if (st.cur && on) {
      const c = st.cur, target = c.need === "cool" ? clg : htg;
      if ((c.need === "cool" && ra <= target) || (c.need === "heat" && ra >= target)) {
        add({ start: c.start, reached: t, minutes: Math.round((t - c.start) / 60e3), from: c.from, to: ra, target, need: c.need });
        st.cur = null;
      }
    } else if (st.cur && !on) {
      const c = st.cur;
      add({ start: c.start, reached: null, stopped: t, minutes: Math.round((t - c.start) / 60e3), from: c.from, to: ra, target: c.target, need: c.need });
      st.cur = null;
    }
    st.was = on;
    save();
  }
  // newest first
  function list(n = 30) { return { list: st.list.slice(-n).reverse(), now: st.cur ? { ...st.cur, minutes: Math.round((Date.now() - st.cur.start) / 60e3) } : null }; }
  return { feed, list };
}

module.exports = { createAhuWarm };
