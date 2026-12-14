// Planted bugs: proves the tests catch real mistakes. Each bug is put into a fresh copy
// of the add-on (never the real files), the tests run against that copy, and the bug
// counts as caught only if the tests fail. Run: node planted.mjs   (add --ui to include the screen tests)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(here, "..", "shul_doors", "app");
const withUi = process.argv.includes("--ui");

const BUGS = [
  // calendar and zmanim
  ["engine/core.js", "candles:shkia-S.candleOff", "candles:shkia+S.candleOff", "candle lighting after shkiah instead of before"],
  ["engine/core.js", "tzeis:zm(sunUTCms(s,false,98.5))", "tzeis:zm(sunUTCms(s,false,97.5))", "tzeis at the wrong angle"],
  ["engine/core.js", "plag:zm(T-1.25*(T-R)/12)", "plag:zm(T-1.5*(T-R)/12)", "plag hamincha wrong"],
  ["calendar/calgen.py", "if hp.day==30: days=[prevlen,first]", "if hp.day==29: days=[prevlen,first]", "two day Rosh Chodesh picked wrong"],
  ["calendar/calgen.py", "for i in range(2,6): add(s+D(i),f'succos{i+1}','chol_any')", "for i in range(2,5): add(s+D(i),f'succos{i+1}','chol_any')", "a day of chol hamoed Succos missing"],
  ["calendar/calgen.py", "sv={12,13,14,15,16,17}|({18,19} if leap else set())", "sv={12,13,14,15,16,17}|({18} if leap else set())", "Shovavim Tat one week short"],
  ["calendar/calgen.py", "add(d+D(off),f'{tag}{n}','fast_any')", "add(d+D(off+1),f'{tag}{n}','fast_any')", "BaHaB a day late"],
  ["engine/core.js", 'function hebYear(s){let y=0;RH_DAYS.forEach(d=>{if(s>=d)y=+d.slice(0,4)+3761});return y||(RH_DAYS.length?+RH_DAYS[0].slice(0,4)+3760:5787)}', "function hebYear(s){let y=5786;RH_DAYS.forEach(d=>{if(s>=d)y++});return y}", "the old Hebrew year bug (fixed in 0.4.15)"],
  ["engine/core.js", 'return F_TZ.formatToParts(new Date(Date.UTC(y,m-1,d,17))).find(x=>x.type==="timeZoneName").value==="EDT"', 'return m>3&&m<11', "summer clock by month instead of by the real change day"],
  // rule engine
  ["engine/core.js", "const LAYER={schedule:0,event:1,situation:2,top:3}", "const LAYER={schedule:0,event:2,situation:1,top:3}", "events beat situations"],
  ["engine/core.js", 'if(r.rabbi==="away"&&!info.away) return null;', "", "rabbi away rules run when the Rav is here"],
  ["engine/core.js", 'if(r.season==="std"&&info.dst) return null;', "", "winter clock rules run in summer"],
  ["engine/core.js", "if(!r.yields||!r.yields.length||!door) return false;", "return false;", "'Overridden by' choices ignored"],
  ["engine/core.js", "const scen=real?[i=>i]:[i=>({...i,away:true,sits:allSits}),i=>({...i,away:false,sits:allSits})];", "const scen=[i=>i];", "clashes hidden until the Rav is away or a situation is on"],
  ["engine/core.js", "for(let m=Math.max(0,c.a);m<Math.min(1440,c.b);m++)", "for(let m=Math.max(0,c.a);m<=Math.min(1439,c.b);m++)", "rules run one minute too long"],
  ["engine/core.js", '((c.r&&c.r.mode==="Lockdown")?5000:0)', "0", "Lockdown no longer wins in its layer"],
  ["engine/core.js", 'function outHoly(s){return dow(s)===6||(CAL[s]||[]).includes("yt_any")}', "function outHoly(s){return dow(s)===6}", "Shabbos magnet ignores yom tov"],
  ["engine/core.js", "if(!k&&b<=a)b+=1440;", "", "windows past midnight are dropped"],
  // planner: overrides, overlaps, budget
  ["lib/planner.js", "raw.forEach((h, i) => { mine.push(...carve([h], raw.slice(i + 1))); });", "raw.forEach((h) => { mine.push(h); });", "hand overrides overlap each other"],
  ["lib/planner.js", "mine = carve(mine, theirs);", "", "portal overrides overlap Protector.Net's own"],
  ["lib/planner.js", "if (kept.length + day.length > cap)", "if (kept.length > cap)", "budget overshoots (half a day loaded)"],
  ["lib/planner.js", "Math.min(budget, 32 - (foreignActive[door] || 0))", "budget", "Protector.Net's own overrides not counted toward 32"],
  ["lib/planner.js", "const MAX_SPANS_PER_DAY = 20;", "const MAX_SPANS_PER_DAY = 24;", "more than 20 parts a day sent to the panel"],
  ["lib/planner.js", "if (prev && prev.mode === API_MODE[r.v] && prev.stop === start) prev.stop = stop;", "if (false) prev.stop = stop;", "overrides across midnight split in two"],
  // sync
  ["lib/sync.js", "const sendStop = (ms) => hartmann(minute(ms) - 60000);", "const sendStop = (ms) => hartmann(minute(ms));", "no 1 minute gap between overrides"],
  ["lib/sync.js", 'const write = mode !== "practice";', "const write = true;", "practice mode writes to the doors"],
  ["lib/sync.js", "const have = otrs.filter((o) => o.pid === pid && o.desc.startsWith(TAG) && o.stop > now);", "const have = otrs.filter((o) => o.pid === pid && o.stop > now);", "people's own overrides get deleted"],
  ["lib/sync.js", "if (leftover.size > 3 && mode !== \"restore\" && mode !== \"practice\")", "if (leftover.size > 30 && mode !== \"restore\" && mode !== \"practice\")", "safety stop for many dropped doors removed"],
  ["lib/sync.js", "else if (byName.length > 1)", "else if (byName.length > 99)", "a door named twice gets guessed"],
  ["lib/sync.js", "if ((await act(\"update panels\", () => client.updatePanels())) !== undefined) store.needUpdate = false;", "store.needUpdate = false; await act(\"update panels\", () => client.updatePanels());", "failed panel update forgotten"],
  ["lib/outputs.js", 'const managed = mode === "live" || mode === "practice" || (mode === "pilot" && pilotDoors.includes(o.id));', 'const managed = mode !== "restore";', "magnet run in pilot without being listed"],
  // texting: the text only mikva person
  ["lib/textbot.js", 'if (!mk) res = { status: "refused", why: "this person may not ask the mikva temperature" };', "if (false) res = null;", "anyone may read the mikva by text"],
  ["server.js", "const can = us.filter((u) => !u.textOnly);", "const can = us;", "a text only person can open Shul Manager"],
  ["server.js", 'if (who.textOnly) return send(res, 200, { ok: false, error: `${who.name} is text only and has no sign-in.` });', "", "a login can be made for a text only person"],
  ["server.js", 'return `${x.name}: ${t}, ${x.cur >= x.set - 1 ? "ready" : "not ready yet"}`;', 'return `${x.name}: ${t}, ${x.cur >= x.set - 10 ? "ready" : "not ready yet"}`;', "a pool 9 degrees short says ready"],
  ["server.js", "status: (u) => mtStatusText({ simple: !!u.textOnly })", "status: (u) => mtStatusText()", "text only people get set points and heating"],
  ["lib/textbot.js", "if (mikva && mikva.can(u) && mikva.only && mikva.only(u)) {", "if (false) {", "a text only person's texts go to the AI instead of the same reply"],
  ["server.js", "Send any message to this number, any time, and you'll get each pool's temperature and whether it's ready.", "Welcome.", "the welcome text has no instructions"],
  ["server.js", 'if (!meAdmin(req)) return send(res, 403, { error: "Only a super admin can send the welcome text." });', "", "anyone can send the welcome text"],
  ["server.js", "if (!textOn() && !mtTextOk(textUsers().find((x) => x.phone === from))) return;", "if (!textOn()) return;", "mikva questions unanswered while door texting is off"],
  // mikva thermostat schedules (the Nov 2026 15 Ave hot bug)
  ["lib/mtemp.js", "const sc = ratioScale(Number(m.currentTemp), toC(x.cur, x.unit)) || ratioScale(Number(m.targetTemp), toC(x.set, x.unit));", "const c0 = toC(x.set, x.unit), r0 = Number(m.targetTemp); const sc = r0 && c0 ? (Math.abs(r0 / c0 - 100) < Math.abs(r0 / c0 - 10) ? 100 : 10) : 10;", "the old scale guess from the target (schedule written ten times too small)"],
  ["lib/mtemp.js", "if (!sc) throw new Error(", "if (!sc) return 10; if (0) throw new Error(", "a schedule written when the scale isn't known"],
  ["lib/mtemp.js", "if (x.sched !== true) return;   // set by hand right now", "return;   // set by hand right now", "a wrong schedule write goes unnoticed"],
  ["lib/time.js", "const exact = cands.filter((c) => wallKey(c) === wallKeyNaive(naive)).sort((p, q) => p - q);", "const exact = cands.filter((c) => wallKey(c) === wallKeyNaive(naive)).sort((p, q) => q - p);", "fall back day uses the second 1 AM"],
  // HVAC holds (0.5.0)
  ["lib/hvac.js", 'if (opt.lock) val.keypad = "Off";', "", "a hold with Lock keypad leaves the keypad open"],
  ["lib/pelican.js", 'if (v.keypad === "On" || v.keypad === "Off") val.frontKeypad = v.keypad;', "", "the keypad setting never reaches Pelican"],
  ["lib/hvac.js", "if ((s.hvHold[serial] || {}).lock) val.keypad", "if (0) val.keypad", "the keypad stays locked after the hold ends"],
  ["lib/hvac.js", "if (x.start <= t) {", "if (true) {", "a hold set for later starts right away"],
  ["lib/hvac.js", 'return (st().hvLock || {})[serial] ? entries.map((e) => ({ ...e, keypad: "Off" })) : entries;', "return entries;", "a locked keypad comes unlocked at the next schedule change"],
  ["lib/hvac.js", 'const r = await act(t, what, () => pelican.set(serial, { keypad: val }));', 'const r = await act(t, what, () => pelican.set(serial, { keypad: val, schedule: "Off" }));', "locking the keypad stops the schedule (turns into a hold)"],
  ["lib/protector.js", "(safe(method, path) ? patient(method, path, opts) : raw(method, path, opts))", "raw(method, path, opts)", "a sign in that gets no answer is not tried again"],
  ["lib/protector.js", "(safe(method, path) ? patient(method, path, opts)", "(true ? patient(method, path, opts)", "a new override is sent again after no answer (could make two)"],
  ["lib/protector.js", "if (rs && (rs.Message || rs.ErrorCode)) return", "if (false) return", "a refusal shows raw panel text instead of its reason"],
  ["lib/planner.js", "list.filter((x) => x.stop - x.start >= 2 * 60000)", "list", "a 1 minute override at 11:59 PM is sent"],
  ["lib/sync.js", "if (run && run.n >= 2)", "if (run && run.n >= 1)", "a lone minute counts as a door that differs"],
  ["engine/core.js", "if(!S.yieldWhile&&givesWay(r,info,door,seen)) return null;", "if(givesWay(r,info,door,seen)) return null;", "an override still turns the other rule off all day after the switch"],
  ["engine/core.js", "+(lv&&c.r?lv.get(c.r)*1000:0)", "", "the list order decides instead of the choice"],
  ["engine/core.js", "if(S.yieldWhile&&(yieldsTo(A.x.r,B.x.r,door)||yieldsTo(B.x.r,A.x.r,door))) continue;", "", "a choice made still shows as a clash"],
  // mikva magnet controller
  ["lib/mikva.js", "\\|([^|\\r\\n]*)\\|", "\\|([^|\\s]*)\\|", "a custom schedule name with a space in it is lost"],
  ["lib/mikva.js", "if (isLoginPage(t) && !signed)", "if (false && !signed)", "Shul Manager doesn't sign in to the controller"],
  ["lib/mikva.js", "headers: signedIn ? browserish() : headers", "headers: headers", "the controller's sign in isn't sent with the next reads"],
  ["lib/mikva.js", "if (!/^SUCCESS/i.test(txt))", "if (false)", "a refused sign in isn't noticed"],
  ["lib/mikva.js", "for (let i = 0; i < 2; i++)", "for (let i = 0; i < 1; i++)", "a slow custom schedule file isn't tried again"],
  ["lib/mikva.js", "presetsWhy: pre.why || \"\"", "presetsWhy: \"\"", "an unread custom schedule file shows as none found"],
  ["lib/mikva.js", "/\\/([\\w.-]+\\.html?)?$/i", "/\\/(index\\.html?)?$/i", "a page name after the controller address breaks it"],
  // mikva air handler (Modbus)
  ["lib/ahu.js", "if (/Modbus error 1$/.test(e.message) && s === 0) { noKind.add(K.k); break; }", "", "a kind the unit doesn't offer is asked for piece by piece every scan"],
  ["lib/ahu.js", "catch (e) { if (dead(e)) throw e; refused.add(K.k + x); }", "catch (e) { if (dead(e)) throw e; }", "refused ranges aren't remembered (and not reported)"],
  ["lib/ahu.js", "const dead = (e) => !/^Modbus error \\d+$/.test(e.message);", "const dead = (e) => /didn't answer|refused|ECONN|EHOST|ENET/.test(e.message);", "a wrong address reads as an empty unit"],
  ["lib/ahulog.js", "const fresh = !fs.existsSync(f(file)) || fullDay !== day", "const fresh = !fs.existsSync(f(file))", "after a restart the values that never move are missing from the log"],
  ["lib/ahulog.js", "else if (any) fs.appendFileSync", "else fs.appendFileSync", "the log writes a line even when nothing changed"],
  ["lib/ahulog.js", "if (first.has(sig) && !lab.name && !KNOWN[key]) { first.get(sig).also.push(a); continue; }", "", "copies of a value aren't folded under it"],
  ["lib/ahulog.js", "if (mark && mark[kind] && mark[kind][a] !== undefined && mark[kind][a] !== v) r.was = mark[kind][a];", "", "moved since the mark shows nothing"],
  ["lib/ahulog.js", "n.slice(0, 10) < cut) fs.unlinkSync", "n.slice(0, 10) < \"0\") fs.unlinkSync", "old days of the log are never deleted"],
  ["lib/ahu.js", "  outside: 442,", "  outside: 422,", "Outside shows the air after the coil again"],
  ["lib/ahu.js", "const s = signed(w); return s <= -40 ? null : Math.round(s) / 10;", "const s = signed(w); return s <= -40 ? null : Math.round(s);", "air handler temperatures not scaled by 10"],
  ["lib/ahu.js", "return Number.isFinite(t) ? Math.round((t - now) / 60000) : null;", "return Number.isFinite(t) ? Math.round((now - t) / 60000) : null;", "a clock ahead reads as behind"],
  ["lib/ahu.js", "const ok = after.off !== null && Math.abs(after.off) <= 1;", "const ok = true;", "Set unit clock now says it worked without checking the unit"],
  ["lib/ahu.js", "const p = time.parts(now()), vals", "const p = time.parts(now() + 6 * 3600e3), vals", "the clock is set to the wrong time"],
  ["lib/ahu.js", "  roomRH: 434,", "  roomRH: 438,", "room humidity shows the dew point"],
  ["lib/ahu.js", "  roomTarget: 485,", "  roomTarget: 486,", "the room target shows the heating setpoint"],
  ["lib/ahu.js", "if (!Number.isFinite(v) || v < SP_MIN || v > SP_MAX) throw", "if (!Number.isFinite(v)) throw", "a setpoint outside 60° to 85° is written"],
  ["lib/ahu.js", "if (which === \"cool\" && heat != null && v < heat + SP_GAP) throw", "if (false) throw", "cooling can be set below heating"],
  ["lib/ahu.js", "const ok = after === v;\n    return { ok, which,", "const ok = true;\n    return { ok, which,", "a setpoint the unit ignored is reported as saved"],
  // 0.7.2: settings, compressors, the change log, the report, the contractor's sign-in
  ["lib/ahu.js", "const ok = after === v;\n    return { ok, key,", "const ok = true;\n    return { ok, key,", "a setting the unit ignored is reported as saved"],
  ["lib/ahu.js", "if (a == null || b == null || b - a >= gap) continue;", "continue;", "settings can be put out of order (heating above cooling, a damper below its lowest)"],
  ["lib/ahu.js", "if (!Number.isFinite(v) || v < x.min || v > x.max) throw new Error(`Pick ${x.name", "if (!Number.isFinite(v)) throw new Error(`Pick ${x.name", "a setting outside its limits is written"],
  ["lib/ahu.js", "const setWord = (x, v) => (x.f === \"s\" || x.f === \"c\" ? Math.round(v) : Math.round(v * 10));", "const setWord = (x, v) => Math.round(v);", "settings written at a tenth of the value"],
  ["lib/ahu.js", "{ key: \"suctionPsi\", at: 3,", "{ key: \"suctionPsi\", at: 2,", "suction pressure shows the discharge pressure"],
  ["lib/ahuchg.js", "if (w && at - w.at < OURS && w.value === to) continue;", "", "Shul Manager's own changes are counted again as made at the unit"],
  ["lib/ahuchg.js", "found.push(add({ at, key: x.key,", "if (0) found.push(add({ at, key: x.key,", "changes made at the unit are missed"],
  ["lib/ahureport.js", "(i + 1 < rs.length ? rs[i + 1].t : end) - r.t, STEP)", "(i + 1 < rs.length ? rs[i + 1].t : end) - r.t, 864e5)", "hours with no readings count as running in the report"],
  ["lib/ahureport.js", "if (r && r.t <= s && s - r.t <= FRESH)", "if (r && r.t <= s)", "the report fills 15 minute rows from old readings"],
  ["lib/ahureport.js", "const RANGES = { day: { days: 1, slot: 5 * 60e3 }", "const RANGES = { day: { days: 1, slot: 15 * 60e3 }", "Stats shows a day in 15 minute steps"],
  ["lib/ahureport.js", "if (date > today) date = today;", "", "Stats lets a day after today be picked"],
  ["lib/ahureport.js", "else if (!on && st != null) { out.push([st, r.t]); st = null; }", "else if (!on && st != null) { out.push([st, r.t]); }", "Stats counts one long run instead of each start"],
  ["public/hvac.html", "const t0=dayStart(D.from),t1=dayStart(addDays(D.to,1));", "const t0=dayStart(D.from),t1=dayStart(D.to);", "Stats squeezes the graphs, losing the last day"],
  ["lib/ahulog.js", "const ZIP_AFTER = 35", "const ZIP_AFTER = 400", "The readings log never compresses old days"],
  ["lib/ahureport.js", "prev: range === \"day\"", "prev: true", "Stats compares a day with last week"],
  ["lib/ahureport.js", "const pTo = cmp || addDays(r.from, -1)", "const pTo = addDays(r.from, -1)", "Stats ignores the days picked to compare with"],
  ["public/hvac.html", "ST.date=addDays(ST.date||today,+sd.dataset.stday*STDAYS[ST.range]);", "ST.date=addDays(ST.date||today,+sd.dataset.stday);", "Stats ‹ moves 90 days back by one day"],
  ["lib/ahureport.js", "if (n > YEAR) throw new Error(\"Pick at most a year.\");", "", "Stats Custom takes more than a year"],
  ["public/hvac.html", "clockLine(NOW)+(HV.sched?clockTools(NOW):\"\")", "clockLine(NOW)+clockTools(NOW)", "contractors get the clock buttons"],
  ["lib/cfaccess.js", "if (!auds.includes(tag)) throw", "if (false) throw", "a sign-in for another Cloudflare page lets the contractor in"],
  ["lib/cfaccess.js", "if (!ok) throw new Error(\"Not signed in.\");", "", "a sign-in with a forged signature lets someone in"],
  ["lib/cfaccess.js", "if (!body.exp || body.exp < t - 30) throw", "if (false) throw", "a run out sign-in still works"],
  ["lib/ahu.js", "cool: { reg: 485, name: \"cooling\" }, heat: { reg: 486,", "cool: { reg: 486, name: \"cooling\" }, heat: { reg: 485,", "cooling and heating setpoints written to each other's place"],
  ["lib/ahu.js", "3: \"Cooling\", 4: \"Drying the air\", 5: \"Off\",", "3: \"Off\", 4: \"Drying the air\", 5: \"Cooling\",", "Cooling and Off swapped"],
  ["lib/ahu.js", "  dayCoils: 647,", "  dayCoils: 648,", "each band's days are read one coil off"],
  ["lib/ahu.js", "if (was.min !== b.min) regs.push", "regs.push", "a schedule change rewrites minutes that didn't change"],
  ["lib/ahu.js", "if (!days.some(Boolean)) throw new Error(`Time ${i + 1} has no days.", "if (false) throw new Error(`Time ${i + 1} has no days.", "a time with no days is sent to the unit"],
  ["lib/ahu.js", "if (!countFirst && want.length !== cur.count) {", "if (false) {", "adding a time never tells the unit to use it"],
  ["lib/ahu.js", "const parts = [];\n  for (let i = 0; i < 7; i++) {\n    if (!on[i]) continue;", "const parts = [];\n  for (let i = 0; i < 7; i++) {\n    if (!on[i]) continue; parts.push(short[order[i]]); continue;", "the days read one by one instead of Sun to Thu"],
  ["lib/ahuchg.js", "if (schedOurs && at - schedOurs.at < OURS && schedOurs.text === toText) return null;", "", "a schedule change from Shul Manager is logged again as made at the unit"],
  ["lib/ahu.js", "const act = s.bands.slice(0, s.count);", "const act = s.bands;", "spare times past the count are logged as changes"],
  ["lib/ahu.js", "[[477, 14], [503, 2], [577, 6],", "[[477, 14], [577, 6],", "the supply air setpoints aren't read from the unit"],
  ["lib/ahu.js", "{ key: \"saClg\", reg: 504,", "{ key: \"saClg\", reg: 478,", "Supply air when cooling points at the Start Set Up setting again"],
  ["lib/ahu.js", "[\"clgRstMin\", \"clgRstMax\", 0], ", "", "Cooling supply lowest no longer kept below highest"],
  ["lib/ahu.js", "{ key: \"clgRstMin\", reg: 490,", "{ key: \"clgRstMin\", reg: 489,", "Clg Rst Min points at Clg Rst Max"],
  ["lib/ahu.js", "const quiet = (e) => answered > 0 && /didn't answer/.test(e.message);", "const quiet = (e) => false;", "one quiet part of the unit stops the whole scan again"],
  ["lib/ahu.js", "if (out.noAnswer.length > 8)", "if (out.noAnswer.length > 9999)", "a unit that stops answering part way keeps the scan going for ever"],
  ["lib/ahuchg.js", "for (let r = 215; r <= 263; r++) if (x.h[r] == null) return null;", "", "a read with a quiet part looks like the times changed"],
  // the week plan (0.7.7)
  ["lib/ahuplan.js", "if (key === \"shabbos\") return info.w === 6;", "if (key === \"shabbos\") return info.w === 5;", "the week plan takes Friday for Shabbos"],
  ["lib/ahuplan.js", "const CHANUKA = [\"erev_chanuka\", \"chanuka1\",", "const CHANUKA = [\"chanuka1\",", "erev Chanuka left out of Chanuka"],
  ["lib/ahuplan.js", "const CHANUKA = [\"erev_chanuka\", \"chanuka1\", \"chanuka2\", \"chanuka3\", \"chanuka4\", \"chanuka5\", \"chanuka6\", \"chanuka7\"];", "const CHANUKA = [\"erev_chanuka\", \"chanuka1\", \"chanuka2\", \"chanuka3\", \"chanuka4\", \"chanuka5\", \"chanuka6\", \"chanuka7\", \"zos_chanuka\"];", "Zos Chanuka runs the Chanuka times"],
  ["lib/ahuplan.js", "if ((k.wd || []).length && !k.wd.includes(info.w)) continue;", "", "special days run on weekdays they were kept off"],
  ["lib/ahuplan.js", "map.get(key).days[(d.w + 6) % 7] = true;", "map.get(key).days[d.w] = true;", "the week written to the unit a day off (unit weeks start Monday)"],
  ["lib/ahuplan.js", "bands.length > 16 ?", "bands.length > 99 ?", "more than the unit's 16 times let through"],
  ["lib/ahuplan.js", "return a.length === b.length && a.every((x, i) => x === b[i]);", "return a.length === b.length;", "the plan thinks the unit has its times when it doesn't"],
  ["lib/ahuplan.js", "? z + (+at.o || 0) : null;", "? z : null;", "minutes after candle lighting ignored"],
  ["lib/ahuplan.js", "closed: !!k.closed, times: k.closed ? [] : t(k.times || [], name)", "closed: !!k.closed, times: t(k.times || [], name)", "a closed day keeps times"],
  ["lib/ahuwarm.js", "(c.need === \"cool\" && ra <= target)", "(c.need === \"cool\" && ra < target - 1)", "warm up counted as reached too late"],
  ["lib/ahuwarm.js", "if (h[481] == null || h[417] == null", "if (false", "a quiet read counts as the unit turning off"],
];
const UI_BUGS = [
  ["public/hvac.html", "if(p.mode===\"live\"&&PL.plan.mode!==\"live\"&&!confirm(", "if(false&&!confirm(", "the week plan runs the unit without asking", "ui"],
  ["server.js", "if (!who.sched) return send(res, 403, { error: \"Only a super admin can change the week plan.\" });", "", "a contractor can change the week plan", "ui"],
  ["server.js", "if (cur && ahuPlanLib.sameBands(cur, wk.bands))", "if (cur)", "the week plan never writes to the unit", "ui"],
  ["public/index.html", "if(S.yieldWhile||!isAdmin()||", "if(!isAdmin()||", "the override switch card stays after switching", "ui"],
  ["public/index.html", "if(A[m].r.mode===B[m].r.mode){m++;continue}", "if(true){m++;continue}", "the override switch list shows nothing", "ui"],
  ["public/index.html", "if(seen){const A=Math.max(t,seen.t),B=Math.min(t+h,seen.b);if(B-A>120){t=A;h=B-A}}", "", "pop-ups placed under Home Assistant's top bar or below the screen again (fixed in 0.4.17)", "ui"],
  ["public/index.html", "const measure=()=>{try{if(!sent", "const measure=()=>{return;try{if(!sent", "the visible part never measured afresh (only when the amount on screen changes)", "ui"],
  ["public/index.html", '<footer class="mkfoot"><button type="button" class="btn pri mkGoB">Save</button></footer>', "", "the mikva window has no Save button at the bottom again (Done hid under Home Assistant\'s bar)", "ui"],
  ["public/index.html", "${bands.slice().sort((x,y)=>x.hour*60+x.min-(y.hour*60+y.min)).map(", "${bands.map(", "the air handler's on/off times shown out of clock order", "ui"],
  ["public/index.html", 'const F={moving,mark:since,named,all:regs}[AHR_F]||moving', 'const F=regs', "All readings ignores the Moved since mark filter", "ui"],
  ["public/index.html", "const hero=a.returnAir;", "const hero=a.outside;", "the room temperature shows the outside air", "ui"],
  ["public/index.html", ".ph-txt{min-width:0;max-width:100%}", "", "phone pages scroll sideways again (fixed in 0.4.15)", "ui"],
  ["public/index.html", 'if(t==="activity")renderLog();', 'if(t==="activity"){renderLog();null.x}', "a script error on the Activity screen", "ui"],
  ["public/index.html", 'const n=$("#hvSearch");if(n){n.focus();', 'const n=$("#hvSearch");if(0){n.focus();', "typing in the HVAC search loses the box after each letter", "ui"],
  ["public/index.html", "const extra={lock:!!HVQ.lock};", "const extra={};", "Lock keypad in the Hold window does nothing", "ui"],
  ["public/index.html", 'if(HVARM!=="a:"+id){', 'if(0){', "one tap on an area switch turns the whole area off with no second tap", "ui"],
  ["server.js", "const v = { system: b.system, heat: b.heat, cool: b.cool, fan: b.fan };", "const v = b;", "a hold for later keeps the whole request", "ui"],
  // HVAC tabs in the new look, on the new schedules (0.5.1)
  ["public/index.html", 'HOST.classList.toggle("cm",!!el.closest(".cmx"));', "", "Schedules lose the HVAC colors (the old look again)", "ui"],
  ["public/index.html", "TODAY=`${p.year}-${p.month}-${p.day}`", "TODAY=iso(new Date())", "Schedules say the computer's day, not New York's", "ui"],
  ["public/index.html", "if(hvCfg().v4)return !!HV4.planFor(serial,todayNY());", "", "History and Home think no thermostat has a schedule", "ui"],
  ["public/index.html", 'if(p&&p.v4)return p.v4.kind==="sp";', "", "the History week sheet breaks on the new schedules", "ui"],
  ["public/index.html", '"Until the next change"}\n  if(!hvHasSched(t.serial))return "No schedule here";', '"Until the next change"}\n  if(!hvSchedOf(t.serial))return "No schedule here";', "a thermostat's line says No schedule here", "ui"],
  ["public/index.html", "sc=hvSchedOf(x.serial)||(hvCfg().v4&&", "sc=hvSchedOf(x.serial)||(0&&", "Setup says No schedule here for every thermostat", "ui"],
  ["public/index.html", '${one?"":`<div class="hv-er"><span class="lb">Fan</span>', '${0?"":`<div class="hv-er"><span class="lb">Fan</span>', "Fan shows twice in one thermostat's window", "ui"],
  ["public/index.html", `const CMI={hold:'<svg class="cm-clk" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10 8.5v7M14 8.5v7"/>`, `const CMI={hold:'<svg class="cm-clk" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>`, "holds show the Schedule clock again", "ui"],
  ["public/index.html", 'body:JSON.stringify({serials:[sr],lock})', 'body:JSON.stringify({serials:[sr],lock:true})', "the Keypad switch can't unlock", "ui"],
  ["public/index.html", '<div class="cm-panel"><div class="cm-go">${tabs', '<div class="cm-panel"><div class="cm-go"><button type="button" data-hvhold>Hold several</button>${tabs', "the extras are back in the menu", "ui"],
  ["public/index.html", '<button class="btn pri" type="button" data-hvsavego>Save scene</button>', '<button class="btn pri" type="button" data-hvgo>Save scene</button>', "a new scene starts instead of being saved", "ui"],
  ["public/index.html", 'if(HVARM!=="qdel:"+id){', 'if(false){', "a scene is deleted on the first tap", "ui"],
  ["public/index.html", '${q.scene?"":`      <div class="hv-er"><span class="lb">Keypad', '${false?"":`      <div class="hv-er"><span class="lb">Keypad', "a scene shows the keypad lock", "ui"],
  ["public/index.html", "${p.doors.length>3?p.doors.length+\" doors\":p.doors.map(doorName).join(\", \")}: ${clashDays(p)}", "${p.doors.length>3?p.doors.length+\" doors\":p.doors.map(doorName).join(\", \")}: ${condText(p.a.inc)}", "the clash box lists every day the rule is set for", "ui"],
  ["public/index.html", 'data-ahcauto${cf.auto?" checked":""}${tested?"":" disabled"}>', 'data-ahcauto${cf.auto?" checked":""}>', "the automatic clock fix can be turned on before the button was tested", "ui"],
  ["public/index.html", "bad=off!=null&&Math.abs(off)>5", "bad=false", "a clock 6 hours ahead isn't flagged", "ui"],
  ["public/index.html", "if(ch.length===2&&AHSP.heat<AHU.roomHeatTarget)ch.reverse();", "", "lowering both setpoints writes cooling first (the 2° gap breaks in between)", "ui"],
  ["public/index.html", "if(AHSP.cool-(AHSP.heat??-99)<2){", "if(false){", "the setpoint editor sends cooling too close to heating", "ui"],
  ["public/index.html", "${a.roomTarget!=null?`<div class=\"ahu-target\">", "${0?`<div class=\"ahu-target\">", "the room target line is missing", "ui"],
  ["server.js", " && (y.textOnly === \"hvac\" || y.role === \"Super admin\"));", ");", "any Shul Manager user with an email gets into the contractor page", "ui"],
  ["server.js", "if (!who.write) return send(res, 403", "if (false) return send(res, 403", "a view only contractor can change settings", "ui"],
  ["server.js", "if (!meAdmin(req)) return send(res, 403, HVAC_NO(", "if (false) return send(res, 403, HVAC_NO(", "anyone in Shul Manager opens the air handler page", "ui"],
  ["server.js", "  return send(res, 404, { error: \"Not here.\" });", "  server.emit(\"request\", req, res);", "the contractor's address reaches the rest of Shul Manager", "ui"],
  ["public/hvac.html", "const ready=changed&&(!x.adv||ED.ack)&&", "const ready=changed&&", "advanced settings save without the second confirm", "ui"],
  ["public/hvac.html", "<details class=\"adv\"${ADV_OPEN?\" open\":\"\"}>", "<details class=\"adv\" open>", "advanced settings are open from the start", "ui"],
  ["public/hvac.html", "$(\"#back\").hidden=!!HV.outside;", "$(\"#back\").hidden=false;", "the contractor's page has a link into Shul Manager", "ui"],
  ["public/index.html", ".ptabs{display:flex;gap:22px;margin-top:10px;overflow-x:auto;scrollbar-width:none}", ".ptabs{display:flex;gap:22px;margin-top:10px;scrollbar-width:none}", "tab row no longer scrolls on its own", "ui"],
  ["server.js", "if (!who.sched) return send(res, 403", "if (false) return send(res, 403", "the contractor can change the unit's on and off times", "ui"],
  ["public/hvac.html", "can=!!HV.sched&&live.every(b=>b.days)", "can=live.every(b=>b.days)", "the contractor's page offers to change the times", "ui"],
  ["public/hvac.html", "if(!b.days.some(Boolean)){BED.err=", "if(false){BED.err=", "a time with no days can be added on the page", "ui"],
  ["public/hvac.html", ".sheet-bg{inset:auto 0;top:var(--vvt,0px);height:var(--vvh,100dvh)}", "", "pop-ups on the HVAC page fall off the bottom inside Home Assistant again", "ui"],
  ["public/hvac.html", "root.style.setProperty(\"--vvh\",h+\"px\");", "", "the HVAC page stops measuring the part of the screen you can see", "ui"],
  ["public/hvac.html", "turn=90*(1-p/100);", "turn=45;", "the dampers on the air diagram look the same open or shut", "ui"],
  ["public/hvac.html", "${fan(985,420,52,true)}", "${fan(985,420,52)}", "the supply fan on the diagram stays still while it runs", "ui"],
  ["public/hvac.html", "${SETS.list.some(x=>!x.sure)?`<p class=\"note\">", "${true?`<p class=\"note\">", "the not yet checked note shows even when every setting is proven", "ui"],
  ["public/hvac.html", "const run=(a.fan||0)>0;", "const run=false;", "the air diagram never shows the fan turning", "ui"],
  ["public/hvac.html", "${T(33,438,f1(a.oaDamper))}", "${T(33,438,\"0.0\")}", "the air diagram shows the fresh air damper shut whatever it is", "ui"],
];

const list = [...BUGS.map((b) => [...b, "unit"]), ...(withUi ? UI_BUGS : [])];
const rows = []; let missed = 0;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sd-planted-"));
try {
  for (const [file, find, repl, why, suite] of list) {
    const copy = path.join(tmpRoot, "app");
    fs.rmSync(copy, { recursive: true, force: true });
    fs.cpSync(APP, copy, { recursive: true });
    const f = path.join(copy, file), src = fs.readFileSync(f, "utf8");
    const n = src.split(find).length - 1;
    if (n !== 1) { rows.push(["SETUP", why, `text to change found ${n} times in ${file}`]); missed++; continue; }
    fs.writeFileSync(f, src.replace(find, repl));
    const files = fs.readdirSync(path.join(here, suite)).filter((x) => x.endsWith(".test.mjs")).map((x) => path.join(suite, x));
    const r = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...files], { cwd: here, env: { ...process.env, SD_APP_DIR: copy }, encoding: "utf8", timeout: 600000 });
    const failed = (r.stdout.match(/^\s*not ok \d+ - (.*)$/gm) || []).map((l) => l.replace(/^\s*not ok \d+ - /, "")).filter((l) => !/\.test\.mjs$/.test(l));
    // caught only when a named test fails; a crash (for example a typo in the planted bug) proves nothing
    if (r.status === 0) { rows.push(["MISSED", why, ""]); missed++; }
    else if (!failed.length) { rows.push(["BROKEN", why, "the copy did not run: " + (r.stdout + r.stderr).split("\n").find((l) => /Error/.test(l))]); missed++; }
    else rows.push(["caught", why, failed.slice(0, 2).join("; ")]);
    process.stdout.write(r.status === 0 ? "x" : ".");
  }
} finally { fs.rmSync(tmpRoot, { recursive: true, force: true }); }
console.log("\n");
for (const [s, why, by] of rows) console.log(`${s.padEnd(7)} ${why}${by ? "\n          by: " + by.slice(0, 160) : ""}`);
console.log(`\n${rows.length - missed} of ${rows.length} planted bugs caught.`);
process.exit(missed ? 1 : 0);

