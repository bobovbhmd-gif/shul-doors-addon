// The mikva magnet controller: reading its custom schedules (mikvapre.txt) the way the
// controller saves them, and saying why when the file can't be read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { req } from "../helpers.mjs";

const { createMikva, parsePresets } = req("./lib/mikva.js");
const FILE = ["7|בדיקה|700|140|0|900|1100", "8|יום טוב א|500|120|0|600|700", "11|ערב ב|40|130|1|0|0", "13|Sample Friday|50|150|1|0|0", "16|Custom 10|720|150|0|0|0"];
const used = (t) => parsePresets(t).filter((p) => p.used).map((p) => [p.code, p.name, p.start, p.end, p.mode, p.bStart, p.bEnd]);
const WANT = [[7, "בדיקה", 700, 140, 0, 900, 1100], [8, "יום טוב א", 500, 120, 0, 600, 700], [11, "ערב ב", 40, 130, 1, 0, 0], [13, "Sample Friday", 50, 150, 1, 0, 0], [16, "Custom 10", 720, 150, 0, 0, 0]];

test("custom schedules are read however the lines are split", () => {
  for (const sep of ["\n", "\r\n", "\r", " "]) assert.deepEqual(used(FILE.join(sep)), WANT, JSON.stringify(sep));
});

// a pretend controller: answers state.xml, and the files as told
function box(files) {
  const calls = [];
  const fetchImpl = async (url) => {
    const name = url.split("/").pop(); calls.push(name);
    const f = files[name];
    const v = typeof f === "function" ? f(calls.filter((c) => c === name).length) : f;
    if (v instanceof Error) throw v;
    if (v == null) return { ok: true, status: 200, text: async () => "<html>not found</html>" };
    return { ok: true, status: 200, text: async () => v };
  };
  return { calls, m: createMikva({ url: "http://box", fetchImpl }) };
}
const STATE = "<datavalues><cgWdSt>720</cgWdSt><time>12:00:00</time></datavalues>";

test("the controller's custom schedules reach Shul Manager", async () => {
  const { m } = box({ "state.xml": STATE, "mikvapre.txt": FILE.join("\n"), "mikvalog.txt": "a\nb" });
  const r = await m.read();
  assert.deepEqual(r.presets.filter((p) => p.used).map((p) => p.name), WANT.map((w) => w[1]));
  assert.equal(r.presetsWhy, "");
  assert.deepEqual(r.log, ["a", "b"]);
});

test("a slow answer is tried once more", async () => {
  const { m, calls } = box({ "state.xml": STATE, "mikvapre.txt": (n) => (n === 1 ? new Error("The controller didn't answer.") : FILE.join("\n")), "mikvalog.txt": "" });
  const r = await m.read();
  assert.equal(r.presets.filter((p) => p.used).length, 5);
  assert.equal(calls.filter((c) => c === "mikvapre.txt").length, 2);
});

test("when the file can't be read, it says why instead of 'none found'", async () => {
  const { m } = box({ "state.xml": STATE, "mikvapre.txt": () => new Error("The controller didn't answer."), "mikvalog.txt": "" });
  const r = await m.read();
  assert.equal(r.presets.filter((p) => p.used).length, 0);
  assert.match(r.presetsWhy, /didn't answer/);
  const { m: m2 } = box({ "state.xml": STATE, "mikvalog.txt": "" });
  assert.match((await m2.read()).presetsWhy, /sent a web page instead of mikvapre\.txt: not found\.$/);
  const { m: m3 } = box({ "state.xml": STATE, "mikvapre.txt": "<html><head><title>Login</title></head><body><form>Password <input type=password></form></body></html>", "mikvalog.txt": "" });
  assert.match((await m3.read()).presetsWhy, /wants a sign in/);
});

test("a wrong username or password is named as such", async () => {
  const fetchImpl = async (u) => (u.endsWith("state.xml") ? { ok: true, status: 200, text: async () => STATE } : { ok: false, status: 401, headers: { get: () => 'Digest realm="x"' }, text: async () => "" });
  const r = await createMikva({ url: "192.0.2.7", password: "x", fetchImpl }).read();
  assert.match(r.presetsWhy, /didn't accept the mikva username and password.*kind of sign in/);
});

test("the address works with or without a page name after it", async () => {
  for (const url of ["192.0.2.7", "http://192.0.2.7/", "192.0.2.7/setup.html", "http://192.0.2.7/index.html", "http://192.0.2.7/mikva-settings-page-A.html"]) {
    const seen = [];
    const m = createMikva({ url, fetchImpl: async (u) => { seen.push(u); return { ok: true, status: 200, text: async () => (u.endsWith("state.xml") ? STATE : "") }; } });
    await m.read();
    assert.equal(seen[0], "http://192.0.2.7/state.xml", url);
  }
});

// a pretend controller with the Secure Login page: files only after login.php said SUCCESS
const LOGIN_PAGE = '<html><head><title>X-600M Login</title></head><body><form id="loginForm"><label>Username:</label><input name="username"><label>Password:</label><input type="password" name="password"></form><script>$.ajax({type:"POST",url:"login.php"})</script></body></html>';
function secureBox({ user = "admin", pass = "right" } = {}) {
  const st = { logins: 0, session: "" };
  const fetchImpl = async (url, o = {}) => {
    const name = url.split("/").pop();
    if (name === "login.php") {
      assert.equal(o.method, "POST");
      assert.match(o.headers["Content-Type"], /x-www-form-urlencoded/);
      const b = new URLSearchParams(o.body); st.logins++;
      if (b.get("username") !== user || b.get("password") !== pass) return { ok: true, status: 200, headers: { getSetCookie: () => [] }, text: async () => "FAIL" };
      st.session = "s" + st.logins;
      return { ok: true, status: 200, headers: { getSetCookie: () => [`sessionid=${st.session}; path=/; HttpOnly`] }, text: async () => "SUCCESS:/index.html" };
    }
    if (name === "state.xml") return { ok: true, status: 200, text: async () => STATE };
    const signedIn = st.session && (o.headers?.Cookie || "").includes("sessionid=" + st.session);
    return { ok: true, status: 200, text: async () => (!signedIn ? LOGIN_PAGE : name === "mikvapre.txt" ? FILE.join("\n") : "log line") };
  };
  return { st, fetchImpl };
}

test("signs in like the controller's Secure Login page, then reads the custom schedules", async () => {
  const { st, fetchImpl } = secureBox();
  const m = createMikva({ url: "192.0.2.7", username: "admin", password: "right", fetchImpl });
  const r = await m.read();
  assert.equal(r.presetsWhy, "");
  assert.deepEqual(r.presets.filter((p) => p.used).map((p) => p.name), WANT.map((w) => w[1]));
  assert.deepEqual(r.log, ["log line"]);
  await m.read();
  assert.equal(st.logins, 1, "the sign in is kept for the next read");
  st.session = "expired";   // the controller forgot the session: sign in again
  assert.equal((await m.read()).presetsWhy, "");
  assert.equal(st.logins, 2);
});

test("a wrong or missing login is named plainly", async () => {
  const bad = await createMikva({ url: "192.0.2.7", password: "wrong", ...secureBox() }).read();
  assert.match(bad.presetsWhy, /didn't accept the mikva username and password/);
  const none = await createMikva({ url: "192.0.2.7", ...secureBox() }).read();
  assert.match(none.presetsWhy, /wants a sign in\. Type its username and password into mikva_username and mikva_password/);
});
