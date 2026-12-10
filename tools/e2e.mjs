// End-to-end check against a local stack:
//   node tools/mock-discord.mjs &  (cd worker && npx wrangler dev) &  node tools/e2e.mjs
// Needs a fresh local database (rm -rf worker/.wrangler && npm run migrate:local -w worker).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(new URL("../worker/package.json", import.meta.url));
const WebSocket = require("ws");
const BASE = "http://localhost:8787";
const MOCK = "http://localhost:8788";
const sim = (name) => execFileSync("node", [new URL("./addon-sim.mjs", import.meta.url).pathname, name], { encoding: "utf8" });
const step = (s) => console.log(`✓ ${s}`);

class Browser {
  cookies = new Map();
  async fetch(path, init = {}) {
    const res = await fetch(path.startsWith("http") ? path : BASE + path, {
      ...init,
      redirect: "manual",
      headers: { ...(init.headers ?? {}), cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") },
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const [k, v] = pair.split("=");
      if (v) this.cookies.set(k, v);
      else this.cookies.delete(k);
    }
    return res;
  }
  async login(userId) {
    await fetch(`${MOCK}/_as/${userId}`);
    let res = await this.fetch("/auth/login");
    res = await this.fetch(res.headers.get("location"));
    return this.fetch(res.headers.get("location"));
  }
  json(path, body, method = body === undefined ? "GET" : "POST") {
    return this.fetch(path, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json", origin: BASE },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text() }));
  }
}

const upload = (token, text) =>
  fetch(`${BASE}/api/upload`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "text/plain" }, body: text }).then(
    async (r) => ({ status: r.status, body: await r.json().catch(() => null) }),
  );

async function linkUploader(browser) {
  const start = await (await fetch(`${BASE}/api/uploader/link/start`, { method: "POST", body: JSON.stringify({ device: "TEST-PC" }) })).json();
  const poll = () => fetch(`${BASE}/api/uploader/link/poll`, { method: "POST", body: JSON.stringify({ secret: start.secret }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  assert.equal((await poll()).body.status, "pending");
  assert.equal((await browser.json(`/api/uploader/link/${start.code}`)).body.device, "TEST-PC");
  assert.equal((await browser.json("/api/uploader/link/approve", { code: start.code })).status, 200);
  const done = await poll();
  assert.equal(done.body.status, "approved");
  assert.equal((await poll()).status, 410, "token is handed over only once");
  return done.body.token;
}

const anon = new Browser();
assert.equal((await anon.json("/api/me")).status, 401);
assert.equal((await anon.json("/api/roster")).status, 401);
assert.equal((await upload("nwu_bogus", "x")).status, 401);
step("signed-out visitors and unknown uploaders get 401");

const mark = new Browser();
let res = await mark.login("1");
assert.equal(res.status, 302);
assert.equal(res.headers.get("location"), "/settings");
let me = (await mark.json("/api/me")).body;
assert.equal(me.user.isSuperuser, true);
assert.equal(me.configured, false);
step("first sign-in becomes the super user and is sent to settings");

const early = new Browser();
assert.equal((await early.login("2")).status, 403);
step("nobody else can sign in before the server and role are chosen");

const options = (await mark.json("/api/admin/options")).body;
assert.deepEqual(options.guilds.map((g) => g.name), ["Neverwhere"]);
const roles = (await mark.json("/api/admin/options?guild=900")).body.roles;
assert.deepEqual(roles.map((r) => r.name), ["Officer", "Guild Member", "Friend"]);
const saved = await mark.json("/api/admin/config", { guildId: "900", roleId: "501" });
assert.equal(saved.body.ok, true, JSON.stringify(saved.body));
step(`super user picks server + role (${saved.body.message})`);

for (const id of ["77", "9"]) {
  const b = new Browser();
  res = await b.login(id);
  assert.equal(res.status, 403);
  assert.equal(await res.text(), "403 Forbidden");
  assert.equal((await b.json("/api/roster")).status, 401);
}
step("strangers and members without the role get a bare 403 Forbidden");

const jaina = new Browser();
assert.equal((await jaina.login("2")).status, 302);
const valeera = new Browser();
assert.equal((await valeera.login("6")).status, 302);
assert.equal((await jaina.json("/api/admin/status")).status, 403);
assert.equal((await jaina.json("/api/admin/config", { guildId: "900", roleId: "503" })).status, 403);
let roster = (await jaina.json("/api/roster")).body;
assert.equal(roster.players.length, 8);
assert.ok(roster.players.every((p) => p.main === null));
step("role members sign in, see 8 players, and cannot reach admin routes");

const evil = await jaina.fetch("/api/players/2/main", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: "{}" });
assert.equal(evil.status, 403);
step("cross-site POSTs are refused");

// Live updates.
const messages = [];
const ws = new WebSocket("ws://localhost:8787/api/ws", { headers: { cookie: `nw_session=${jaina.cookies.get("nw_session")}` } });
ws.on("message", (d) => messages.push(JSON.parse(String(d) === "pong" ? '{"type":"pong"}' : String(d))));
await new Promise((r, j) => (ws.on("open", r), ws.on("error", j)));
await new Promise((r, j) => {
  const bad = new WebSocket("ws://localhost:8787/api/ws");
  bad.on("unexpected-response", (_, resp) => (assert.equal(resp.statusCode, 401), r()));
  bad.on("open", () => j(new Error("unauthenticated websocket was accepted")));
});
const nextDiff = async () => {
  for (let i = 0; i < 50; i++) {
    const at = messages.findIndex((m) => m.type === "diff");
    if (at >= 0) return messages.splice(at, 1)[0];
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("no websocket diff arrived");
};
step("websocket connects for members only");

const markToken = await linkUploader(mark);
const first = await upload(markToken, sim("thrall"));
assert.deepEqual(first.body, { ok: true, guilds: 1, members: 14, changed: 14 });
let diff = await nextDiff();
assert.equal(Object.keys(diff.players).length, 7);
assert.equal(diff.players["1"].main.name, "Thrall");
assert.deepEqual(Object.keys(diff.players["1"]).sort(), ["alts", "main", "notes"]);
step("uploader links via the device flow; first upload reaches the websocket as a diff");

roster = (await jaina.json("/api/roster")).body;
const row = (name) => roster.players.find((p) => p.name === name);
assert.deepEqual(row("Thrall").alts.map((a) => `${a.name} ${a.level}`), ["Gazlowe 42", "Bankofthrall 5"]);
assert.equal(row("Jaina Proudmoore").main.name, "Jaina");
assert.deepEqual(row("Jaina Proudmoore").alts.map((a) => a.name), ["Kalecgos"]);
assert.equal(row("Uther | Holy").main.name, "Uther");
assert.deepEqual(row("Sylvanas").alts.map((a) => a.name), ["Nathanos"]);
assert.equal(row("Fresh Recruit").main, null);
assert.deepEqual(row("Valeera").alts.map((a) => a.name), ["Rexxar"], "Rexxar is on Valeera's WoW account, says her addon");
assert.deepEqual(roster.unlinked.map((c) => c.name).sort(), ["Guldan", "Mysteryman"]);
step("characters are matched to Discord members by name, guild note and shared WoW account");

let player = (await jaina.json("/api/players/1")).body;
const thrall = player.characters[0];
assert.equal(thrall.detail.source, "self");
assert.equal(thrall.detail.gear["16"].name, "Sulfuras, Hand of Ragnaros");
assert.equal(thrall.detail.gear["16"].quality, 5);
assert.deepEqual(thrall.detail.professions.map((p) => p.name), ["Blacksmithing", "Mining", "Cooking", "Fishing"]);
assert.equal(thrall.detail.stats.armor, 4321);
assert.equal(thrall.detail.talentNodes, "104757:2:133715,104772:2:133692,104773:5:133716", "talent nodes, for the Wowhead link");
assert.equal(thrall.officerNote, undefined, "officer notes hidden from members");
assert.equal((await mark.json("/api/players/1")).body.characters[0].officerNote, "Founder");
const uther = (await jaina.json("/api/players/3")).body.characters[0];
assert.equal(uther.detail.source, "inspect");
assert.equal(uther.detail.spec, "Retribution");
assert.equal(Object.keys(uther.detail.gear).length, 13);
const anduin = (await jaina.json("/api/players/5")).body.characters[0];
assert.deepEqual(anduin.detail.professions.map((p) => p.name), ["Alchemy", "Herbalism", "First Aid"]);
const val = (await jaina.json("/api/players/6")).body.characters.find((ch) => ch.name === "Valeera");
assert.deepEqual(val.detail.professions.map((p) => `${p.name} ${p.rank} ${p.recipes}`), ["Leatherworking 250 2", "Skinning 300 0"]);
assert.deepEqual(val.detail.gear["16"], { id: 2092, name: "Worn Dagger", quality: 1, ilvl: 2, link: null });
assert.equal(val.detail.spec, "Subtlety");
const kits = (await jaina.json("/api/characters/Valeera-Stormrage/recipes/Leatherworking")).body;
assert.deepEqual(kits.recipes.map((r) => r.name), ["Cured Heavy Hide", "Thick Armor Kit"]);
step("detail pages carry own, inspected and guild-shared data; officer notes are super-user only");
step("another player's addon supplies her professions, recipes and gear without her running the uploader");

assert.deepEqual((await upload(markToken, sim("thrall"))).body, { ok: true, guilds: 1, members: 14, changed: 0 });
step("re-uploading the same file changes nothing");

// Jaina claims her character by hand, then uploads a later session.
assert.equal((await jaina.json("/api/characters/Thrall-Stormrage/owner", { memberId: "2" })).status, 403);
assert.equal((await jaina.json("/api/characters/Guldan-Stormrage/owner", { memberId: "2" })).status, 200);
diff = await nextDiff();
assert.deepEqual(Object.keys(diff.players["2"]).sort(), ["alts", "notes"]);
assert.deepEqual(diff.players["2"].alts.map((a) => a.name), ["Guldan", "Kalecgos"]);
assert.equal(diff.unlinked["Guldan-Stormrage"], null);
step("a member can claim an unlinked character, and not someone else's");

const jainaToken = await linkUploader(jaina);
const second = await upload(jainaToken, sim("jaina"));
assert.equal(second.body.members, 13);
diff = await nextDiff();
assert.deepEqual(diff.players, { "1": { alts: [{ key: "Gazlowe-Stormrage", name: "Gazlowe", level: 43, class: "ROGUE" }, { key: "Bankofthrall-Stormrage", name: "Bankofthrall", level: 5, class: "WARRIOR" }] }, "5": { notes: [{ name: "Anduin", note: "Main - healer, on holiday" }] } });
assert.deepEqual(diff.unlinked, { "Mysteryman-Stormrage": null });
assert.ok(diff.characters.includes("Jaina-Stormrage"));
step("a later upload sends only the changed rows and columns");

player = (await mark.json("/api/players/3")).body;
assert.equal(player.characters[0].detail.gear["16"].name, "Sulfuras, Hand of Ragnaros", "inspect data survives another player's upload");
assert.equal((await mark.json("/api/players/1")).body.characters[0].officerNote, "Founder", "kept when the uploader cannot see officer notes");
assert.equal((await upload(markToken, sim("thrall"))).body.changed, 0, "an older file cannot undo newer data");
assert.equal((await jaina.json("/api/roster")).body.unlinked.some((c) => c.name === "Mysteryman"), false);
step("older uploads cannot overwrite newer data");

// Recipes, search index and the officer role.
player = (await jaina.json("/api/players/1")).body;
assert.equal(player.characters[0].detail.professions[0].recipes, 2);
const smith = (await jaina.json("/api/characters/Thrall-Stormrage/recipes/Blacksmithing")).body;
assert.deepEqual(smith.recipes.map((r) => r.name), ["Arcanite Reaper", "Lionheart Helm"]);
assert.equal(smith.profession.rank, 300);
assert.equal(smith.owner.id, "1");
assert.equal((await jaina.json("/api/characters/Thrall-Stormrage/recipes/Alchemy")).status, 404);
const found = (await jaina.json("/api/search-index")).body.characters;
assert.deepEqual(found["Thrall-Stormrage"].professions[0], { name: "Blacksmithing", rank: 300, recipes: ["Arcanite Reaper", "Lionheart Helm"] });
assert.ok(found["Uther-Stormrage"].gear.includes("Sulfuras, Hand of Ragnaros"));
step("professions link to their recipes; the search index covers professions, recipes and worn items");

assert.equal((await jaina.json("/api/admin/officer-role", { roleId: "502" })).status, 403);
assert.ok((await jaina.json("/api/roster")).body.players.every((p) => p.officer === false));
const officers = await mark.json("/api/admin/officer-role", { roleId: "502" });
assert.equal(officers.body.ok, true, JSON.stringify(officers.body));
diff = await nextDiff();
assert.ok(Object.values(diff.players).length > 0 && Object.values(diff.players).every((p) => p.officer === true && Object.keys(p).length === 1));
const officerIds = Object.keys(diff.players);
assert.equal((await mark.json(`/api/players/${officerIds[0]}`)).body.officer, true);
assert.equal((await mark.json("/api/admin/officer-role", { roleId: null })).body.ok, true);
diff = await nextDiff();
assert.deepEqual(Object.keys(diff.players), officerIds);
await mark.json("/api/admin/officer-role", { roleId: "502" });
await nextDiff();
step(`the officer role marks ${officerIds.length} players (${officers.body.message})`);

// Losing the role ends access.
await fetch(`${MOCK}/_role/6/off`, { method: "POST" });
const kicked = new Promise((r) => {
  const v = new WebSocket("ws://localhost:8787/api/ws", { headers: { cookie: `nw_session=${valeera.cookies.get("nw_session")}` } });
  v.on("close", (code) => r(code));
  v.on("open", () => mark.json("/api/admin/sync", {}));
});
assert.equal(await kicked, 4403);
assert.equal((await valeera.json("/api/roster")).status, 401);
assert.equal((await valeera.login("6")).status, 403);
diff = await nextDiff();
assert.equal(diff.players["6"], null);
step("removing the Discord role closes the websocket, ends the session and blocks sign-in");

ws.close();
console.log("\nAll end-to-end checks passed.");
