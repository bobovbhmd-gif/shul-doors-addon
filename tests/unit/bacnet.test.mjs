// BACnet scan is read only: finds a device by asking each address directly and reads its name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const bac = require("../../shul_doors/app/lib/bacnet.js");
const fake = fileURLToPath(new URL("../fakes/bacnet-device.cjs", import.meta.url));

test("network to address list", () => {
  assert.equal(bac.hosts("192.168.1.0/24").length, 255); // 254 hosts plus the broadcast
  assert.equal(bac.hosts("10.0.0.0/16").length, 0); // too big, refused
  assert.equal(bac.hosts("nonsense").length, 0);
});

test("finds the device and reads its name, vendor and model", async () => {
  const port = 47900 + Math.floor(Math.random() * 50);
  const p = spawn(process.execPath, [fake, String(port), "127.0.0.2"]);
  await new Promise((r) => p.stdout.once("data", r));
  try {
    const r = await bac.scan({ nets: ["127.0.0.0/30"], wait: 600, port });
    assert.equal(r.ok, true);
    assert.equal(r.devices.length, 1);
    const d = r.devices[0];
    assert.equal(d.ip, "127.0.0.2"); assert.equal(d.inst, 2001);
    assert.equal(d.objectName, "Test AHU"); assert.equal(d.vendorName, "Test Vendor"); assert.equal(d.modelName, "TX-100");
  } finally { p.kill(); }
});

test("nothing there means an empty list, not an error", async () => {
  const r = await bac.scan({ nets: ["127.0.0.8/30"], wait: 300, port: 47999 });
  assert.equal(r.ok, true); assert.equal(r.devices.length, 0);
});
