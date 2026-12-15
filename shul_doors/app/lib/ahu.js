"use strict";
// The mikva air handler (Polar AHU, Siemens Climatix POL69), over Modbus TCP on the shul LAN.
// It reads the holding registers and reports temperatures, humidity and the unit's own time bands.
// It writes only when someone allowed asks: the unit's clock ("Set unit clock now", or by itself
// once that worked and the automatic fix is on) and the settings listed in SETTINGS, each kept in
// its limits. Every write is read back.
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
    // write one coil (function 5): on or off
    async writeCoil(addr, on) {
      const p = Buffer.alloc(4); p.writeUInt16BE(addr, 0); p.writeUInt16BE(on ? 0xff00 : 0, 2);
      await request(5, p); return true;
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
// 7 matched "Off By BMS" on the unit's screen (Dec 12, with BMS Cmd Enbl turned on by mistake)
const STATUS = { 1: "Fan only", 2: "Heating", 3: "Cooling", 4: "Drying the air", 5: "Off", 7: "Off by BMS" };
// the setpoints Shul Manager may change, and the limits it keeps them in
const SETPOINTS = { cool: { reg: 485, name: "cooling" }, heat: { reg: 486, name: "heating" } };
const SP_MIN = 60, SP_MAX = 85, SP_GAP = 2;
// Every setting the unit lets Shul Manager change, matched to the unit's own setup screens by value
// (Dec 12) and to the BACnet points list in the submittal. f: how the number is kept ("t" degrees
// x10, "d" a difference in degrees x10, "p" percent x10, "s" seconds as is, "c" a choice).
// adv: tucked under Advanced (not a temperature). sure: checked on the unit's screen after a change;
// the others say "not yet checked on the unit's screen" until they are. Dec 12: each Set Points value
// was lowered by 1 on the unit and the readings showed which register moved: SA Clg 504, SA Htg 503,
// Reheat 577, Humidity 698, Evap Out 482, Alarm Inhibit 950, Fan Start 963 (sure). The Start Set Up
// screen's Heating, Cooling and Dehum Mode (477..479) did not move: separate settings. The same test on
// the Temp Set Points screen proved Room Clg 483, Room Htg 484, Htg Rst Max 487, Htg Rst Min 488,
// Clg Rst Max 489, Clg Rst Min 490 and Back Up Htg 982. On Start Set Up: Heating Mode 477,
// Cooling Mode 478, and Heat Cool SW 480 (Auto 2 to Cool 1). Dehum Mode is locked on the unit's own screen (won't save), so it's left out.
// Fan and Damper Settings: SA Fan Spd 578, Min 580, Max 582, OA Dmpr Min 627, Pos 628, Max 629, RA Dmpr
// Min 633, Pos 634, Max 635, Econ Enbl 626 (each set to its own test value, all seen at once). Left out on purpose: Dewpoint, the BMS command.
const SETTINGS = [
  { key: "raClg", reg: 485, name: "Room cooling", unit: "RA Clg StPt", help: "Cools when the room is above this.", f: "t", min: 60, max: 85, step: 0.5, sure: true },
  { key: "raHtg", reg: 486, name: "Room heating", unit: "RA Htg StPt", help: "Heats when the room is below this.", f: "t", min: 55, max: 80, step: 0.5, sure: true },
  { key: "roomClg", reg: 483, name: "Room cooling (room sensor)", unit: "Room Clg StPt", help: "Used when the unit runs on a room sensor.", f: "t", min: 60, max: 85, step: 0.5, sure: true },
  { key: "roomHtg", reg: 484, name: "Room heating (room sensor)", unit: "Room Htg StPt", help: "Used when the unit runs on a room sensor.", f: "t", min: 55, max: 80, step: 0.5, sure: true },
  { key: "saClg", reg: 504, name: "Supply air when cooling", unit: "SA Clg StPt", help: "The air the unit blows out while cooling (Set Points screen).", f: "t", min: 45, max: 70, step: 0.5, sure: true },
  { key: "saHtg", reg: 503, name: "Supply air when heating", unit: "SA Htg StPt", help: "The air the unit blows out while heating (Set Points screen).", f: "t", min: 55, max: 95, step: 0.5, sure: true },
  { key: "humidity", reg: 698, name: "Room humidity", unit: "Humidity StPt", help: "Takes out humidity when the room is above this.", f: "p", min: 30, max: 70, step: 1, sure: true },
  { key: "reheat", reg: 577, name: "Reheat", unit: "Reheat StPt", help: "While taking out humidity, warms the air back up to this.", f: "t", min: 55, max: 85, step: 0.5, sure: true },
  { key: "evapOut", reg: 482, name: "Air after the coil", unit: "Evap Out StPt", help: "How cold the coil makes the air.", f: "t", min: 40, max: 65, step: 0.5, sure: true },
  { key: "clgMode", reg: 478, name: "Cooling mode setpoint", unit: "Cooling Mode StPt", help: "On the unit's Start Set Up screen. Not the same as Supply air when cooling.", f: "t", min: 45, max: 70, step: 0.5, sure: true },
  { key: "htgMode", reg: 477, name: "Heating mode setpoint", unit: "Heating Mode StPt", help: "On the unit's Start Set Up screen. Not the same as Supply air when heating.", f: "t", min: 45, max: 95, step: 0.5, sure: true },
  { key: "htgRstMax", reg: 487, name: "Heating supply, highest", unit: "Htg Rst Max", f: "t", min: 60, max: 110, step: 0.5, sure: true },
  { key: "htgRstMin", reg: 488, name: "Heating supply, lowest", unit: "Htg Rst Min", f: "t", min: 55, max: 100, step: 0.5, sure: true },
  { key: "clgRstMin", reg: 490, name: "Cooling supply, lowest", unit: "Clg Rst Min", f: "t", min: 45, max: 75, step: 0.5, sure: true },
  { key: "clgRstMax", reg: 489, name: "Cooling supply, highest", unit: "Clg Rst Max", f: "t", min: 50, max: 80, step: 0.5, sure: true },
  { key: "backup", reg: 982, name: "Backup heat below (outside)", unit: "Back Up Htg StPt", help: "The electric heat helps when it's colder than this outside.", f: "t", min: -20, max: 60, step: 1, sure: true },
  { key: "mode", reg: 480, name: "Heat or cool", unit: "HeatCoolSwitch", f: "c", choices: { 0: "Heat only", 1: "Cool only", 2: "Auto" }, adv: true, sure: true },
  { key: "saFan", reg: 578, name: "Supply fan speed", unit: "SA Fan Spd", f: "p", min: 30, max: 100, step: 5, adv: true, sure: true },
  { key: "saFanMin", reg: 580, name: "Supply fan, lowest", unit: "SA Fan Min", f: "p", min: 20, max: 100, step: 5, adv: true, sure: true },
  { key: "saFanMax", reg: 582, name: "Supply fan, highest", unit: "SA Fan Max", f: "p", min: 40, max: 100, step: 5, adv: true, sure: true },
  { key: "oaMin", reg: 627, name: "Fresh air damper, lowest", unit: "OA Dmpr Min", f: "p", min: 0, max: 100, step: 5, adv: true, sure: true },
  { key: "oaPos", reg: 628, name: "Fresh air damper", unit: "OA Dmpr Pos", f: "p", min: 0, max: 100, step: 5, adv: true, sure: true },
  { key: "oaMax", reg: 629, name: "Fresh air damper, highest", unit: "OA Dmpr Max", f: "p", min: 0, max: 100, step: 5, adv: true, sure: true },
  { key: "raMin", reg: 633, name: "Return air damper, lowest", unit: "RA Dmpr Min", f: "p", min: 0, max: 100, step: 5, adv: true, sure: true },
  { key: "raPos", reg: 634, name: "Return air damper", unit: "RA Dmpr Pos", f: "p", min: 0, max: 100, step: 5, adv: true, sure: true },
  { key: "raMax", reg: 635, name: "Return air damper, highest", unit: "RA Dmpr Max", f: "p", min: 0, max: 100, step: 5, adv: true, sure: true },
  { key: "econ", reg: 626, name: "Free cooling: outside colder by", unit: "Econ Enbl Stpt", help: "Uses outside air to cool when it's at least this much colder than the room.", f: "d", min: 0, max: 20, step: 0.5, adv: true, sure: true },
  { key: "alarmDelay", reg: 950, name: "Alarm delay", unit: "Alarm Inhibit Delay", f: "s", min: 0, max: 600, step: 5, adv: true, sure: true },
  { key: "fanDelay", reg: 963, name: "Fan start delay", unit: "Fan Start Delay", f: "s", min: 0, max: 600, step: 5, adv: true, sure: true },
];
const SET_BY_KEY = Object.fromEntries(SETTINGS.map((x) => [x.key, x]));
const SET_BY_REG = Object.fromEntries(SETTINGS.map((x) => [x.reg, x]));
// pairs that must stay in order: lo below hi, at least gap apart
const SET_PAIRS = [["raHtg", "raClg", SP_GAP], ["roomHtg", "roomClg", SP_GAP], ["htgRstMin", "htgRstMax", 0], ["clgRstMin", "clgRstMax", 0], ["saFanMin", "saFan", 0], ["saFan", "saFanMax", 0],
  ["saFanMin", "saFanMax", 0], ["oaMin", "oaPos", 0], ["oaPos", "oaMax", 0], ["oaMin", "oaMax", 0], ["raMin", "raPos", 0], ["raPos", "raMax", 0], ["raMin", "raMax", 0]];
// a register word to the setting's value, and back
const setVal = (x, w) => (w == null ? null : x.f === "s" || x.f === "c" ? signed(w) : Math.round(signed(w)) / 10);
const setWord = (x, v) => (x.f === "s" || x.f === "c" ? Math.round(v) : Math.round(v * 10));
const unitOf = (x) => (x.f === "t" ? "°" : x.f === "d" ? "°" : x.f === "p" ? "%" : x.f === "s" ? " sec" : "");
function showVal(x, v) {
  if (v == null) return "nothing";
  if (x.f === "c") return x.choices[v] || String(v);
  return (x.f === "t" || x.f === "d" ? Number(v).toFixed(1) : String(v)) + unitOf(x);
}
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
  raDamper: 646,       // "RA Damper" output: 20 while running, 100 when off
  oaDamper: 642,       // "OA Damper" output (Analog Outputs screen); 643 and 638 read the same. Checked side by side on the unit Dec 13 2026: 99.0 here, 98.2 to 99.7 on the unit. (499 lags behind it.)
  // The gas unit (unit 2) has a roof exhaust and an energy wheel; matched on its screen Dec 15 2026:
  // exhaust damper 644 (100.0; the dampers come in pairs: OA 642/643, EA 644/645, RA 646/647), exhaust
  // fan 610 (80.0, with 611; the supply fan is 596/597), exhaust air 458 (66.6 to 69 as the screen went
  // 66.7 to 68.8) and the air after the wheel 454 (68.9 to 70.1 as the screen went 69.1 to 70.1).
  // The first unit has none of these, so its drawing doesn't show them.
  exDamper: 644, exFan: 610, exTemp: 458, wheelOut: 454,
  clock: 670,          // 670-675: year, month, day, hour (0-23), minute, second
  bandCount: 215,
  bandsFrom: 216,      // 16 bands, 3 regs each: hour, minute, mode(1=on,0=off)
  // each band's days are coils: day d (0 = Monday .. 6 = Sunday), band b (1..16) at 647 + 16 d + b - 1.
  // Matched on Dec 12: every day has bands 1 and 2 except Friday, which has 1 and 3, as on the
  // unit's Scheduler screen. 759 is likely "Schedule Enabled" (on); not yet checked, never written.
  dayCoils: 647,
  schedOn: 759,
};
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];   // the unit's order
// the unit's schedule from raw values: count (215), bands (216..263) and day coils (647..)
// h and c are maps or arrays indexed by address
function schedFrom(h, c) {
  const count = h[R.bandCount];
  if (typeof count !== "number" || count < 0 || count > 16) return null;
  const bands = [];
  for (let i = 0; i < 16; i++) {
    const a = R.bandsFrom + i * 3;
    const days = DAYS.map((_, d) => { const v = c ? c[R.dayCoils + 16 * d + i] : undefined; return v == null ? null : v === 1 || v === true; });
    bands.push({ n: i + 1, hour: h[a], min: h[a + 1], on: h[a + 2] === 1, days: days.some((x) => x == null) ? null : days });
  }
  return { count, bands, enabled: c && c[R.schedOn] != null ? c[R.schedOn] === 1 : null };
}
// "Sun to Thu, Sat": days in Sunday first order, runs joined
function daysText(days) {
  if (!days) return "days not known";
  const order = [6, 0, 1, 2, 3, 4, 5], short = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const on = order.map((d) => !!days[d]);
  if (on.every(Boolean)) return "every day";
  if (!on.some(Boolean)) return "no days";
  const parts = [];
  for (let i = 0; i < 7; i++) {
    if (!on[i]) continue;
    let j = i; while (j + 1 < 7 && on[j + 1]) j++;
    parts.push(j - i >= 2 ? `${short[order[i]]} to ${short[order[j]]}` : j > i ? `${short[order[i]]}, ${short[order[j]]}` : short[order[i]]);
    i = j;
  }
  return parts.join(", ");
}
const hm = (h, m) => `${(h % 12) || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
// the active bands in words: "On 3:00 AM every day; Off 12:00 PM Sun to Thu, Sat; ..."
function schedText(s) {
  if (!s) return "not known";
  const act = s.bands.slice(0, s.count);
  if (!act.length) return "no times";
  return act.map((b) => `${b.on ? "On" : "Off"} ${hm(b.hour, b.min)} ${daysText(b.days)}`).join("; ");
}

// The two refrigerant circuits (compressors), 1000.. and 2000..: in the same order as the unit's
// BACnet points list (C1_SuctionTemp 11001 ...), and they agree with each other on the Dec 11-12 log
// (pressures equal when stopped, superheat and condensing temperature right for the pressures).
// Not yet checked on the unit's own Circuit screen.
const CIRCUIT = [
  { key: "suctionPsi", at: 3, name: "Suction pressure", f: "psi" }, { key: "dischargePsi", at: 2, name: "Discharge pressure", f: "psi" },
  { key: "suctionTemp", at: 0, name: "Suction temperature", f: "t" }, { key: "dischargeTemp", at: 1, name: "Discharge temperature", f: "t" },
  { key: "superheat", at: 6, name: "Superheat", f: "d" }, { key: "condensingTemp", at: 4, name: "Condensing temperature", f: "t" },
  { key: "condenserTemp", at: 5, name: "Condenser temperature", f: "t" }, { key: "speed", at: 7, name: "Compressor speed", f: "p" },
  { key: "demand", at: 11, name: "Compressor demand", f: "p" }, { key: "freq", at: 8, name: "Compressor frequency", f: "n" },
  { key: "condFan", at: 10, name: "Condenser fan", f: "p" }, { key: "eev", at: 13, name: "Expansion valve (EEV)", f: "p" },
  { key: "reheat", at: 9, name: "Reheat valve", f: "p" },
];
const CIRCUIT_BASE = [1000, 2000];
function circuitOf(words) {
  const c = {};
  for (const x of CIRCUIT) { const w = words[x.at]; c[x.key] = w == null ? null : x.f === "t" ? temp(w) : Math.round(signed(w)) / 10; }
  c.running = !!(c.speed > 0);
  return c;
}

function createAhu({ host, port = 502, unitId = 1, log = () => {}, makeClient = modbusTcp, timeoutMs } = {}) {
  const configured = () => !!String(host || "").trim();
  const client = () => makeClient({ host: String(host).trim(), port: Number(port) || 502, unitId: Number(unitId) || 1, ...(timeoutMs ? { timeoutMs } : {}) });

  // one read of everything worth showing. Scans 100..680 and 1000..1006 in a few blocks.
  async function read() {
    if (!configured()) throw new Error("The air handler address isn't set yet.");
    const c = client();
    // block 1: 100..179 (supply), block 2: 400..575 (return, after the coil, outside)
    const b100 = await c.readHolding(100, 120);     // 100..219  (covers supply + band count 215)
    const bBands = await c.readHolding(216, 48);     // 216..263  (16 bands x 3)
    const b400 = await c.readHolding(400, 125);      // 400..524  (return 417, after the coil 422, outside 442)
    const b590 = await c.readHolding(590, 90);       // 590..679  (fan 596, clock 670..675)
    let dayBits = null;
    try { dayBits = await c.readCoils(R.dayCoils, 113); } catch (e) { if (!/^Modbus error/.test(e.message)) throw e; }
    const circuits = [];
    for (const [i, base] of CIRCUIT_BASE.entries()) {
      try { circuits.push({ n: i + 1, ...circuitOf(await c.readHolding(base, 14)) }); } catch (e) { if (!/^Modbus error/.test(e.message)) throw e; }
    }
    const at = (base, arr, reg) => arr[reg - base];

    const bands = [];
    const count = at(100, b100, R.bandCount);
    const show = typeof count === "number" && count >= 0 && count <= 16 ? count : 16;
    for (let i = 0; i < show; i++) {
      const h = bBands[i * 3], m = bBands[i * 3 + 1], mode = bBands[i * 3 + 2];
      if (h > 23 || m > 59) continue;                // unused slot
      const days = dayBits ? DAYS.map((_, d) => dayBits[16 * d + i] === 1) : null;
      bands.push({ n: i + 1, hour: h, min: m, on: mode === 1, days });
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
      fan: pct(at(590, b590, R.fan)), raDamper: pct(at(590, b590, R.raDamper)), oaDamper: pct(at(590, b590, R.oaDamper)),
      exDamper: pct(at(590, b590, R.exDamper)), exFan: pct(at(590, b590, R.exFan)),
      exTemp: temp(at(400, b400, R.exTemp)), wheelOut: temp(at(400, b400, R.wheelOut)),
      clock, clockOff: clockOff(clock),
      circuits,
      activeBands: typeof count === "number" && count <= 16 ? count : null,
      bands, schedEnabled: dayBits ? dayBits[112] === 1 : null,
    };
  }

  // the few values that move quickly, for the Now screen's live mode (every 5 seconds while it's open).
  // Small reads instead of the full one: supply air, the room and outside block, the fan and dampers,
  // and both compressors (14 values each).
  async function readLive() {
    if (!configured()) throw new Error("The air handler address isn't set yet.");
    const c = client();
    const [sup] = await c.readHolding(R.supplyAir, 1);
    const b417 = await c.readHolding(417, 70);       // 417..486 (return, after the coil, humidity, outside, status, targets)
    const b596 = await c.readHolding(596, 51);       // 596..646 (fan, fresh air damper 642, return air damper 646)
    const circuits = [];
    for (const [i, base] of CIRCUIT_BASE.entries()) {
      try { circuits.push({ n: i + 1, ...circuitOf(await c.readHolding(base, 14)) }); } catch (e) { if (!/^Modbus error/.test(e.message)) throw e; }
    }
    const at = (base, arr, reg) => arr[reg - base];
    return {
      ok: true, at: Date.now(), circuits,
      supplyAir: temp(sup),
      returnAir: temp(at(417, b417, R.returnAir)), outside: temp(at(417, b417, R.outside)), afterCoil: temp(at(417, b417, R.afterCoil)),
      roomRH: pct(at(417, b417, R.roomRH)), roomDew: temp(at(417, b417, R.roomDew)),
      outsideRH: pct(at(417, b417, R.outsideRH)), outsideDew: temp(at(417, b417, R.outsideDew)),
      roomTarget: temp(at(417, b417, R.roomTarget)), roomHeatTarget: temp(at(417, b417, R.roomHeatTarget)),
      status: at(417, b417, R.status), statusText: STATUS[at(417, b417, R.status)] || null,
      fan: pct(at(596, b596, R.fan)), raDamper: pct(at(596, b596, R.raDamper)), oaDamper: pct(at(596, b596, R.oaDamper)),
      exDamper: pct(at(596, b596, R.exDamper)), exFan: pct(at(596, b596, R.exFan)),
      exTemp: temp(at(417, b417, R.exTemp)), wheelOut: temp(at(417, b417, R.wheelOut)),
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
    const c = client(), out = { t: 0, gaps: [], noAnswer: [] };
    // Dec 12: after a change on the unit's screen, one part of the unit stopped answering while the rest
    // did. Once the unit has answered in this scan, a part that doesn't answer is skipped (and listed),
    // not the whole scan; it's tried again next time. Too many quiet parts, or no answer at all, stops it.
    const KN = { h: "holding", i: "input", c: "coil", d: "discrete" };
    let answered = 0;
    const quiet = (e) => answered > 0 && /didn't answer/.test(e.message);
    for (const K of KINDS) {
      const vals = (out[K.k] = {});
      if (noKind.has(K.k)) continue;
      const piece = async (s, n) => { (await K.read(c, s, n)).forEach((v, i) => { vals[s + i] = v; }); answered++; };
      for (let s = 0; s < K.to && !noKind.has(K.k); s += K.size) {
        const n = Math.min(K.size, K.to - s);
        let whole = true;
        for (let x = s; x < s + n; x += K.step) if (refused.has(K.k + x)) { whole = false; break; }
        if (whole) {
          try { await piece(s, n); continue; }
          catch (e) {
            if (dead(e) && !quiet(e)) throw e;
            if (/Modbus error 1$/.test(e.message) && s === 0) { noKind.add(K.k); break; }
          }
        }
        for (let x = s; x < s + n; x += K.step) {
          if (refused.has(K.k + x)) continue;
          const m = Math.min(K.step, s + n - x);
          try { await piece(x, m); }
          catch (e) {
            if (!dead(e)) { refused.add(K.k + x); continue; }
            if (!quiet(e)) throw e;
            out.noAnswer.push(`${KN[K.k]} ${x} to ${x + m - 1}`);
            if (out.noAnswer.length > 8) throw new Error(`The air handler stopped answering part way (${KN[K.k]} ${x}).`);
          }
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

  // every setting's value now, read straight from the unit
  async function readSettings() {
    if (!configured()) throw new Error("The air handler address isn't set yet.");
    const c = client(), words = {};
    for (const [from, n] of [[477, 14], [503, 2], [577, 6], [626, 10], [698, 1], [950, 14], [982, 1]]) (await c.readHolding(from, n)).forEach((w, i) => { words[from + i] = w; });
    return SETTINGS.map((x) => ({ key: x.key, value: setVal(x, words[x.reg]) }));
  }
  // change one setting: checked against its limits and the settings it must stay in order with,
  // written (function 6), then read back
  async function setSetting(key, value) {
    if (!configured()) throw new Error("The air handler address isn't set yet.");
    const x = SET_BY_KEY[key]; if (!x) throw new Error("Unknown setting.");
    let v = Number(value);
    if (x.f === "c") { if (!Number.isInteger(v) || !(v in x.choices)) throw new Error(`Pick one of: ${Object.values(x.choices).join(", ")}.`); }
    else {
      v = x.f === "s" ? Math.round(v) : Math.round(v * 10) / 10;
      if (!Number.isFinite(v) || v < x.min || v > x.max) throw new Error(`Pick ${x.name.toLowerCase()} from ${showVal(x, x.min)} to ${showVal(x, x.max)}.`);
    }
    const now = Object.fromEntries((await readSettings()).map((s) => [s.key, s.value]));
    for (const [lo, hi, gap] of SET_PAIRS) {
      if (key !== lo && key !== hi) continue;
      const a = key === lo ? v : now[lo], b = key === hi ? v : now[hi];
      if (a == null || b == null || b - a >= gap) continue;
      const other = SET_BY_KEY[key === lo ? hi : lo];
      throw new Error(gap ? `${x.name} must stay at least ${gap}° ${key === lo ? "below" : "above"} ${other.name.toLowerCase()} (${showVal(other, now[other.key])}).`
        : `${x.name} can't be ${key === lo ? "above" : "below"} ${other.name.toLowerCase()} (${showVal(other, now[other.key])}).`);
    }
    const before = now[key], c = client();
    try { await c.writeHolding(x.reg, setWord(x, v)); }
    catch (e) { throw new Error(/^Modbus error/.test(e.message) ? `The unit refused the new ${x.name.toLowerCase()} (${e.message}).` : e.message); }
    const after = setVal(x, (await c.readHolding(x.reg, 1))[0]);
    const ok = after === v;
    return { ok, key, name: x.name, before, after, error: ok ? "" : `The unit took the new ${x.name.toLowerCase()} but still shows ${showVal(x, after)}.` };
  }

  // the whole schedule straight from the unit: band count, all 16 bands, their days
  async function readSchedule(c = client()) {
    const h = {}, cl = {};
    (await c.readHolding(R.bandCount, 49)).forEach((w, i) => { h[R.bandCount + i] = w; });
    (await c.readCoils(R.dayCoils, 113)).forEach((v, i) => { cl[R.dayCoils + i] = v; });
    return schedFrom(h, cl);
  }
  // change the unit's on and off times. list: up to 16 { hour, min, on, days: [Mon..Sun] }.
  // Only what differs is written, one register (function 6) or coil (function 5) at a time, then
  // everything is read back. Only 215..263 and the day coils 647..758 are ever written.
  async function setSchedule(list) {
    if (!configured()) throw new Error("The air handler address isn't set yet.");
    if (!Array.isArray(list) || list.length > 16) throw new Error("The unit holds 1 to 16 times.");
    if (!list.length) throw new Error("Keep at least one time. To stop the unit's own schedule, ask first.");
    const want = list.map((b, i) => {
      const hour = Number(b && b.hour), min = Number(b && b.min);
      if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(min) || min < 0 || min > 59) throw new Error(`Time ${i + 1} isn't a real time.`);
      if (!Array.isArray(b.days) || b.days.length !== 7) throw new Error(`Time ${i + 1} needs its days.`);
      const days = b.days.map(Boolean);
      if (!days.some(Boolean)) throw new Error(`Time ${i + 1} has no days. Pick at least one day, or remove it.`);
      return { hour, min, on: !!b.on, days };
    });
    const c = client(), cur = await readSchedule(c);
    if (!cur || cur.bands.some((b) => !b.days)) throw new Error("Couldn't read the unit's schedule, so nothing was changed.");
    const regs = [], coils = [];
    want.forEach((b, i) => {
      const was = cur.bands[i], a = R.bandsFrom + i * 3;
      if (was.hour !== b.hour) regs.push([a, b.hour]);
      if (was.min !== b.min) regs.push([a + 1, b.min]);
      if (was.on !== b.on) regs.push([a + 2, b.on ? 1 : 0]);
      b.days.forEach((on, d) => { if (was.days[d] !== on) coils.push([R.dayCoils + 16 * d + i, on]); });
    });
    const countFirst = want.length < cur.count;      // fewer times: stop using the extra ones before changing the rest
    let writes = 0;
    try {
      if (countFirst) { await c.writeHolding(R.bandCount, want.length); writes++; }
      for (const [a, v] of regs) { if (a < R.bandsFrom || a > R.bandsFrom + 47) throw new Error("bad address"); await c.writeHolding(a, v); writes++; }
      for (const [a, on] of coils) { if (a < R.dayCoils || a > R.dayCoils + 111) throw new Error("bad address"); await c.writeCoil(a, on); writes++; }
      if (!countFirst && want.length !== cur.count) { await c.writeHolding(R.bandCount, want.length); writes++; }
    } catch (e) {
      const after = await readSchedule(c).catch(() => null);
      return { ok: false, before: cur, after, writes, error: /^Modbus error/.test(e.message) ? `The unit refused part of the change (${e.message}). Check the unit's Scheduler screen.` : e.message };
    }
    const after = await readSchedule(c);
    const same = after && after.count === want.length && want.every((b, i) => { const x = after.bands[i]; return x.hour === b.hour && x.min === b.min && x.on === b.on && x.days && x.days.every((v, d) => v === b.days[d]); });
    return { ok: !!same, before: cur, after, writes, error: same ? "" : "The unit took the change but reads back different times. Check the unit's Scheduler screen." };
  }

  // light touch for the Settings "Test" button: just see if it answers
  async function test() {
    if (!configured()) return { ok: false, error: "Set the air handler address first." };
    try { await client().readHolding(R.supplyAir, 2); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  }

  return { configured, read, readLive, scanAll, test, readClock, setClock, setSetpoint, readSettings, setSetting, readSchedule, setSchedule, _R: R, _modbus: modbusTcp };
}

module.exports = { createAhu, modbusTcp, DAYS, schedFrom, schedText, daysText, CIRCUIT, CIRCUIT_BASE, circuitOf, SETTINGS, SET_BY_REG, showVal, setVal, _t: { SET_PAIRS, signed, temp, pct, R, clockOff, STATUS, SETPOINTS, SP_MIN, SP_MAX, SP_GAP } };
