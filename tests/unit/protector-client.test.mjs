// The Protector.Net client: asks again when the server doesn't answer (sign in and reads only),
// never repeats a new override blindly, and shows the panel's own reason for a refusal.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { appRequire } from "../helpers.mjs";
const { makeClient } = appRequire("lib/protector.js");

function server(handler) {
  return new Promise((ok) => { const s = http.createServer(handler); s.listen(0, "127.0.0.1", () => ok(s)); });
}
const fast = (port) => makeClient({ baseUrl: `http://127.0.0.1:${port}`, username: "u", password: "p", timeoutMs: 300, retryWaits: [20, 20] });

test("a sign in that gets no answer the first time is tried again", async () => {
  let auth = 0;
  const s = await server((req, res) => {
    if (req.url === "/auth") { auth++; if (auth === 1) return; res.writeHead(200, { "Set-Cookie": "ss-id=abc; path=/" }); return res.end("{}"); }
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ Results: [{ Id: 1, Name: "P" }] }));
  });
  try {
    const parts = await fast(s.address().port).partitions();
    assert.equal(auth, 2);
    assert.equal(parts.length, 1);
  } finally { s.closeAllConnections(); s.close(); }
});

test("a sign in that never answers fails after three tries", async () => {
  let auth = 0;
  const s = await server((req) => { if (req.url === "/auth") auth++; });
  try {
    await assert.rejects(fast(s.address().port).partitions(), /timeout POST \/auth/);
    assert.equal(auth, 3);
  } finally { s.closeAllConnections(); s.close(); }
});

test("a new override is never sent twice, and a refusal shows the panel's own reason", async () => {
  let posts = 0;
  const s = await server((req, res) => {
    if (req.url === "/auth") { res.writeHead(200, { "Set-Cookie": "ss-id=abc" }); return res.end("{}"); }
    posts++;
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ResponseStatus: { ErrorCode: "ArgumentException", Message: "Overlaps an existing one time run", Errors: [] } }));
  });
  try {
    const c = fast(s.address().port);
    await assert.rejects(c.createOtr({ name: "SD x", description: "", startUtc: "2026-12-04T21:00:00", stopUtc: "2026-12-05T04:59:00", doorId: 1, mode: "Unlock" }),
      (e) => { assert.match(e.message, /-> 400: Overlaps an existing one time run$/); return true; });
    assert.equal(posts, 1);
  } finally { s.closeAllConnections(); s.close(); }
});

test("a new override that gets no answer is not sent again", async () => {
  let posts = 0;
  const s = await server((req, res) => {
    if (req.url === "/auth") { res.writeHead(200, { "Set-Cookie": "ss-id=abc" }); return res.end("{}"); }
    posts++;
  });
  try {
    await assert.rejects(fast(s.address().port).createOtr({ name: "SD x", description: "", startUtc: "2026-12-04T21:00:00", stopUtc: "2026-12-05T04:59:00", doorId: 1, mode: "Unlock" }), /timeout/);
    assert.equal(posts, 1);
  } finally { s.closeAllConnections(); s.close(); }
});
