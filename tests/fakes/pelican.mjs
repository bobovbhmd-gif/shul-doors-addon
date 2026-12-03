// A pretend Pelican site (api.cgi): a few made up thermostats. Records every "set" it gets and applies it.
import http from "node:http";
export function fakePelican() {
  const mk = (name, serialNo, temperature, heatSetting, coolSetting, system, runStatus) => ({ name, serialNo, temperature, heatSetting, coolSetting, system, fan: "Auto", runStatus,
    setBy: "Schedule", statusDisplay: runStatus === "Off" ? "Idle" : runStatus.startsWith("Heat") ? "Heating" : "Cooling", schedule: "On", frontKeypad: "On", humidity: 41 });
  const T = [mk("Front One", "T1", 67, 70, 76, "Heat", "Heat-Stage1"), mk("Back One", "T2", 68, 70, 76, "Heat", "Off"),
    mk("Hall North", "T3", 63, 65, 76, "Off", "Off"), mk("Hall South", "T4", 62, 65, 76, "Off", "Off"), mk("Study", "T5", 74, 68, 75, "Auto", "Cool-Stage1")];
  const sets = [];
  const kv = (s) => Object.fromEntries(String(s || "").split(";").filter(Boolean).map((x) => { const i = x.indexOf(":"); return [x.slice(0, i), x.slice(i + 1)]; }));
  const server = http.createServer((req, res) => {
    const q = Object.fromEntries(new URL(req.url, "http://x").searchParams);
    let body = "";
    if (q.request === "get" && q.object === "Thermostat") body = T.map((t) => "<Thermostat>" + Object.entries(t).map(([k, v]) => `<${k}>${v}</${k}>`).join("") + "</Thermostat>").join("");
    if (q.request === "set" && q.object === "Thermostat") { const sel = kv(q.selection), val = kv(q.value); sets.push({ sel, val }); const t = T.find((x) => x.serialNo === sel.serialNo); if (t) Object.assign(t, val); }
    res.end(`<result>${body}<success>1</success><message>ok</message></result>`);
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ port: server.address().port, sets, close: () => server.close() })));
}
