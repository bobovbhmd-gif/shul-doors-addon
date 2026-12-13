"use strict";
// Checks the sign-in that Cloudflare Access puts on each request to the contractor's page
// (the Cf-Access-Jwt-Assertion header): signed by the shul's Cloudflare team, for this one
// application (its Audience tag), not expired. Gives back the email the person signed in with.
// Only Node's own crypto; the team's public keys are fetched and kept for an hour.
const crypto = require("crypto");

const b64 = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");

function createCfAccess({ team, aud, certsUrl = "", fetchImpl = (...a) => fetch(...a), now = () => Date.now() }) {
  const host = String(team || "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const teamHost = !host ? "" : host.includes(".") ? host : `${host}.cloudflareaccess.com`;
  const tag = String(aud || "").trim();
  let keys = null, keysAt = 0;
  const configured = () => !!(teamHost && tag);
  async function getKeys(force) {
    if (keys && !force && now() - keysAt < 3600e3) return keys;
    const r = await fetchImpl(certsUrl || `https://${teamHost}/cdn-cgi/access/certs`);
    if (!r.ok) throw new Error("Cloudflare's sign-in keys didn't load (" + r.status + ")");
    const j = await r.json();
    keys = new Map((j.keys || []).map((k) => [k.kid, crypto.createPublicKey({ key: k, format: "jwk" })])); keysAt = now();
    return keys;
  }
  // the email, or throws why not
  async function verify(token) {
    if (!configured()) throw new Error("The contractor page isn't set up yet.");
    const parts = String(token || "").split(".");
    if (parts.length !== 3) throw new Error("Not signed in.");
    let head, body;
    try { head = JSON.parse(b64(parts[0]).toString("utf8")); body = JSON.parse(b64(parts[1]).toString("utf8")); } catch { throw new Error("Not signed in."); }
    if (head.alg !== "RS256") throw new Error("Not signed in.");
    let k = (await getKeys()).get(head.kid);
    if (!k) k = (await getKeys(true)).get(head.kid);   // Cloudflare turned its keys over
    if (!k) throw new Error("Not signed in.");
    const ok = crypto.verify("RSA-SHA256", Buffer.from(parts[0] + "." + parts[1]), k, b64(parts[2]));
    if (!ok) throw new Error("Not signed in.");
    const auds = Array.isArray(body.aud) ? body.aud : [body.aud];
    if (!auds.includes(tag)) throw new Error("This sign-in is for another page.");
    if (body.iss && body.iss !== `https://${teamHost}`) throw new Error("This sign-in is from another Cloudflare team.");
    const t = now() / 1000;
    if (!body.exp || body.exp < t - 30) throw new Error("The sign-in ran out. Reload the page.");
    if (body.nbf && body.nbf > t + 30) throw new Error("Not signed in.");
    const email = String(body.email || "").trim().toLowerCase();
    if (!email) throw new Error("This sign-in has no email.");
    return email;
  }
  return { configured, verify, teamHost };
}

module.exports = { createCfAccess };
