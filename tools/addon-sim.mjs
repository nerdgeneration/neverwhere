// Runs the real addon Lua against a mocked WoW client and prints the
// SavedVariables file the game would write. Used to test the upload path.
//   node tools/addon-sim.mjs [scenario] > NeverwhereRoster.lua
import { newClient } from "./sim-lib.mjs";

const scenario = process.argv[2] ?? "thrall";

const DRIVE = `
LoadAddon()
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
if NAME == "thrall" then
  -- Valeera's addon announces her professions, recipes, gear and that
  -- Rexxar is on her account (the new card format, see Sync.lua).
  local C, g = ADDON_NS.SyncCodec, select(2, next(NeverwhereRosterDB.guilds))
  local function id(name) local key = name .. "-Stormrage"; return ADDON_NS.MemberId(key, g.members[key]) end
  local function say(card, data)
    Fire("CHAT_MSG_ADDON", "NWRoster", "D" .. card .. C.Enc(GetServerTime(), 6) .. C.Enc(1, 1) .. C.Enc(1, 1) .. "1" .. data, "GUILD", "Valeera-Stormrage")
  end
  say(id("Valeera") .. "P", "Leatherworking:250:300:p:" .. C.Pack({ 3818, 10487 }) .. ";Skinning:300:300:p:")
  say(id("Valeera") .. "G", "Subtlety^Human^3^16.2092.1.2")
  say("zzzzzA", id("Valeera") .. "^" .. id("Rexxar"))
  RunTimers(60)
end
if SCENARIO.recipes then
  Fire("TRADE_SKILL_SHOW")
  RunTimers(2)
end
RunTimers(200)
assert(SCENARIO.sent, "nothing was said on the guild channel")
-- /nwlogs: the window builds, and shows what went by before it was opened.
SlashCmdList.NEVERWHERELOG("")
do
  local shown
  for _, f in ipairs(LogFrames()) do if #f.added > 0 then shown = f.added end end
  assert(shown, "the log window is empty")
  local text = table.concat(shown, " / ")
  assert(text:find("-> guild", 1, true), "no outgoing message in the log")
  if SCENARIO.units.target then assert(text:find("<- ", 1, true), "no incoming message in the log") end
  if NAME == "thrall" then assert(text:find("professions card", 1, true) and text:find("addon before 1.2", 1, true), text) end
  SlashCmdList.NEVERWHERELOG("clear")
  SlashCmdList.NEVERWHERELOG("")
end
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


process.stdout.write(newClient(scenario).run(DRIVE));
