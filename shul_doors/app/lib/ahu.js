"use strict";
// The mikva air handler (Polar AHU, Siemens Climatix POL69), over Modbus TCP on the shul LAN.
// It reads the holding registers and reports temperatures, humidity and the unit's own time bands.
// It writes only two things, and only when a super admin asks: the unit's clock ("Set unit clock
// now", or by itself once that worked and the automatic fix is on) and the room's cooling and
// heating setpoints. Every write is read back.
//
// What was proven out on the unit (see the handoff notes):
//  - Modbus TCP, port 502, no login. All data is in holding registers (function 3).
//  - Analog values are the reading times 10: divide by 10 (temps in F, RH in %).
//  - A failed or open sensor reads as a large number near 65000 (the int16 is negative), e.g.
//    65496 = -40. Those are shown as "sensor fault", not as a real reading.
//  - The unit id is ignored (1-5 all return the same board), so any id works.
const net = require("net");
const time = require("./time");

// ----- a tiny Modbus TCP client (read holding, write holding). No third party code. -----
function modbusTcp({ host, port = 502, unitId = 1, timeoutMs = 4000 }) {
  let tid = 0;
  function request(fn, payload) {
    return new Promise((resolve, reject) => {
      const sock = new net.Socket(); let done = false, buf = Buffer.alloc(0);
      const id = (tid = (tid + 1) & 0xffff);
      const finish = (err, val) => { if (done) return; done = true; try { sock.destroy(); } catch { /* closed */ } err ? reject(err) : resolve(val); };
      sock.setTimeout(timeoutMs);
      sock.on("timeout", () => finish(new Error("The air handler didn't answer.")));
      sock.on("error", (e) => finish(new Error(e.code === "ECONNREFUSED" ? "The air handler refused the connection on this port." : e.message)));
      sock.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        if (buf.length < 9) return;
        const len = buf.readUInt16BE(4); if (buf.length < 6 + len) return;
        const fnByte = buf[7];
        if (fnByte & 0x80) return finish(new Error("Modbus error " + buf[8]));
        finish(null, buf.subarray(8, 6 + len));
      });
      sock.connect(port, host, () => {
        const head = Buffer.alloc(7);
        head.writeUInt16BE(id, 0); head.writeUInt16BE(0, 2); head.writeUInt16BE(payload.length + 2, 4); head[6] = unitId;
        sock.write(Buffer.concat([head, Buffer.from([fn]), payload]));
      });
    });
  }
  return {
    // read `count` holding registers from `start`; returns an array of unsigned 16-bit words
    async readHolding(start, count) {
      const p = Buffer.alloc(4); p.writeUInt16BE(start, 0); p.writeUInt16BE(count, 2);
      const body = await request(3, p); const n = body[0], out = [];
      for (let i = 0; i < n; i += 2) out.push(body.readUInt16BE(1 + i));
      return out;
    },
    // read `count` coils (function 1) or discrete inputs (function 2) from `start`; 0/1 values
    async readCoils(start, count, fn = 1) {
      const p = Buffer.alloc(4); p.writeUInt16BE(start, 0); p.writeUInt16BE(count, 2);
      const body = await request(fn, p), out = [];
      for (let i = 0; i < count; i++) out.push((body[1 + (i >> 3)] >> (i & 7)) & 1);
      return out;
    },
    // read `count` input registers (function 4) from `start`
    async readInput(start, count) {
      const p = Buffer.alloc(4); p.writeUInt16BE(start, 0); p.writeUInt16BE(count, 2);
      const body = await request(4, p), out = [];
      for (let i = 0; i < body[0]; i += 2) out.push(body.readUInt16BE(1 + i));
      return out;
    },
    // write one holding register (function 6)
    async writeHolding(addr, value) {
      const p = Buffer.alloc(4); p.writeUInt16BE(addr, 0); p.writeUInt16BE(value & 0xffff, 2);
      await request(6, p); return true;
    },
    // write several holding registers in one go (function 16)
    async writeMany(start, values) {
      const p = Buffer.alloc(5 + values.length * 2);
      p.writeUInt16BE(start, 0); p.writeUInt16BE(values.length, 2); p[4] = values.length * 2;
      values.forEach((v, i) => p.writeUInt16BE(v & 0xffff, 5 + i * 2));
      await request(16, p); return true;
    },
  };
}

// a word is the reading x10; a failed sensor reads near 65000 (negative as int16)
const signed = (w) => (w > 32767 ? w - 65536 : w);
// the controller's open-sensor default is -40 (and anything colder), which these indoor sensors never read
const temp = (w) => { const s = signed(w); return s <= -40 ? null : Math.round(s) / 10; };   // null = sensor fault
// 3 and 5 matched the unit's screen; 1, 2 and 4 follow the order in the unit's points list
// (Off, Vent, Heat, Cool, Dehum), which 3 = Cool agrees with
const STATUS = { 1: "Fan only", 2: "Heating", 3: "Cooling", 4: "Drying the air", 5: "Off" };
// the setpoints Shul Manager may change, and the limits it keeps them in
const SETPOINTS = { cool: { reg: 485, name: "cooling" }, heat: { reg: 486, name: "heating" } };
const SP_MIN = 60, SP_MAX = 85, SP_GAP = 2;
// minutes the unit's clock is ahead (+) or behind (-) the real New York time
function clockOff(clock, now = Date.now()) {
  if (!clock || !clock.y || !clock.mo || !clock.d) return null;
  const date = `${clock.y}-${String(clock.mo).padStart(2, "0")}-${String(clock.d).padStart(2, "0")}`;
  const t = time.localToUtc(date, clock.h * 60 + clock.mi) + (clock.s || 0) * 1000;
  return Number.isFinite(t) ? Math.round((t - now) / 60000) : null;
}
const pct = (w) => { const s = signed(w); return s < 0 || s > 1200 ? null : Math.round(s) / 10; };

// the registers confirmed live against the unit's own screens
const R = {
  // checked against the unit's own screens on Dec 11: "Ambient" there is the outdoor air, and 422
  // is the air after the coil (before the fan). 1005 and 646 did not match what they were named.
  supplyAir: 100,
  returnAir: 417,      // the room's air coming back: shown as the room temperature
  outside: 442,        // "Ambient Temp" on the unit's screen
  afterCoil: 422,
  // from the Dec 11-12 log: each humidity and its dew point agree by the dew point formula all day
  roomRH: 434, roomDew: 438, outsideRH: 446, outsideDew: 450,
  roomTarget: 485,     // "RA Clg StPt" on the unit's Temp Set Points screen: cools when the room is above this
  roomHeatTarget: 486, // "RA Htg StPt": heats when the room is below this
  status: 481,         // 3 = Cooling (matched the unit's screen), 5 = Off (matched its off times), others unknown
  fan: 596,            // 90.0 while the unit runs, 0 when off (the 90.0 by the fan on the unit's screen)
  clock: 670,          // 670-675: year, month, day, hour (0-23), minute, second
  bandCount: 215,
  bandsFrom: 216,      // 16 bands, 3 regs each: hour, minute, mode(1=on,0=off)
};

function createAhu({ host, port = 502, unitId = 1, log = () => {}, makeClient = modbusTcp } = {}) {
  const configured = () => !!String(host || "").trim();
  const client = () => makeClient({ host: String(host).trim(), port: Number(port) || 502, unitId: Number(unitId) || 1 });

  // one read of everything worth showing. Scans 100..680 and 1000..1006 in a few blocks.
  async function read() {
    if (!configured()) throw new Error("The air handler address isn't set yet.");
    const c = client();
    // block 1: 100..179 (supply), block 2: 400..575 (return, after the coil, outside)
    const b100 = await c.readHolding(100, 120);     // 100..219  (covers supply + band count 215)
    const bBands = await c.readHolding(216, 48);     // 216..263  (16 bands x 3)
    const b400 = await c.readHolding(400, 125);      // 400..524  (return 417, after the coil 422, outside 442)
    const b590 = await c.readHolding(590, 90);       // 590..679  (fan 596, clock 670..675)
    const at = (base, arr, reg) => arr[reg - base];

    const bands = [];
    const count = at(100, b100, R.bandCount);
    const show = typeof count === "number" && count >= 0 && count <= 16 ? count : 16;
    for (let i = 0; i < show; i++) {
      const h = bBands[i * 3], m = bBands[i * 3 + 1], mode = bBands[i * 3 + 2];
      if (h > 23 || m > 59) continue;                // unused slot
      bands.push({ n: i + 1, hour: h, min: m, on: mode === 1 });
    }
    const cl = b590.slice(R.clock - 590, R.clock - 590 + 6);
    const clock = (cl[0] && cl[2]) ? { y: cl[0], mo: cl[1], d: cl[2], h: cl[3], mi: cl[4], s: cl[5] } : null;

    return {
      ok: true, at: Date.now(),
      supplyAir: temp(at(100, b100, R.supplyAir)),
      returnAir: temp(at(400, b400, R.returnAir)),
      outside: temp(at(400, b400, R.outside)),
      afterCoil: temp(at(400, b400, R.afterCoil)),
      roomRH: pct(at(400, b400, R.roomRH)), roomDew: temp(at(400, b400, R.roomDew)),
      outsideRH: pct(at(400, b400, R.outsideRH)), outsideDew: temp(at(400, b400, R.outsideDew)),
      roomTarget: temp(at(400, b400, R.roomTarget)), roomHeatTarget: temp(at(400, b400, R.roomHeatTarget)),
      status: at(400, b400, R.status), statusText: STATUS[at(400, b400, R.status)] || null,
      fan: pct(at(590, b590, R.fan)),
      clock, clockOff: clockOff(clock),
      activeBands: typeof count === "number" && count <= 16 ? count : null,
      bands,
    };
  }

  // every value the unit shares (for the readings log), all four kinds: holding registers (h),
  // input registers (i), coils (c) and discrete inputs (d). Pieces the unit refuses (addresses it
  // doesn't have) are remembered and skipped on later scans; a kind the unit doesn't offer at all
  // (Modbus error 1) is skipped whole. When the unit doesn't answer, the scan stops.
  const KINDS = [
    { k: "h", to: 10000, size: 120, step: 10, read: (c, a, n) => c.readHolding(a, n) },
    { k: "i", to: 10000, size: 120, step: 10, read: (c, a, n) => c.readInput(a, n) },
    { k: "c", to: 2000, size: 400, step: 16, read: (c, a, n) => c.readCoils(a, n, 1) },
    { k: "d", to: 2000, size: 400, step: 16, read: (c, a, n) => c.readCoils(a, n, 2) },
  ];
  const refused = new Set(), noKind = new Set();
  // only a Modbus refusal ("Modbus error N") means "the unit has no such address"; anything else
  // (no answer, a wrong address, a closed port) stops the scan
  const dead = (e) => !/^Modbus error \d+$/.test(e.message);
  async function scanAll() {
    if (!configured()) throw new Error("The air handler address isn't set yet.");
    const c = client(), out = { t: 0, gaps: [] };
    for (const K of KINDS) {
      const vals = (out[K.k] = {});
      if (noKind.has(K.k)) continue;
      const piece = async (s, n) => { (await K.read(c, s, n)).forEach((v, i) => { vals[s + i] = v; }); };
      for (let s = 0; s < K.to && !noKind.has(K.k); s += K.size) {
        const n = Math.min(K.size, K.to - s);
        let whole = true;
        for (let x = s; x < s + n; x += K.step) if (refused.has(K.k + x)) { whole = false; break; }
        if (whole) {
          try { await piece(s, n); continue; }
          catch (e) {
            if (dead(e)) throw e;
            if (/Modbus error 1$/.test(e.message) && s === 0) { noKind.add(K.k); break; }
          }
        }
        for (let x = s; x < s + n; x += K.step) {
          if (refused.has(K.k + x)) continue;
          try { await piece(x, Math.min(K.step, s + n - x)); }
          catch (e) { if (dead(e)) throw e; refused.add(K.k + x); }
        }
      }
    }
    for (const r of refused) out.gaps.push(r);
    if (!KINDS.some((K) => Object.keys(out[K.k]).length)) throw new Error("The air handler didn't send any values.");
    out.t = Date.now();
    return out;
  }

  // read only the clock
  async function readClock() {
    const cl = await client().readHolding(R.clock, 6);
    const clock = { y: cl[0], mo: cl[1], d: cl[2], h: cl[3], mi: cl[4], s: cl[5] };
    return { clock, off: clockOff(clock) };
  }
  // set the unit's clock to the real New York time, then read it back to see it took.
  // Function 16 (all six at once); a unit that refuses it (Modbus error 1) gets them one by one.
  async function setClock(now = Date.now) {
    if (!configured()) throw new Error("The air handler address isn't set yet.");
    const before = await readClock();
    const p = time.parts(now()), vals = [p.y, p.m, p.d, p.h, p.mi, p.s], c = client();
    try { await c.writeMany(R.clock, vals); }
    catch (e) {
      if (!/^Modbus error 1$/.test(e.message)) throw new Error(/^Modbus error/.test(e.message) ? `The unit refused the new time (${e.message}).` : e.message);
      for (let i = 0; i < 6; i++) await c.writeHolding(R.clock + i, vals[i]);
    }
    const after = await readClock();
    const ok = after.off !== null && Math.abs(after.off) <= 1;
    return { ok, before, after, error: ok ? "" : "The unit took the new time but its clock didn't change. These clock readings may be display only." };
  }

  // change the room's cooling or heating setpoint: checked against the limits and the other
  // setpoint, written (function 6), then read back
  async function setSetpoint(which, value) {
    if (!configured()) throw new Error("The air handler address isn't set yet.");
    const sp = SETPOINTS[which]; if (!sp) throw new Error("Unknown setpoint.");
    const v = Math.round(Number(value) * 10) / 10;
    if (!Number.isFinite(v) || v < SP_MIN || v > SP_MAX) throw new Error(`Pick a temperature from ${SP_MIN}° to ${SP_MAX}°.`);
    const c = client();
    const [cool, heat] = (await c.readHolding(SETPOINTS.cool.reg, 2)).map(temp);
    if (which === "cool" && heat != null && v < heat + SP_GAP) throw new Error(`Cooling must stay at least ${SP_GAP}° above heating (${heat.toFixed(1)}°).`);
    if (which === "heat" && cool != null && v > cool - SP_GAP) throw new Error(`Heating must stay at least ${SP_GAP}° below cooling (${cool.toFixed(1)}°).`);
    const before = which === "cool" ? cool : heat;
    try { await c.writeHolding(sp.reg, Math.round(v * 10)); }
    catch (e) { throw new Error(/^Modbus error/.test(e.message) ? `The unit refused the new ${sp.name} setpoint (${e.message}).` : e.message); }
    const after = temp((await c.readHolding(sp.reg, 1))[0]);
    const ok = after === v;
    return { ok, which, before, after, error: ok ? "" : `The unit took the new ${sp.name} setpoint but still shows ${after == null ? "nothing" : after.toFixed(1) + "°"}.` };
  }

  // light touch for the Settings "Test" button: just see if it answers
  async function test() {
    if (!configured()) return { ok: false, error: "Set the air handler address first." };
    try { await client().readHolding(R.supplyAir, 2); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  }

  return { configured, read, scanAll, test, readClock, setClock, setSetpoint, _R: R, _modbus: modbusTcp };
}

module.exports = { createAhu, modbusTcp, _t: { signed, temp, pct, R, clockOff, STATUS, SETPOINTS, SP_MIN, SP_MAX, SP_GAP } };
