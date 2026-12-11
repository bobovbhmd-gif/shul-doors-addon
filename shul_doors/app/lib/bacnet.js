"use strict";
// BACnet/IP, read only. Finds devices on the local network and reads their name,
// vendor and model. It never writes anything.
//
// The add-on runs in a container, so a plain broadcast may not reach the building
// network. So besides the broadcast Who-Is, every address in the given networks is
// asked directly: a unicast Who-Is, and a ReadProperty on the "any device" object
// (instance 4194303), which a device always answers to the sender.
const dgram = require("dgram");

const PORT = 47808, ANY = 4194303, DEVICE = 8;
const P = { objectIdentifier: 75, objectName: 77, vendorName: 121, modelName: 70, firmware: 44, appVersion: 12, description: 28, location: 58 };

function bvlc(fn, npdu) { const b = Buffer.alloc(4 + npdu.length); b[0] = 0x81; b[1] = fn; b.writeUInt16BE(b.length, 2); npdu.copy(b, 4); return b; }
const whoIs = (bcast) => bvlc(bcast ? 0x0b : 0x0a, Buffer.from([0x01, 0x00, 0x10, 0x08]));
function oid(type, inst) { return ((type & 0x3ff) << 22 | (inst & 0x3fffff)) >>> 0; }
function readProp(invoke, type, inst, prop) {
  const a = Buffer.alloc(13); let i = 0;
  a[i++] = 0x01; a[i++] = 0x04; // NPDU: version 1, expecting a reply
  a[i++] = 0x00; a[i++] = 0x05; a[i++] = invoke & 0xff; a[i++] = 0x0c; // confirmed ReadProperty
  a[i++] = 0x0c; a.writeUInt32BE(oid(type, inst), i); i += 4; // [0] object id
  a[i++] = 0x19; a[i++] = prop; // [1] property id
  return bvlc(0x0a, a);
}

// one application-tagged value -> JS value
function appValue(b, i) {
  const t = b[i], tag = t >> 4; let len = t & 7, p = i + 1;
  if (t & 8) return null; // context tag, not expected here
  if (len === 5) { len = b[p++]; if (len === 254) { len = b.readUInt16BE(p); p += 2; } else if (len === 255) { len = b.readUInt32BE(p); p += 4; } }
  const v = b.subarray(p, p + len);
  if (tag === 7) { const enc = v[0], s = v.subarray(1); if (enc === 4 && s.length % 2 === 0) return Buffer.from(s).swap16().toString("utf16le"); return enc === 0 ? s.toString("utf8") : s.toString("latin1"); }
  if (tag === 12) { const x = v.readUInt32BE(0); return { type: x >>> 22, inst: x & 0x3fffff }; }
  if (tag === 2) { let n = 0; for (const c of v) n = n * 256 + c; return n; }
  if (tag === 4) return v.readFloatBE(0);
  return v.toString("hex");
}

// returns { apdu, ok } with the APDU after BVLC and NPDU, or null
function parse(b) {
  if (b.length < 6 || b[0] !== 0x81) return null;
  let i = 4; if (b[i++] !== 0x01) return null; const c = b[i++];
  if (c & 0x80) return null; // network-layer message
  if (c & 0x20) { i += 2; const l = b[i++]; i += l; }
  if (c & 0x08) { i += 2; const l = b[i++]; i += l; }
  if (c & 0x20) i++; // hop count
  return b.subarray(i);
}

function decode(a) {
  const pdu = a[0] >> 4;
  if (pdu === 1 && a[1] === 0x00 && a[2] === 0xc4) { const x = a.readUInt32BE(3); if (x >>> 22 === DEVICE) return { kind: "iam", inst: x & 0x3fffff }; }
  if (pdu === 3 && a[2] === 0x0c) { // ComplexACK ReadProperty
    let i = 3; if (a[i] !== 0x0c) return null; const x = a.readUInt32BE(i + 1); i += 5;
    if ((a[i] & 0xf8) !== 0x18) return null; const prop = a[i + 1]; i += 2;
    if (a[i] !== 0x3e) return null; i++;
    return { kind: "ack", invoke: a[1], inst: x & 0x3fffff, type: x >>> 22, prop, value: appValue(a, i) };
  }
  if (pdu === 5 || pdu === 6 || pdu === 7) return { kind: "err", invoke: a[1] };
  return null;
}

// "192.168.1.0/24" -> list of host addresses (only /22 to /30 allowed, so a scan stays small)
function hosts(cidr) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)(?:\/(\d+))?$/.exec(String(cidr).trim()); if (!m) return [];
  const bits = m[5] == null ? 32 : +m[5]; if (bits < 22 || bits > 32) return [];
  const ip = ((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0, net = (ip & mask) >>> 0, n = 2 ** (32 - bits);
  const out = []; const s = (x) => [x >>> 24, (x >> 16) & 255, (x >> 8) & 255, x & 255].join(".");
  if (bits >= 31) { for (let k = 0; k < n; k++) out.push(s(net + k)); return out; }
  for (let k = 1; k < n - 1; k++) out.push(s(net + k));
  out.push("bcast:" + s(net + n - 1));
  return out;
}

function scan({ nets = [], wait = 3000, port = PORT } = {}) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const found = new Map(); let invoke = 0; const pend = new Map(); let done = false;
    const dev = (addr, inst) => { const k = addr; if (!found.has(k)) found.set(k, { ip: addr, port, inst: null }); const d = found.get(k); if (inst != null && inst !== ANY) d.inst = inst; return d; };
    const ask = (ip, inst, prop) => { invoke = (invoke + 1) & 0xff; pend.set(ip + "#" + invoke, prop); sock.send(readProp(invoke, DEVICE, inst, prop), port, ip, () => {}); };
    sock.on("message", (b, r) => {
      const a = parse(b); if (!a) return; const x = decode(a); if (!x) return;
      if (x.kind === "iam") { const d = dev(r.address, x.inst); if (!d.asked) { d.asked = 1; for (const p of ["objectName", "vendorName", "modelName", "firmware", "location"]) ask(r.address, ANY, P[p]); } return; }
      if (x.kind === "ack") {
        const d = dev(r.address, x.type === DEVICE ? x.inst : null);
        const name = Object.keys(P).find((k) => P[k] === x.prop);
        if (name === "objectIdentifier" && x.value && x.value.type === DEVICE) d.inst = x.value.inst;
        else if (name) d[name] = x.value;
        if (!d.asked) { d.asked = 1; for (const p of ["objectName", "vendorName", "modelName", "firmware", "location"]) ask(r.address, ANY, P[p]); }
        return;
      }
    });
    sock.on("error", (e) => { if (!done) { done = true; try { sock.close(); } catch { /* closed */ } resolve({ ok: false, error: e.message, devices: [] }); } });
    sock.bind(0, () => {
      try { sock.setBroadcast(true); } catch { /* not allowed */ }
      const list = [...new Set(nets.flatMap(hosts))];
      sock.send(whoIs(true), port, "255.255.255.255", () => {});
      let k = 0;
      const next = () => {
        for (let n = 0; n < 32 && k < list.length; n++, k++) {
          const h = list[k];
          if (h.startsWith("bcast:")) { sock.send(whoIs(true), port, h.slice(6), () => {}); continue; }
          sock.send(whoIs(false), port, h, () => {});
          invoke = (invoke + 1) & 0xff; sock.send(readProp(invoke, DEVICE, ANY, P.objectIdentifier), port, h, () => {});
        }
        if (k < list.length) setTimeout(next, 20); else setTimeout(finish, wait);
      };
      const finish = () => {
        if (done) return; done = true; try { sock.close(); } catch { /* closed */ }
        const devices = [...found.values()].map(({ asked, ...d }) => d).sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
        resolve({ ok: true, asked: list.filter((h) => !h.startsWith("bcast:")).length, devices });
      };
      next();
    });
  });
}

module.exports = { scan, hosts, _t: { whoIs, readProp, parse, decode, appValue } };
