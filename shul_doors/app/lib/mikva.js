"use strict";
// The mikva magnet controller (ControlByWeb X-600M). It works out the Jewish calendar and
// sunset by itself; Shul Manager only reads its settings and log, and (when allowed) saves
// settings the same way the controller's own setup page does: state.xml?register=value.
const STD_KEYS = ["cgWdSt", "cgWdEn", "cgSbSt", "cgSbEn", "cgYtSt", "cgYtEn", "cgEsOff", "cgEsEn", "cgEyOff", "cgEyEn", "cgIv", "cgPu", "cgCarry", "cgLateEn"];
const HOL_KEYS = ["hErh", "hRh1", "hRh2", "hTzg", "hEyk", "hYk", "hEsk", "hSk1", "hSk2", "hChs", "hHr", "hSa", "hSt", "hChan", "hCh8", "hAbt", "hTae", "hPur", "hShp", "hEps", "hPs1", "hPs2", "hChp", "hE7p", "hPs7", "hPs8", "hEsh", "hSh1", "hSh2", "hSat", "hEtb", "hTb"];
const WRITABLE = new Set([...STD_KEYS, ...HOL_KEYS, "ovProf", "ovExp"]);

function parseStateXml(xml) {
  const out = {};
  const re = /<([A-Za-z][\w]*)>([^<]*)<\/\1>/g; let m;
  while ((m = re.exec(xml))) out[m[1]] = m[2].trim();
  return out;
}
function parsePresets(txt) {
  const arr = [];
  for (let c = 7; c <= 16; c++) arr.push({ code: c, name: "Custom " + (c - 6), start: 720, end: 150, mode: 0, bStart: 0, bEnd: 0, used: false });
  // each entry is code|name|start|end|mode[|no release from|until]. Read them by that shape, so it
  // works however the lines are split (\n, \r\n, \r, or run together with spaces)
  const re = /(\d{1,2})\|([^|\r\n]*)\|(\d+)\|(\d+)\|(\d+)(?:\|(\d+)\|(\d+))?(?=\s|$)/g; let m;
  while ((m = re.exec(String(txt || "")))) {
    const code = parseInt(m[1], 10), x = arr.find((a) => a.code === code); if (!x) continue;
    Object.assign(x, { name: (m[2] || x.name).trim() || x.name, start: +m[3], end: +m[4], mode: +m[5], bStart: +m[6] || 0, bEnd: +m[7] || 0, used: true });
  }
  return arr;
}

function createMikva({ url, username = "admin", password = "", log = () => {}, fetchImpl = (...a) => fetch(...a) }) {
  const base = (() => { const raw = String(url || "").trim(); if (!raw) return ""; try { const u = new URL(/^https?:\/\//i.test(raw) ? raw : "http://" + raw); return (u.origin + u.pathname.replace(/\/([\w.-]+\.html?)?$/i, "")).replace(/\/+$/, ""); } catch { return raw.replace(/#.*$/, "").replace(/\/+$/, ""); } })();   // drop "#/doors" and the like
  const headers = password ? { Authorization: "Basic " + Buffer.from(`${username || "admin"}:${password}`).toString("base64") } : {};
  let last = { ok: false, at: 0, why: base ? "Not checked yet" : "Not set up" };
  // the controller's sign in (its Secure Login page), kept for the next reads: its cookies, and any
  // session given in the page address it sends you to; `seen` says what it gave, for the message
  const jar = {}; let sessQ = "", seen = "";
  const cookieHdr = () => Object.entries(jar).map(([k, v]) => k + "=" + v).join("; ");
  const isLoginPage = (t) => /<html/i.test(t) && /login\.php|id="loginForm"|<title>[^<]*login/i.test(t);
  // when the sign in has run out, the controller answers a file with just "LOGGED_OUT"
  const loggedOut = (t) => /^\s*LOGGED_?OUT\b/i.test(String(t || ""));
  const needsSignIn = (t) => isLoginPage(t) || loggedOut(t);
  function keepCookies(r) {
    const sc = typeof r.headers?.getSetCookie === "function" ? r.headers.getSetCookie() : String(r.headers?.get?.("set-cookie") || "").split(/,(?=\s*[^;,\s]+=)/);
    sc.forEach((c) => { const m = String(c).split(";")[0].trim().match(/^([^=\s]+)=(.*)$/); if (m) jar[m[1]] = m[2]; });
  }
  // what a browser sends with the login page's own request
  const browserish = () => ({ "X-Requested-With": "XMLHttpRequest", Referer: base + "/", Origin: base.replace(/^(https?:\/\/[^/]+).*$/, "$1"), "User-Agent": "Mozilla/5.0 (Shul Manager)", ...(Object.keys(jar).length ? { Cookie: cookieHdr() } : {}) });
  // signs in the way the controller's own Secure Login page does: username and password to login.php,
  // which answers "SUCCESS:<page>"; then opens that page, as the browser does
  async function signIn() {
    if (!password) throw new Error("The controller wants a sign in. Type its username and password into mikva_username and mikva_password in the add-on settings.");
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 10000);
    try {
      const r = await fetchImpl(base + "/login.php", { method: "POST", signal: ac.signal, cache: "no-store",
        headers: { ...browserish(), "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: new URLSearchParams({ username: username || "admin", password }).toString() });
      const txt = String(await r.text()).trim();
      if (!/^SUCCESS/i.test(txt)) throw new Error("The controller didn't accept the mikva username and password in the add-on settings.");
      keepCookies(r);
      const to = txt.replace(/^SUCCESS:?/i, "").trim(), q = to.includes("?") ? to.slice(to.indexOf("?") + 1) : "";
      if (q) sessQ = q;
      if (to) {   // open the page it sends you to, like the browser does; some controllers finish the sign in there
        try { const r2 = await fetchImpl(new URL(to, base + "/").href, { headers: browserish(), signal: ac.signal, cache: "no-store", redirect: "manual" }); keepCookies(r2); await r2.text?.(); } catch { /* the file read below says if it worked */ }
      }
      seen = `it answered "SUCCESS${to ? ":" + to.replace(/=[^&]*/g, "=…") : ""}" and ${Object.keys(jar).length ? "gave a sign in cookie (" + Object.keys(jar).join(", ") + ")" : "gave no sign in cookie"}`;
      log("info", "mikva controller: signed in; " + seen);
    } catch (e) { if (e.name === "AbortError") throw new Error("The controller didn't answer the sign in."); throw e; }
    finally { clearTimeout(t); }
  }
  async function get(path, ms = 6000) {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms);
    try { const signedIn = Object.keys(jar).length || sessQ, url = base + "/" + path + (sessQ && !path.includes("?") ? "?" + sessQ : "");
    const r = await fetchImpl(url, { headers: signedIn ? browserish() : headers, signal: ac.signal, cache: "no-store" }); if (r.status === 401) throw new Error(password ? "The controller didn't accept the mikva username and password in the add-on settings." + (/digest/i.test(r.headers?.get?.("www-authenticate") || "") ? " It wants a kind of sign in Shul Manager doesn't send yet." : "") : "The controller asked for a password. Add it in the add-on settings."); if (!r.ok) throw new Error("The controller answered " + r.status); return await r.text(); }
    catch (e) { if (e.name === "AbortError") throw new Error("The controller didn't answer. Check that it's on and on the network."); throw e; }
    finally { clearTimeout(t); }
  }
  // a text file on the controller: { text } or { why } (it can be slow; one more try)
  async function file(name) {
    let why = "", signed = false;
    for (let i = 0; i < 2; i++) {
      try {
        let t = await get(name, 9000);
        if (needsSignIn(t) && !signed) { signed = true; Object.keys(jar).forEach((k) => delete jar[k]); sessQ = ""; try { await signIn(); } catch (e) { why = e.message; break; } t = await get(name, 9000); }
        if (needsSignIn(t)) { why = `Shul Manager signed in to the controller (${seen}), but it still asked for a sign in.`; break; }
        if (/<html/i.test(t)) {   // a web page instead of the file: say what it was, so the cause can be found
          const title = (t.match(/<title[^>]*>([^<]*)/i) || [])[1] || "", words = t.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          why = `The controller sent a web page instead of ${name}${title.trim() ? ` ("${title.trim().slice(0, 60)}")` : ""}${words ? `: ${words.slice(0, 120)}` : ""}${/log ?in|sign ?in|password|login/i.test(t) ? ". It looks like a sign in page: check the mikva username and password in the add-on settings." : "."}`;
          break;
        }
        return { text: t };
      }
      catch (e) { why = e.message; }
    }
    log("warn", `mikva controller: couldn't read ${name}: ${why}`);
    return { why };
  }
  return {
    configured: !!base,
    status: () => ({ ...last, configured: !!base }),
    async read() {
      if (!base) throw new Error("The mikva controller's address isn't set in the add-on settings.");
      try {
        const s = parseStateXml(await get("state.xml"));
        const num = (k) => (s[k] === undefined || s[k] === "" ? null : Number(s[k]));
        const regs = {}; [...STD_KEYS, ...HOL_KEYS, "ovProf", "ovExp", "manOv", "manExp", "cgVer"].forEach((k) => { const v = num(k); if (v !== null && !isNaN(v)) regs[k] = v; });
        const mt = String(s.time || "").match(/(\d{2}):(\d{2})/);
        const out = { ok: true, regs, relay: s.relay16 !== undefined ? s.relay16 : null, sunset: num("sunToday"), absT: num("absT"), devMin: mt ? +mt[1] * 60 + +mt[2] : null };
        const pre = await file("mikvapre.txt"), lg = await file("mikvalog.txt");
        Object.assign(out, { presets: parsePresets(pre.text), presetsWhy: pre.why || "", log: String(lg.text || "").split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 300), at: Date.now() });
        last = { ok: true, at: Date.now(), why: "" };
        return out;
      } catch (e) { last = { ok: false, at: Date.now(), why: e.message }; throw e; }
    },
    // regs: { key: number }. Writes each, then bumps the version so the controller picks them up.
    async write(regs, cgVer) {
      const keys = Object.keys(regs || {}).filter((k) => WRITABLE.has(k));
      if (!keys.length) throw new Error("Nothing to save.");
      for (const k of keys) { const v = Math.round(Number(regs[k])); if (!Number.isFinite(v) || v < 0 || v > 99999999) throw new Error("A value for " + k + " isn't valid."); }
      for (const k of keys) await get(`state.xml?${k}=${Math.round(Number(regs[k]))}`);
      await get(`state.xml?cgVer=${Math.round(Number(cgVer) || 0) + 1}`);
      log("info", `mikva controller: saved ${keys.length} setting(s)`);
      return { ok: true, saved: keys.length };
    },
    // 0 follow the schedule, 1 release now, 2 hold open; exp is the controller's minute count (0 = until changed)
    async manual(v, exp) {
      if (![0, 1, 2].includes(+v)) throw new Error("Not a valid choice.");
      await get(`state.xml?manExp=${Math.max(0, Math.round(+exp || 0))}`);
      await get(`state.xml?manOv=${+v}`);
      log("info", `mikva controller: manual ${["follow schedule", "release", "hold open"][+v]}`);
      return { ok: true };
    },
  };
}
module.exports = { createMikva, parseStateXml, parsePresets, STD_KEYS, HOL_KEYS };
