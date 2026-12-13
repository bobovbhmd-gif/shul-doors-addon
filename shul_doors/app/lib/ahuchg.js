"use strict";
// Who changed what on the air handler: every setting changed from Shul Manager or the contractor's
// page (who, old to new), and every setting that changed on the unit itself (its own screen, or
// anything else that isn't Shul Manager), found by comparing each reading with the one before.
// Kept a year, one line per change.
const fs = require("fs");
const { SETTINGS, SET_BY_REG, setVal, showVal } = require("./ahu");

const KEEP = 400 * 864e5;
const OURS = 10 * 60e3;     // a change Shul Manager wrote is "ours" for 10 minutes, so it isn't counted again as made at the unit

function createAhuChanges({ file, log = () => {} }) {
  const writes = new Map();   // reg -> { at, word } of Shul Manager's own writes
  function add(c) {
    const e = { at: c.at || Date.now(), key: c.key, name: c.name, from: c.from, to: c.to, fromText: c.fromText, toText: c.toText, by: c.by || "", where: c.where };
    try { fs.appendFileSync(file, JSON.stringify(e) + "\n"); } catch (err) { log("warn", "air handler change log: " + err.message); }
    return e;
  }
  // a change Shul Manager made (or tried): logged, and remembered so the next reading doesn't count it again
  function wrote({ key, before, after, ok, by, where, error }) {
    const x = SETTINGS.find((s) => s.key === key); if (!x) return null;
    if (ok) writes.set(x.reg, { at: Date.now(), value: after });
    if (!ok && before === after) return null;      // refused: nothing changed on the unit
    return add({ key, name: x.name, from: before, to: after, fromText: showVal(x, before), toText: showVal(x, after), by, where: where + (ok ? "" : " (didn't take: " + String(error || "").slice(0, 80) + ")") });
  }
  // compare a reading with the one before; settings that moved without Shul Manager were changed at the unit
  function detect(prevH, h, at = Date.now()) {
    const found = [];
    if (!prevH || !h) return found;
    for (const [reg, x] of Object.entries(SET_BY_REG)) {
      const a = prevH[reg], b = h[reg];
      if (a == null || b == null || a === b) continue;
      const from = setVal(x, a), to = setVal(x, b), w = writes.get(+reg);
      if (w && at - w.at < OURS && w.value === to) continue;
      found.push(add({ at, key: x.key, name: x.name, from, to, fromText: showVal(x, from), toText: showVal(x, to), by: "", where: "At the unit" }));
    }
    return found;
  }
  function list(days = 30) {
    const since = Date.now() - days * 864e5, out = [];
    let text = ""; try { text = fs.readFileSync(file, "utf8"); } catch { return out; }
    for (const line of text.split("\n")) { if (!line) continue; try { const e = JSON.parse(line); if (e.at >= since) out.push(e); } catch { /* bad line */ } }
    return out.reverse().sort((a, b) => b.at - a.at);   // newest first; the same moment keeps the later line first
  }
  // keep a year
  function trim() {
    let text = ""; try { text = fs.readFileSync(file, "utf8"); } catch { return; }
    const cut = Date.now() - KEEP, keep = text.split("\n").filter((l) => { try { return JSON.parse(l).at >= cut; } catch { return false; } });
    if (keep.length < text.split("\n").filter(Boolean).length) fs.writeFileSync(file, keep.map((l) => l + "\n").join(""));
  }
  return { wrote, detect, list, trim, add };
}

module.exports = { createAhuChanges, _t: { OURS } };
