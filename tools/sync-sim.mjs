// Several mocked WoW clients on one guild channel, each running the real
// addon. Checks that what only a character's own player knows reaches
// someone who was never online with them, and that nobody talks too much.
//
//   node tools/sync-sim.mjs            # prints the uploader's SavedVariables
//   node tools/sync-sim.mjs --verbose  # also lists every message
import assert from "node:assert/strict";
import { newClient } from "./sim-lib.mjs";

const verbose = process.argv.includes("--verbose");
const note = (s) => process.stderr.write(s + "\n");

let clock = 0; // seconds since the simulation started
const online = new Map(); // character name -> client
const log = []; // { t, from, text }

/** Log a character in, optionally with the account's saved file. */
function login(scenario, saved = "") {
  const c = newClient(`sync-${scenario}`);
  c.run(`RunTimers(${clock}); math.randomseed(${1000 + log.length + clock})`);
  if (saved) c.run(saved, "saved");
  c.name = c.run(`
    LoadAddon()
    Fire("ADDON_LOADED", "NeverwhereRoster")
    Fire("PLAYER_LOGIN")
    Fire("PLAYER_ENTERING_WORLD")
    return SCENARIO.me.name`);
  c.sent = 0;
  online.set(c.name, c);
  whoIsOnline();
  return c;
}

/** The guild roster shows everyone who is logged in, as the game's does. */
function whoIsOnline() {
  const names = [...online.keys()].map((n) => `[${JSON.stringify(n)}] = true`).join(", ");
  for (const c of online.values()) c.run(`SCENARIO.online = { ${names} }; Fire("GUILD_ROSTER_UPDATE")`);
}

function logout(c) {
  online.delete(c.name);
  whoIsOnline();
  return c.run(`SCENARIO.leaving = true; Fire("PLAYER_LOGOUT"); return Serialize("NeverwhereRosterDB", NeverwhereRosterDB)`);
}

/** Let `seconds` pass for everyone, delivering guild messages as they go. */
function run(seconds) {
  for (let i = 0; i < seconds; i++) {
    clock++;
    const said = [];
    for (const c of online.values()) {
      c.run(`RunTimers(1)`);
      if (clock === c.rosterAt) c.run(`Fire("GUILD_ROSTER_UPDATE")`);
      const out = c.run(`return TakeOutbox()`);
      const texts = out === "" ? [] : out.split("\n");
      assert.ok(texts.length <= 1, `${c.name} sent ${texts.length} messages within one second`);
      for (const text of texts) said.push({ from: c, text });
    }
    for (const { from, text } of said) {
      from.sent++;
      log.push({ t: clock, from: from.name, text });
      if (verbose) note(`${String(clock).padStart(5)}  ${from.name.padEnd(16)} ${text.slice(0, 100)}`);
      // The game spells a WoW: Forever sender "First-Last"; the sender hears itself too.
      const sender = from.name.replace(" ", "-");
      for (const c of online.values()) {
        c.run(`Fire("CHAT_MSG_ADDON", "NWRoster", ${JSON.stringify(text)}, "GUILD", ${JSON.stringify(sender)})`);
      }
    }
  }
}

const settle = (c) => (c.rosterAt = clock + 7);
const lua = (c, code) => c.run(code);
/** The card ids a client holds, as "id:version:own" lines. */
const cards = (c) =>
  lua(c, `local out = {} for _, g in pairs(NeverwhereRosterDB.guilds) do for id, card in pairs(g.cards or {}) do out[#out + 1] = id .. ":" .. card.v .. ":" .. tostring(card.own or false) end end table.sort(out) return table.concat(out, "\\n")`)
    .split("\n")
    .filter(Boolean);
const idOf = (c, name) => lua(c, `for key, m in pairs(select(2, next(NeverwhereRosterDB.guilds)).members) do if m.name == ${JSON.stringify(name)} or key == ${JSON.stringify(name + "-")} then return ADDON_NS.MemberId(key, m) end end`);
const kinds = (from) => {
  const out = {};
  for (const m of log.slice(from)) out[m.text[0]] = (out[m.text[0]] ?? 0) + 1;
  return out;
};

// ---- 1. Withered's account: a bank alt first, then the blacksmith.
let c = login("banky");
settle(c);
run(40);
const witheredSaved = logout(c);
assert.ok(log.every((m) => m.text[0] === "D"), "a first login only announces its own new cards");

const withered = login("withered", witheredSaved);
const elomie = login("elomie");
settle(withered);
settle(elomie);
run(30);
lua(withered, `Fire("TRADE_SKILL_SHOW")`);
run(500);

const wId = idOf(elomie, "Withered Bald");
const bId = idOf(elomie, "Banky Bald");
assert.equal(wId.length, 5);
const has = (client, id) => cards(client).some((line) => line.startsWith(id + ":"));
assert.ok(has(elomie, wId + "P"), "Elômië holds Withered's professions");
assert.ok(has(elomie, wId + "G"), "Elômië holds Withered's gear");
assert.ok(has(elomie, bId + "G"), "Elômië holds the bank alt's gear, served by Withered");
const accountCard = lua(elomie, `for id, card in pairs(select(2, next(NeverwhereRosterDB.guilds)).cards) do if id:sub(6) == "A" and card.by then return card.d end end`);
assert.deepEqual(accountCard.split("^").sort(), [wId, bId].sort(), "Withered's account lists both of its characters");
assert.ok(has(withered, idOf(withered, "Elômië Nelore") + "P"), "and Withered holds Elômië's professions");
note(`✓ two addons online together exchange professions, gear and alts (${log.length} messages in ${clock}s)`);

// ---- 2. The crafter leaves. The uploader logs in later and gets it all from Elômië.
const witheredLater = logout(withered);
run(120);
let mark = log.length;
const morden = login("morden");
settle(morden);
run(30);
lua(morden, `Fire("TRADE_SKILL_SHOW")`);
run(600);

assert.ok(has(morden, wId + "P") && has(morden, wId + "G") && has(morden, bId + "G"), "Morden holds Withered's cards without ever meeting Withered");
const relayed = lua(morden, `local card = select(2, next(NeverwhereRosterDB.guilds)).cards["${wId}P"] return tostring(card.by) .. "|" .. tostring(card.own) .. "|" .. card.d`);
assert.match(relayed, /^Elômië Nelore-\|nil\|Blacksmithing:120:150:p:.+;Mining:150:150:p:$/, "relayed by Elômië, not claimed as her own");
assert.equal(lua(morden, `return NeverwhereRosterDB.names.s[1257429]`), "Black Slippers", "recipe ids are given names for the upload");
assert.equal(lua(morden, `return NeverwhereRosterDB.names.s[${2600 + 37}]`), "Smithed Thing 1");
assert.equal(lua(morden, `return NeverwhereRosterDB.names.i[2092]`), "Worn Dagger", "item ids too");
assert.ok(has(elomie, idOf(elomie, "Morden Gryphus") + "P"), "Elômië holds Morden's professions in return");
note(`✓ a third addon that logs in later receives them through the relay (${log.length - mark} messages: ${JSON.stringify(kinds(mark))})`);

// ---- 3. Nothing changed: a login costs one checksum each and nothing else.
const mordenSaved = logout(morden);
run(60);
mark = log.length;
const again = login("morden", mordenSaved);
settle(again);
run(400);
// (Elômië's half-hourly checksum may fall in this window as well.)
assert.deepEqual(Object.keys(kinds(mark)), ["H"], "an in-sync login only exchanges checksums");
assert.equal(log.slice(mark).filter((m) => m.from === "Morden Gryphus").length, 1, "one message from the client that logged in");
note(`✓ logging in with nothing new costs one message`);

// ---- 4. Morden's alt on the same account: its cards and the account list follow.
const altSaved = logout(again);
mark = log.length;
const bank = login("mordbank", altSaved);
settle(bank);
run(500);
const mId = idOf(elomie, "Morden Gryphus");
const mbId = idOf(elomie, "Mordbank Gryphus");
const mordenAccount = lua(elomie, `for id, card in pairs(select(2, next(NeverwhereRosterDB.guilds)).cards) do if id:sub(6) == "A" and card.d:find("${mbId}", 1, true) then return card.d end end`);
assert.deepEqual(mordenAccount.split("^").sort(), [mId, mbId].sort(), "the account card now names the alt as well");
note(`✓ an alt logging in tells the guild it shares an account (${log.length - mark} messages)`);

// ---- 5. Combat and throttling hold the queue back without losing anything.
mark = log.length;
lua(bank, `SCENARIO.combat = true; ADDON_NS.SyncHello()`);
run(60);
const quiet = () => log.slice(mark).filter((m) => m.from === "Mordbank Gryphus").length;
assert.equal(quiet(), 0, "silent in combat");
lua(bank, `SCENARIO.combat = false; SCENARIO.throttled = true`);
run(60);
assert.equal(quiet(), 0, "silent while the game refuses messages");
lua(bank, `SCENARIO.throttled = false`);
run(120);
assert.equal(log.slice(mark).filter((m) => m.from === "Mordbank Gryphus" && m.text[0] === "H").length, 1, "the held message goes out afterwards");
note(`✓ combat and throttling delay messages instead of dropping them`);

// ---- 6. Three addons hold the same cards; a newcomer asks. Each card is sent once.
const bankSaved = logout(bank);
const w2 = login("withered", witheredLater);
const m2 = login("morden", bankSaved);
settle(w2);
settle(m2);
run(400);
mark = log.length;
const uther = login("uther");
settle(uther);
run(600);
assert.equal(cards(uther).length, cards(elomie).length, "the newcomer ends up with everything");
assert.deepEqual(cards(uther).map((l) => l.split(":").slice(0, 2).join(":")), cards(elomie).map((l) => l.split(":").slice(0, 2).join(":")));
const firstChunks = log.slice(mark).filter((m) => m.text[0] === "D" && m.text[13] === "1").map((m) => m.text.slice(1, 13));
assert.ok(firstChunks.length - new Set(firstChunks).size <= 1, "cards are not sent over and over");
note(`✓ with three holders online, a newcomer gets each card once (${log.length - mark} messages: ${JSON.stringify(kinds(mark))})`);
logout(w2);
logout(uther);

const final = logout(m2);
const perClient = {};
for (const m of log) perClient[m.from] = (perClient[m.from] ?? 0) + 1;
note(`  ${log.length} messages over ${clock}s of play: ${JSON.stringify(perClient)}`);
process.stdout.write(final);
