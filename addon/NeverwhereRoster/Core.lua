-- Neverwhere Roster: shared state, helpers and event plumbing.
-- Everything the addon learns is written to NeverwhereRosterDB (SavedVariables).
-- The Neverwhere Uploader app sends that file to the guild website when WoW exits.

local ADDON, NS = ...

NS.VERSION = "1.2.2"
NS.SCHEMA = 1

-- ---------------------------------------------------------------- helpers

-- Midnight-era clients can hand addons "secret" values that error when
-- compared or stored. Anything secret is treated as missing.
local issecret = _G.issecretvalue
function NS.Safe(v)
  if issecret and issecret(v) then return nil end
  return v
end
local Safe = NS.Safe

-- Call a possibly-missing, possibly-protected API and drop secret results.
function NS.Call(fn, ...)
  if type(fn) ~= "function" then return nil end
  local ok, a, b, c, d, e, f, g, h = pcall(fn, ...)
  if not ok then return nil end
  return Safe(a), Safe(b), Safe(c), Safe(d), Safe(e), Safe(f), Safe(g), Safe(h)
end
local Call = NS.Call

function NS.Now()
  return (GetServerTime and GetServerTime()) or time()
end

function NS.Realm()
  local realm = Call(GetNormalizedRealmName)
  if not realm or realm == "" then
    realm = (Call(GetRealmName) or ""):gsub("[%s%-]", "")
  end
  return realm
end

-- "Name" or "Name-Realm" -> "Name-Realm", name, realm
function NS.FullName(name, realm)
  if not name or name == "" then return nil end
  local n, r = strsplit("-", name, 2)
  r = (r and r ~= "" and r) or (realm and realm ~= "" and realm) or NS.Realm()
  return n .. "-" .. r, n, r
end

function NS.PlayerKey()
  local name, realm = Call(UnitFullName, "player")
  if not name then name = Call(UnitName, "player") end
  return NS.FullName(name, realm)
end

function NS.GuildKey()
  if not (IsInGuild and IsInGuild()) then return nil end
  local name, _, _, realm = Call(GetGuildInfo, "player")
  if not name or name == "" then return nil end
  realm = (realm and realm ~= "" and realm) or NS.Realm()
  return name .. "-" .. realm, name, realm
end

function NS.Print(msg)
  print("|cffffd100Neverwhere Roster:|r " .. tostring(msg))
end

-- Run fn once, `delay` seconds after the last call with the same key.
local pendingTimers = {}
function NS.Debounce(key, delay, fn)
  pendingTimers[key] = (pendingTimers[key] or 0) + 1
  local id = pendingTimers[key]
  C_Timer.After(delay, function()
    if pendingTimers[key] == id then fn() end
  end)
end

-- ---------------------------------------------------------------- database

function NS.InitDB()
  local db = NeverwhereRosterDB
  if type(db) ~= "table" or db.schema ~= NS.SCHEMA then
    db = { schema = NS.SCHEMA }
  end
  db.guilds = db.guilds or {}
  db.account = db.account or {}
  db.account.characters = db.account.characters or {}
  db.addonVersion = NS.VERSION
  NeverwhereRosterDB = db
  NS.db = db
end

function NS.Touch()
  NS.db.updated = NS.Now()
end

-- The saved table for the player's current guild (created on demand).
function NS.Guild()
  local key, name, realm = NS.GuildKey()
  if not key then return nil end
  local g = NS.db.guilds[key]
  if not g then
    g = { name = name, realm = realm, members = {} }
    NS.db.guilds[key] = g
  end
  g.members = g.members or {}
  return g, key
end

-- The saved roster entry for a guild member, or nil if they are not on the
-- last scanned roster.
function NS.Member(fullName)
  local g = NS.Guild()
  return g and fullName and g.members[fullName] or nil
end

-- The guild roster and the unit functions do not always spell a character
-- the same way: WoW: Forever lists members as "First Last" with no realm,
-- but describes the same character as name "First", realm "Last". The GUID
-- is the same in both places, so that is what ties them together.
local guidIndex, guidIndexGuild
function NS.ForgetMemberIndex() guidIndex = nil end

local function MemberKeyByGUID(g, guildKey, guid)
  if not guidIndex or guidIndexGuild ~= guildKey then
    guidIndex, guidIndexGuild = {}, guildKey
    for key, m in pairs(g.members) do
      if m.guid then guidIndex[m.guid] = key end
    end
  end
  local key = guidIndex[guid]
  return key and g.members[key] and key or nil
end

-- The roster key for a character we know by unit name and/or GUID. Falls
-- back to the key it was given when the character is not on the roster.
function NS.ResolveKey(key, guid)
  local g, guildKey = NS.Guild()
  if not g then return key end
  if guid then
    local found = MemberKeyByGUID(g, guildKey, guid)
    if found then return found end
  end
  if not key or g.members[key] then return key end
  local n, r = strsplit("-", key, 2)
  if r and r ~= "" then
    local spaced = NS.FullName(n .. " " .. r)
    if spaced and g.members[spaced] then return spaced end
  end
  return key
end

-- ---------------------------------------------------------------- events

local frame = CreateFrame("Frame")
local handlers = {}

-- Events differ between client flavours; registering an unknown one errors.
function NS.On(event, fn)
  if not handlers[event] then
    handlers[event] = {}
    if not pcall(frame.RegisterEvent, frame, event) then
      handlers[event] = nil
      return false
    end
  end
  table.insert(handlers[event], fn)
  return true
end

frame:SetScript("OnEvent", function(_, event, ...)
  local list = handlers[event]
  if not list then return end
  for i = 1, #list do
    local ok, err = pcall(list[i], ...)
    if not ok and NS.debug then NS.Print(event .. ": " .. tostring(err)) end
  end
end)

NS.On("ADDON_LOADED", function(name)
  if name ~= ADDON then return end
  NS.InitDB()
end)

-- ---------------------------------------------------------------- slash

SLASH_NEVERWHEREROSTER1 = "/nwr"
SLASH_NEVERWHEREROSTER2 = "/neverwhere"
SlashCmdList.NEVERWHEREROSTER = function(msg)
  msg = (msg or ""):lower():match("^%s*(.-)%s*$")
  if msg == "scan" then
    NS.RequestRoster(true)
    NS.Print("Roster scan requested.")
  elseif msg == "debug" then
    NS.debug = not NS.debug
    NS.Print("Debug " .. (NS.debug and "on" or "off") .. ".")
  else
    local g = NS.Guild()
    local members, detailed = 0, 0
    if g then
      for _, m in pairs(g.members) do
        members = members + 1
        if m.detail and m.detail.gear then detailed = detailed + 1 end
      end
    end
    local cards = 0
    for _ in pairs(g and g.cards or {}) do cards = cards + 1 end
    NS.Print(("v%s - %d guild members recorded, %d with gear, %d shared cards."):format(NS.VERSION, members, detailed, cards))
    NS.Print("Data is saved when you log out or /reload. Commands: /nwr scan, /nwr debug, /nwlogs")
  end
end
