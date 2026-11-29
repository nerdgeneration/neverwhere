// Runs the real addon Lua against a mocked WoW client and prints the
// SavedVariables file the game would write. Used to test the upload path.
//   node tools/addon-sim.mjs [scenario] > NeverwhereRoster.lua
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(join(dirname(fileURLToPath(import.meta.url)), "../worker/package.json"));
const { lua, lauxlib, lualib, to_luastring, to_jsstring } = require("fengari");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const scenario = process.argv[2] ?? "thrall";

const SCENARIOS = `
local roster = {
  -- name, level, class, rank, rankIndex, note, zone, officerNote, online
  { "Thrall", 60, "SHAMAN", "Guild Master", 0, "Main", "Orgrimmar", "Founder", true },
  { "Gazlowe", 42, "ROGUE", "Alt", 4, "Alt of Thrall", "Ratchet" },
  { "Bankofthrall", 5, "WARRIOR", "Alt", 4, "thrall bank alt" },
  { "Jaina", 60, "MAGE", "Officer", 1, "Raid leader", "Dalaran", "Reliable", true },
  { "Kalecgos", 37, "MAGE", "Alt", 4, "Jaina alt" },
  { "Uther", 60, "PALADIN", "Officer", 1, "Holy / tank OS", "Stormwind City", nil, true },
  { "Sylvanas", 58, "HUNTER", "Raider", 2, "", "Undercity" },
  { "Nathanos", 31, "HUNTER", "Alt", 4, "Sylvanas" },
  { "Anduin", 60, "PRIEST", "Raider", 2, "Main - healer" },
  { "Valeera", 54, "ROGUE", "Member", 3, "" },
  { "Malfurion", 60, "DRUID", "Raider", 2, "Resto", "Moonglade" },
  { "Guldan", 49, "WARLOCK", "Member", 3, "Summons for gold" },
  { "Rexxar", 23, "HUNTER", "Initiate", 5, "Friend of Thrall, trial" },
  { "Mysteryman", 12, "WARRIOR", "Initiate", 5, "" },
}
local gearA = {
  [1] = { 16963, "Helm of Wrath", nil, "a335ee" }, [2] = { 18814, "Choker of the Fire Lord", nil, "a335ee" },
  [3] = { 16961, "Pauldrons of Wrath" }, [5] = { 16966, "Breastplate of Wrath" }, [7] = { 16962, "Legplates of Wrath" },
  [8] = { 16965, "Sabatons of Wrath" }, [10] = { 16964, "Gauntlets of Wrath" }, [11] = { 17063, "Band of Accuria" },
  [13] = { 11815, "Hand of Justice" }, [15] = { 17107, "Dragon's Blood Cape" }, [16] = { 17182, "Sulfuras, Hand of Ragnaros" },
  [18] = { 17069, "Striker's Mark" }, [19] = { 5976, "Guild Tabard" },
}
local quality = {
  ["Helm of Wrath"] = { 4, 76 }, ["Choker of the Fire Lord"] = { 4, 78 }, ["Pauldrons of Wrath"] = { 4, 76 },
  ["Breastplate of Wrath"] = { 4, 76 }, ["Legplates of Wrath"] = { 4, 76 }, ["Sabatons of Wrath"] = { 4, 76 },
  ["Gauntlets of Wrath"] = { 4, 76 }, ["Band of Accuria"] = { 4, 78 }, ["Hand of Justice"] = { 3, 58 },
  ["Dragon's Blood Cape"] = { 4, 71 }, ["Sulfuras, Hand of Ragnaros"] = { 5, 80 }, ["Striker's Mark"] = { 4, 69 },
  ["Guild Tabard"] = { 1, 1 },
}
local all = { realm = "Stormrage", guild = "Neverwhere", roster = roster, quality = quality }
if NAME == "forever" then
  -- WoW: Forever: no realms, two-word names on the roster.
  all.realm = ""
  all.roster = {
    { "Morden Gryphus", 44, "WARLOCK", "Guild Master", 0, "Main", "Ironforge", nil, true },
    { "Uther Light", 60, "PALADIN", "Officer", 1, "tank", "Stormwind City", nil, true },
    { "Withered Bald", 19, "WARRIOR", "Pathfinder", 3, "meteor <3 bs/mining", "Loch Modan" },
  }
  all.me = { name = "Morden Gryphus", level = 44, class = "WARLOCK", race = "Gnome", spec = "Affliction", gear = gearA }
  all.professions = { { "Tailoring", 145, 225 }, { "Enchanting", 112, 150 }, { "Cooking", 150, 150 } }
  all.units = { player = all.me, target = { name = "Uther Light", level = 60, class = "PALADIN", race = "Human", gear = gearA } }
  all.recipes = { profession = "Tailoring", rank = 145, list = {
    { 3840, "Heavy Woolen Gloves", true, 4310 }, { 3813, "Small Silk Pack", true, 4245 },
    { 2397, "Reinforced Linen Cape", true, 2580 }, { 18401, "Bolt of Runecloth", false, 14048 },
  } }
elseif NAME == "thrall" then
  all.me = { name = "Thrall", level = 60, class = "SHAMAN", race = "Orc", spec = "Enhancement", gear = gearA }
  all.officer = true
  all.professions = { { "Blacksmithing", 300, 300 }, { "Mining", 287, 300 }, { "Cooking", 150, 225 }, { "Fishing", 75, 150 } }
  all.units = { player = all.me, target = { name = "Uther", level = 60, class = "PALADIN", race = "Human", gear = gearA } }
  all.recipes = { profession = "Blacksmithing", rank = 300, list = {
    { 16994, "Arcanite Reaper", true, 12784 }, { 16729, "Lionheart Helm", true, 12640 }, { 9999, "Unlearned Thing", false, 1 },
  } }
else -- "jaina": a later session by another player; Gazlowe levelled, Mysteryman left
  roster[2][2] = 43
  roster[9][6] = "Main - healer, on holiday"
  table.remove(roster, 14)
  all.me = { name = "Jaina", level = 60, class = "MAGE", race = "Human", spec = "Frost", gear = { [16] = { 22589, "Atiesh, Greatstaff of the Guardian" } } }
  all.quality["Atiesh, Greatstaff of the Guardian"] = { 5, 90 }
  all.professions = { { "Tailoring", 300, 300 }, { "Enchanting", 300, 300 }, { "Cooking", 225, 300 } }
  all.units = { player = all.me }
  all.later = 7200
end
SCENARIO = all
`;

const DRIVE = `
local NS = {}
for _, f in ipairs(FILES) do
  local chunk, err = load(f.src, "@" .. f.name)
  if not chunk then error(err) end
  chunk("NeverwhereRoster", NS)
end
if SCENARIO.later then RunTimers(SCENARIO.later) end
Fire("ADDON_LOADED", "NeverwhereRoster")
Fire("PLAYER_LOGIN")
Fire("PLAYER_ENTERING_WORLD")
RunTimers(6)
Fire("GUILD_ROSTER_UPDATE")
RunTimers(30)
if SCENARIO.units.target then
  Fire("PLAYER_TARGET_CHANGED")
  assert(SCENARIO.inspecting == "target", "inspect was not requested")
  Fire("INSPECT_READY", UnitGUID("target"))
  RunTimers(3)
  -- Another guild mate's addon announces their professions.
  Fire("CHAT_MSG_ADDON", "NWRoster", "1~Holy~63.5~Human~3~Alchemy:300:300:p;Herbalism:300:300:p;First Aid:300:300:", "GUILD", SCENARIO.realm == "" and "Withered-Bald" or "Anduin-Stormrage")
end
if SCENARIO.recipes then
  Fire("TRADE_SKILL_SHOW")
  RunTimers(2)
end
assert(SCENARIO.sent, "nothing was broadcast to the guild")
SCENARIO.leaving = true
Fire("PLAYER_LOGOUT")
RunTimers(5)
do
  local own
  for _, c in pairs(NeverwhereRosterDB.account.characters) do own = c end
  assert(next(own.detail.gear), "logging out wiped the gear")
  assert(#own.detail.professions > 0, "logging out wiped the professions")
  assert(own.detail.stats.armor > 0, "logging out wiped the stats")
end
return Serialize("NeverwhereRosterDB", NeverwhereRosterDB)
`;

const L = lauxlib.luaL_newstate();
lualib.luaL_openlibs(L);
const run = (code, name) => {
  if (lauxlib.luaL_loadbuffer(L, to_luastring(code), null, to_luastring(name)) || lua.lua_pcall(L, 0, 1, 0)) {
    throw new Error(to_jsstring(lua.lua_tostring(L, -1)));
  }
};

lua.lua_pushstring(L, to_luastring(scenario));
lua.lua_setglobal(L, to_luastring("NAME"));
run(SCENARIOS, "scenarios");
run(readFileSync(join(root, "tools/wow-mock.lua"), "utf8"), "wow-mock");

const toc = readFileSync(join(root, "addon/NeverwhereRoster/NeverwhereRoster.toc"), "utf8");
const files = toc.split(/\r?\n/).filter((l) => l.endsWith(".lua"));
lua.lua_newtable(L);
files.forEach((name, i) => {
  lua.lua_newtable(L);
  lua.lua_pushstring(L, to_luastring(name));
  lua.lua_setfield(L, -2, to_luastring("name"));
  lua.lua_pushstring(L, to_luastring(readFileSync(join(root, "addon/NeverwhereRoster", name), "utf8")));
  lua.lua_setfield(L, -2, to_luastring("src"));
  lua.lua_rawseti(L, -2, i + 1);
});
lua.lua_setglobal(L, to_luastring("FILES"));

run(DRIVE, "drive");
process.stdout.write(to_jsstring(lua.lua_tostring(L, -1)));
