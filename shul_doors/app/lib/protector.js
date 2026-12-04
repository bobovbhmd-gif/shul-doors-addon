"use strict";
// Minimal Protector.Net REST client. Same endpoints and request shapes as the
// hitchin999/protector_net Home Assistant integration (which has been tested
// against real panels). The panel's certificate is self-signed, so we accept it.
const http = require("http"), https = require("https");

class ProtectorError extends Error {}

function makeClient({ baseUrl, username, password, partitionId = null, log = () => {}, timeoutMs = 20000, retryWaits = [3000, 10000] }) {
  let cookie = null;
  const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });

  function raw(method, path, { json, query } = {}) {
    const u = new URL(baseUrl.replace(/\/$/, "") + path);
    if (query) for (const [k, v] of Object.entries(query)) if (v !== null && v !== undefined) u.searchParams.set(k, v);
    const body = json === undefined ? null : Buffer.from(JSON.stringify(json));
    const lib = u.protocol === "https:" ? https : http;
    return new Promise((resolve, reject) => {
      const req = lib.request(u, { method, agent: u.protocol === "https:" ? agent : undefined, timeout: timeoutMs,
        headers: { "Content-Type": "application/json", ...(body ? { "Content-Length": body.length } : {}), ...(cookie ? { Cookie: `ss-id=${cookie}` } : {}) } },
        (res) => { const chunks = []; res.on("data", (c) => chunks.push(c)); res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
          resolve({ status: res.statusCode, headers: res.headers, data });
        }); });
      req.on("timeout", () => req.destroy(new ProtectorError(`timeout ${method} ${path}`)));
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    });
  }

  // The server sometimes doesn't answer for a moment (seen once on a morning sign in).
  // Asking again is safe for reads, the sign in and PUTs (same result twice), so those
  // get two more tries. New overrides and deletes are never repeated blindly.
  async function patient(method, path, opts) {
    for (let i = 0; ; i++) {
      try { return await raw(method, path, opts); }
      catch (e) {
        if (i >= retryWaits.length) throw e;
        log("warn", `Protector.Net didn't answer ${method} ${path} (${e.message}), trying again`);
        await new Promise((ok) => setTimeout(ok, retryWaits[i]));
      }
    }
  }
  const safe = (method, path) => method === "GET" || method === "PUT" || path === "/auth";
  const send = (method, path, opts) => (safe(method, path) ? patient(method, path, opts) : raw(method, path, opts));
  // the panel's own reason ({"ResponseStatus":{"Message":"..."}}), not the raw answer
  function why(d) {
    const rs = d && typeof d === "object" && (d.ResponseStatus || d.responseStatus);
    if (rs && (rs.Message || rs.ErrorCode)) return String(rs.Message || rs.ErrorCode).slice(0, 300);
    return typeof d === "string" ? d.slice(0, 200) : JSON.stringify(d).slice(0, 200);
  }

  async function login() {
    const r = await send("POST", "/auth", { json: { Username: username, Password: password } });
    if (r.status === 401 || r.status === 403) throw new ProtectorError("Protector.Net rejected the username or password");
    if (r.status >= 400) throw new ProtectorError(`login failed (${r.status})`);
    const sc = [].concat(r.headers["set-cookie"] || []).map((c) => /ss-id=([^;]+)/.exec(c)).find(Boolean);
    if (!sc) throw new ProtectorError("login gave no ss-id cookie");
    cookie = sc[1];
  }

  async function call(method, path, opts) {
    if (!cookie) await login();
    let r = await send(method, path, opts);
    if (r.status === 401) { await login(); r = await send(method, path, opts); }
    if (r.status >= 400) throw new ProtectorError(`${method} ${path} -> ${r.status}: ${why(r.data)}`);
    return r.data;
  }
  const results = (d) => (Array.isArray(d) ? d : (d && d.Results) || []);

  // Reads every page. A server may send fewer per page than asked (a cap), so a short
  // first page doesn't mean the end: keep going until a page is empty, repeats, or
  // the total it reports is reached.
  async function pages(path, query = {}) {
    const all = [], seen = new Set(), per = query.PerPage || 100;
    let first = 0;
    for (let p = 1; p < 200; p++) {
      const d = await call("GET", path, { query: { ...query, PageNumber: p, PerPage: per } });
      const got = results(d);
      if (!got.length) break;
      const fresh = got.filter((x) => !(x && x.Id != null && seen.has(x.Id)));
      if (!fresh.length) break;                       // the server ignores PageNumber
      for (const x of fresh) if (x && x.Id != null) seen.add(x.Id);
      all.push(...fresh);
      const total = d && !Array.isArray(d) ? (d.Total ?? d.TotalCount ?? d.TotalResults) : null;
      if (total != null && Number.isFinite(+total) && all.length >= +total) break;
      if (p === 1) first = got.length;
      else if (got.length < first) break;             // a short page after full ones: the last
    }
    return all;
  }
  const api = {
    login,
    async partitions() { return results(await call("GET", "/api/Partitions/ByPrivilege/Manage_Doors", { query: { PageNumber: 1, PerPage: 500 } })); },
    async setPartition(id) { partitionId = id; },
    get partitionId() { return partitionId; },
    async doors() { return pages("/api/Doors", { PartitionId: partitionId, PerPage: 500 }); },
    async setDoorTimeZone(doorId, tzId) { return call("PUT", `/api/Doors/${doorId}`, { json: { Properties: [{ Name: "DoorTimeZoneId", Value: Number(tzId) }] } }); },
    async timeZones() { return pages("/api/DoorTimeZones", { PartitionId: partitionId, PerPage: 500 }); },
    async createTimeZone(name, description, spans) {
      const r = await call("POST", "/api/DoorTimeZones", { json: { PartitionIds: [Number(partitionId)], Name: name.slice(0, 60), Description: description.slice(0, 255), TimeSpans: spans } });
      let id = r && r.Id;
      if (!id) { // Hartmann sometimes answers Id 0 on success; find it by name and tag
        const found = (await api.timeZones()).find((t) => t.Name === name.slice(0, 60) && t.Description === description.slice(0, 255));
        id = found && found.Id;
      }
      if (!id) throw new ProtectorError(`could not create Door Time Zone ${name}`);
      return Number(id);
    },
    async timeZone(tzId) { const d = await call("GET", `/api/DoorTimeZones/${tzId}`); return (d && d.Result) || d; },
    // The list may come without the times. Ask for one schedule's times, trying the
    // likely addresses; what each answered is kept so the report can show it.
    async timeSpans(tzId) {
      const tried = [];
      const pick = (d) => { if (!d) return null; if (Array.isArray(d)) return d; const r = d.Result || d;
        if (Array.isArray(r.TimeSpans)) return r.TimeSpans; if (Array.isArray(r.Results)) return r.Results; if (Array.isArray(r)) return r; return null; };
      for (const p of [`/api/DoorTimeZones/${tzId}/TimeSpans`, `/api/DoorTimeZones/${tzId}`]) {
        try { const d = await call("GET", p); const sp = pick(d); tried.push({ p, ok: true, got: JSON.stringify(d).slice(0, 300) }); if (sp && sp.length) return { spans: sp, tried }; }
        catch (e) { tried.push({ p, ok: false, got: String(e.message).slice(0, 150) }); }
      }
      return { spans: null, tried };
    },
    async setTimeSpans(tzId, spans) { return call("PUT", `/api/DoorTimeZones/${tzId}/TimeSpans`, { json: { Id: Number(tzId), TimeSpans: spans } }); },
    async deleteTimeZone(tzId) { return call("DELETE", `/api/DoorTimeZones/${tzId}`); },
    async otrs() { return pages("/api/OneTimeRunTimeZones/Doors", { PerPage: 100 }); },
    async createOtr({ name, description, startUtc, stopUtc, doorId, mode }) {
      const r = await call("POST", "/api/OneTimeRunTimeZones/Doors", { json: { Name: name.slice(0, 60), Description: (description || "").slice(0, 255),
        StartTime: startUtc, StopTime: stopUtc, Doors: [{ Id: Number(doorId), Mode: mode }], Dates: [{ StartTime: startUtc, StopTime: stopUtc }] } });
      return r && r.Id;
    },
    async deleteOtr(id) { return call("DELETE", `/api/OneTimeRunTimeZones/Doors/${id}`); },
    async modeLegend() {   // {index: name} for schedules that report the mode as a number
      const d = await call("GET", "/api/TimeSpanStates/DoorTimeZoneMode"); const out = {};
      for (const x of (Array.isArray(d) ? d : (d && d.Results) || [])) if (x && x.index !== undefined) out[Number(x.index)] = x.name || x.Name;
      return out;
    },
    // buzz doors open for their normal unlock time (like the release button); not a schedule change
    // Read only: what Protector.Net says about outputs (relays), so output scheduling can be built
    // on exactly how this server stores them. Nothing is changed.
    async probeOutputs() {
      const out = { tried: [], ops: [] };
      const get = async (path, query) => {
        try { const d = await call("GET", path, { query }); out.tried.push({ p: path, ok: true, got: JSON.stringify(d).slice(0, 2500) }); return d; }
        catch (e) { out.tried.push({ p: path, ok: false, got: String(e.message).slice(0, 160) }); return null; }
      };
      const list = await get("/api/Outputs", { PartitionId: partitionId, PageNumber: 1, PerPage: 50 });
      const zones = await get("/api/OutputTimeZones", { PartitionId: partitionId, PageNumber: 1, PerPage: 50 });
      await get("/api/TimeSpanStates/OutputTimeZoneMode");
      await get("/api/OneTimeRunTimeZones/Outputs", { PageNumber: 1, PerPage: 20 });
      // each output's own schedule
      const zoneIds = new Set();
      for (const o of results(list)) for (const [k, v] of Object.entries(o || {})) if (/TimeZoneId$/i.test(k) && v != null) zoneIds.add(v);
      for (const z of results(zones)) if (z && z.Id != null) zoneIds.add(z.Id);   // the list comes without times
      for (const id of [...zoneIds].slice(0, 3)) await get(`/api/OutputTimeZones/${id}`);
      for (const o of results(list).slice(0, 3)) if (o && o.Id != null) await get(`/api/Outputs/${o.Id}`);   // which schedule it follows
      // the server's list of API operations about outputs
      try { const r = await raw("GET", "/metadata"); if (typeof r.data === "string") out.ops = [...new Set((r.data.match(/[A-Za-z]*Output[A-Za-z]*/g) || []))].slice(0, 80); } catch { /* not offered */ }
      return out;
    },
    async outputZones() { return pages("/api/OutputTimeZones", { PartitionId: partitionId, PerPage: 100 }); },
    async outputZoneSpans(id) { const d = await call("GET", `/api/OutputTimeZones/${id}`); const r = (d && d.Result) || d; return (r && r.TimeSpans) || []; },
    async setOutputZoneSpans(id, spans) { return call("PUT", `/api/OutputTimeZones/${id}/TimeSpans`, { json: { Id: Number(id), TimeSpans: spans } }); },
    // ---- guest codes: temporary PIN users (same calls as the integration's temp codes) ----
    async users() { return results(await call("GET", `/api/Partitions/${partitionId}/Users`, { query: { PageNumber: 1, PerPage: 500 } })); },
    async securityLevelId() { try { const l = results(await call("GET", "/api/SecurityLevels", { query: { PageNumber: 1, PerPage: 50 } })); return (l[0] && l[0].Id) || 1; } catch { return 1; } },
    async createUser({ first, last, startUtc, endUtc, securityLevelId = 1 }) {
      const r = await call("POST", "/api/Users", { json: { FirstName: first.slice(0, 60), LastName: last.slice(0, 60), SecurityLevelId: securityLevelId, Partitions: [Number(partitionId)], AccessGroups: [],
        IsMaster: false, IsSupervisor: false, IsSecurity: false, FirstCardInEnabled: false, HandicapOpener: false, CanTripleSwipe: false, StartedOn: startUtc, ExpiresOn: endUtc } });
      if (!r || !r.Id) throw new ProtectorError("creating the user gave no Id");
      return Number(r.Id);
    },
    async addCard(userId, name, card, siteCode, type = "Card") {
      return call("POST", `/api/Users/${userId}/Credentials`, { json: { Name: String(name).slice(0, 60), CredentialType: type, SiteCode: Number(siteCode) || 0, CardNumber: Number(card), PinNumber: 0 } });
    },
    async addPin(userId, name, pin) {
      return call("POST", `/api/Users/${userId}/Credentials`, { json: { Name: ("PIN-" + name).slice(0, 60), CredentialType: "PinOnly", SiteCode: 0, CardNumber: 0, PinNumber: Number(pin) } });
    },
    async setUserTimes(userId, startUtc, endUtc) {
      return call("PUT", `/api/Users/${userId}`, { json: { Properties: [{ Name: "StartedOn", Value: startUtc }, { Name: "ExpiresOn", Value: endUtc }] } });
    },
    // Hartmann sometimes answers 400 while the user is in fact gone: check before calling it a failure
    async deleteUser(userId) {
      try { await call("DELETE", `/api/Users/${userId}`, { query: { forceDelete: "true" } }); return true; }
      catch (e) {
        if (!cookie) await login();
        const r = await raw("GET", `/api/Users/${userId}`);
        if (r.status === 404) return true;
        throw e;
      }
    },
    async user(userId) { const d = await call("GET", `/api/Users/${userId}`); return (d && d.Result) || d; },
    async credentials(userId) { return results(await call("GET", `/api/Users/${userId}/Credentials`, { query: { PageNumber: 1, PerPage: 50 } })); },
    async setUserExpires(userId, value) { return call("PUT", `/api/Users/${userId}`, { json: { Properties: [{ Name: "ExpiresOn", Value: value }] } }); },
    async apgs() { return results(await call("GET", "/api/AccessPrivilegeGroups", { query: { PartitionId: partitionId, PageNumber: 1, PerPage: 500 } })); },
    async apgReaders(apgId) { return results(await call("GET", `/api/AccessPrivilegeGroups/${apgId}/Readers`)); },
    async readersOf(doorId) { return results(await call("GET", `/api/AccessPrivilegeGroups/AvailableReaders/${partitionId}`, { query: { PageNumber: 1, PerPage: 500 } })).filter((r) => Number(r.DoorId) === Number(doorId)); },
    async alwaysZoneId() {
      try { const l = results(await call("GET", "/api/UserTimeZones", { query: { PageNumber: 1, PerPage: 100 } }));
        const z = l.find((t) => /always|24\/7|all day|anytime|no restriction/i.test(t.Name || "")); return z ? Number(z.Id) : 2; } catch { return 2; }
    },
    async holidayGroupId() { const l = results(await call("GET", "/api/UserHolidayGroups", { query: { PageNumber: 1, PerPage: 100 } })); return l[0] && l[0].Id; },
    async createApg(name, description, holidayGroupId) {
      const r = await call("POST", "/api/AccessPrivilegeGroups", { json: { GroupType: "Local", Name: name.slice(0, 60), Description: description.slice(0, 255), HolidayTimeZoneGroupId: holidayGroupId, PartitionId: Number(partitionId) } });
      let id = r && r.Id;
      if (!id) { const f = (await api.apgs()).find((a) => a.Name === name.slice(0, 60)); id = f && f.Id; }
      if (!id) throw new ProtectorError(`could not create access group ${name}`);
      return Number(id);
    },
    async apgAddReader(apgId, readerId, zoneId) { return call("PUT", `/api/AccessPrivilegeGroups/${apgId}/Readers/${readerId}/${zoneId}`, { json: {} }); },
    async apgAddUser(apgId, userId) { return call("PUT", `/api/AccessPrivilegeGroups/${apgId}/Users/${userId}`, { json: {} }); },
    async apgRemoveUser(apgId, userId) { return call("DELETE", `/api/AccessPrivilegeGroups/${apgId}/Users/${userId}`); },
    async pulseDoors(ids) { return call("POST", "/api/PanelCommands/PulseDoor", { json: { DoorIds: ids.map(Number) } }); },
    async updatePanels() { return call("POST", "/api/PanelCommands/UpdateAll", { json: {} }); },
  };
  return api;
}

module.exports = { makeClient, ProtectorError };
