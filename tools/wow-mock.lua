-- A tiny stand-in for the WoW client API, enough to run the addon outside
-- the game. SCENARIO (set by the caller) picks who is logged in.
local S = SCENARIO
math.randomseed(20261209)
local clock, timers, frames = 1795000000, {}, {}

function GetServerTime() return clock end
time = GetServerTime
function GetTime() return clock - 1794990000 end
function strsplit(sep, s, n)
  local out, pos = {}, 1
  while true do
    local a, b = s:find(sep, pos, true)
    if not a or (n and #out == n - 1) then out[#out + 1] = s:sub(pos); break end
    out[#out + 1] = s:sub(pos, a - 1); pos = b + 1
  end
  return table.unpack(out)
end
C_Timer = {
  After = function(d, fn) timers[#timers + 1] = { at = clock + d, fn = fn } end,
  NewTicker = function() end,
}
function RunTimers(seconds)
  local stop = clock + seconds
  while true do
    table.sort(timers, function(a, b) return a.at < b.at end)
    local t = timers[1]
    if not t or t.at > stop then break end
    table.remove(timers, 1); clock = math.max(clock, t.at); t.fn()
  end
  clock = stop
end
-- Any widget method the mock does not know is accepted and returns another
-- such widget, which is enough to run window-building code for errors.
local widget = {}
widget.__index = function() return function() return setmetatable({}, widget) end end
UIParent, UISpecialFrames = setmetatable({}, widget), {}
function date() return "12:00:00" end
function CreateFrame()
  local f = setmetatable({ events = {}, added = {} }, widget)
  function f:AddMessage(line) self.added[#self.added + 1] = line end
  function f:Clear() self.added = {} end
  function f:IsShown() return self.shown or false end
  function f:Show() self.shown = true end
  function f:Hide() self.shown = false end
  function f:RegisterEvent(e) if e == "NOT_A_REAL_EVENT" then error("unknown event") end self.events[e] = true end
  function f:SetScript(_, fn) self.handler = fn end
  frames[#frames + 1] = f
  return f
end
function LogFrames() return frames end
function Fire(event, ...)
  for _, f in ipairs(frames) do if f.events[event] and f.handler then f.handler(f, event, ...) end end
end
SlashCmdList = {}
function issecretvalue() return false end

local me = S.me
function UnitFullName(u)
  local p = S.units[u]
  if not p then return end
  -- WoW: Forever style: "First Last" on the roster, ("First", "Last") from units.
  local first, last = p.name:match("^(%S+) (.+)$")
  if first then return first, last end
  return p.name, nil
end
UnitName = UnitFullName
function GetNormalizedRealmName() return S.realm end
function GetRealmName() return S.realm end
function IsInGuild() return true end
function GetGuildInfo() return S.guild, "Member", 3, nil end
function UnitFactionGroup() return "Alliance" end
function GetGuildRosterMOTD() return "Raid Thursday" end
function GetNumGuildMembers() return #S.roster end
function GetGuildRosterInfo(i)
  local m = S.roster[i]
  local online = m[9] or false
  if S.online then online = S.online[m[1]] or false end -- set by the multi-client simulator
  return m[1] .. "-" .. S.realm, m[4], m[5], m[2], m[3], m[7] or "Stormwind City", m[6] or "", m[8] or "", online, 0, m[3], 0, 0, false, false, 4, "Player-1-" .. i
end
function GetGuildRosterLastOnline(i) if S.roster[i][9] then return nil end return 0, 0, i % 5, i end
C_GuildInfo = { GuildRoster = function() end, CanViewOfficerNote = function() return S.officer end }
function UnitLevel(u) return S.units[u] and S.units[u].level end
function UnitClass(u) local p = S.units[u]; return p and p.class, p and p.class end
function UnitRace(u) local p = S.units[u]; return p and p.race, p and p.race end
function UnitSex() return 2 end
function UnitExists(u) return S.units[u] ~= nil end
function UnitIsPlayer(u) return S.units[u] ~= nil end
function UnitIsUnit(a, b) return a == b end
function UnitIsInMyGuild(u) return S.units[u] ~= nil end
function UnitGUID(u)
  local p = S.units[u]
  if not p then return nil end
  if S.realm == "" then -- same GUID as the roster reports, as in the real game
    for i, m in ipairs(S.roster) do if m[1] == p.name then return "Player-1-" .. i end end
  end
  return "guid-" .. p.name
end
function CanInspect() return true end
function CheckInteractDistance() return true end
function InCombatLockdown() return false end
function NotifyInspect(u) S.inspecting = u end
function ClearInspectPlayer() end
function IsInRaid() return false end
-- S.leaving: the game has let go of the character while logging out.
function GetInventoryItemLink(u, slot)
  if S.leaving then return nil end
  local it = S.units[u] and S.units[u].gear and S.units[u].gear[slot]
  if it then return ("|cff%s|Hitem:%d::::::::60:::::|h[%s]|h|r"):format(it[4] or "ffffff", it[1], it[2]) end
end
function GetInventoryItemID(u, slot) if S.leaving then return nil end; local it = S.units[u] and S.units[u].gear and S.units[u].gear[slot]; return it and it[1] end
C_Item = {
  GetItemInfo = function(link) local q = S.quality[link:match("%[(.-)%]")] or { 1, 10 }; return link:match("%[(.-)%]"), link, q[1], q[2] end,
  GetDetailedItemLevelInfo = function(link) return (S.quality[link:match("%[(.-)%]")] or { 1, 10 })[2] end,
}
function GetAverageItemLevel() return 61.37, 61.37 end
function GetProfessions() if S.leaving then return nil end; return 1, 2, nil, 4, 3 end
function GetProfessionInfo(i) local p = S.professions[i]; if p then return p[1], 0, p[2], p[3], 0, 0, 100 + i end end
C_SpecializationInfo = { GetSpecialization = function() return 1 end, GetSpecializationInfo = function() return 65, me.spec end }
function GetInspectSpecialization() return 70 end
function GetSpecializationInfoByID() return 70, "Retribution" end
C_PaperDollInfo = { GetInspectItemLevel = function() return 58.2 end }
function UnitStat(_, i) return 100 + i, 110 + i * 7 end
function UnitArmor() if S.leaving then return 0, 0 end; return 3000, 4321 end
function UnitHealthMax() return 5230 end
-- Everything said on the guild addon channel lands in S.outbox; the
-- simulator hands it to the other clients. S.throttled makes sends fail.
S.outbox = {}
C_ChatInfo = {
  RegisterAddonMessagePrefix = function() end,
  SendAddonMessage = function(prefix, payload, channel)
    assert(#payload <= 255, "addon message longer than 255 bytes")
    assert(not payload:find("[%z|]"), "addon message with a character the game rejects")
    if S.throttled then return 3 end
    S.sent = payload
    S.outbox[#S.outbox + 1] = payload
    return 0
  end,
}
function TakeOutbox()
  local out = S.outbox
  S.outbox = {}
  return table.concat(out, "\n")
end
function InCombatLockdown() return S.combat or false end
function UnitAffectingCombat() return S.combat or false end
function IsEncounterInProgress() return false end
-- Talents (S.talents = { { node, rank, definition }, ... }), in two trees.
C_ClassTalents = { GetActiveConfigID = function() return S.talents and 77 or nil end }
C_Traits = {
  GenerateImportString = function() return "CIdBa0K/import" end,
  GetConfigInfo = function() return { treeIDs = { 1, 2 } } end,
  GetTreeNodes = function(tree)
    local ids = {}
    for i, t in ipairs(S.talents) do if (i % 2) + 1 == tree then ids[#ids + 1] = t[1] end end
    ids[#ids + 1] = 900000 + tree -- a talent with no points
    return ids
  end,
  GetNodeInfo = function(_, node)
    for _, t in ipairs(S.talents) do if t[1] == node then return { activeRank = t[2], entryIDs = { node + 5 } } end end
    return { activeRank = 0, entryIDs = {} }
  end,
  GetEntryInfo = function(_, entry)
    for _, t in ipairs(S.talents) do if t[1] + 5 == entry then return { definitionID = t[3] } end end
  end,
}
C_Spell = { GetSpellName = function(id) return S.spells and S.spells[id] end }
C_Item.GetItemNameByID = function(id) return S.items and S.items[id] end

-- Load the addon files, as the game does at login.
function LoadAddon()
  local NS = {}
  for _, f in ipairs(FILES) do
    local chunk, err = load(f.src, "@" .. f.name)
    if not chunk then error(err) end
    chunk("NeverwhereRoster", NS)
  end
  ADDON_NS = NS
end

-- WoW's SavedVariables writer.
local function ser(v, indent, out)
  if type(v) == "table" then
    out[#out + 1] = "{\n"
    local n = #v
    for i = 1, n do ser(v[i], indent, out); out[#out + 1] = ", -- [" .. i .. "]\n" end
    local keys = {}
    for k in pairs(v) do if not (type(k) == "number" and k >= 1 and k <= n and math.floor(k) == k) then keys[#keys + 1] = k end end
    table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
    for _, k in ipairs(keys) do
      out[#out + 1] = type(k) == "number" and ("[" .. k .. "] = ") or ("[" .. ("%q"):format(k) .. "] = ")
      ser(v[k], indent, out); out[#out + 1] = ",\n"
    end
    out[#out + 1] = "}"
  elseif type(v) == "string" then out[#out + 1] = ("%q"):format(v):gsub("\\\n", "\\n")
  elseif math.type(v) == "integer" or type(v) ~= "number" then out[#out + 1] = tostring(v)
  else out[#out + 1] = (v == math.floor(v)) and ("%d"):format(v) or tostring(v) end
end
function Serialize(name, v) local out = { "\n" .. name .. " = " }; ser(v, "", out); out[#out + 1] = "\n"; return table.concat(out) end

-- Profession window (modern API): S.recipes = { profession = "...", rank = n, list = { { id, name, learned, itemID } } }
C_TradeSkillUI = {
  IsTradeSkillLinked = function() return false end,
  IsTradeSkillGuild = function() return false end,
  IsNPCCrafting = function() return false end,
  IsTradeSkillReady = function() return S.recipes ~= nil end,
  GetBaseProfessionInfo = function() return { professionName = S.recipes.profession, skillLevel = S.recipes.rank } end,
  GetAllRecipeIDs = function() local ids = {} for i, r in ipairs(S.recipes.list) do ids[i] = r[1] end return ids end,
  GetRecipeInfo = function(id) for _, r in ipairs(S.recipes.list) do if r[1] == id then return { recipeID = id, name = r[2], learned = r[3] } end end end,
  GetRecipeOutputItemData = function(id) for _, r in ipairs(S.recipes.list) do if r[1] == id then return { itemID = r[4] } end end end,
}
