-- Quietly inspects guild mates who come into range and records their gear,
-- spec and item level. One inspect at a time, never in combat, and never
-- while the player has the inspect window open.

local _, NS = ...
local Call, Safe = NS.Call, NS.Safe

local REINSPECT_AFTER = 3600 -- seconds before the same player is inspected again
local MIN_GAP = 2.5          -- seconds between inspect requests
local TIMEOUT = 6            -- seconds to wait for the server's answer

local pending            -- { guid, unit, key, time }
local lastRequest = 0
local nameplates = {}    -- unit tokens of visible nameplates

local function InspectWindowOpen()
  return InspectFrame and InspectFrame:IsShown()
end

local function UnitKey(unit)
  local name, realm = Call(UnitFullName, unit)
  if not name then name, realm = Call(UnitName, unit) end
  return NS.FullName(name, realm)
end

local function IsGuildMate(unit)
  if not Call(UnitIsPlayer, unit) or Call(UnitIsUnit, unit, "player") then return false end
  local key = NS.ResolveKey(UnitKey(unit), Call(UnitGUID, unit))
  if not key then return false end
  if NS.Member(key) then return true, key end
  if Call(UnitIsInMyGuild, unit) then return true, key end
  return false
end

local function FindUnit(guid, first)
  local function matches(unit)
    return unit and Call(UnitExists, unit) and Call(UnitGUID, unit) == guid
  end
  if matches(first) then return first end
  if matches("target") then return "target" end
  if matches("mouseover") then return "mouseover" end
  if matches("focus") then return "focus" end
  for unit in pairs(nameplates) do
    if matches(unit) then return unit end
  end
  local prefix, n = "party", 4
  if IsInRaid and IsInRaid() then prefix, n = "raid", 40 end
  for i = 1, n do
    if matches(prefix .. i) then return prefix .. i end
  end
  return nil
end

local function Finish()
  pending = nil
  if ClearInspectPlayer and not InspectWindowOpen() then pcall(ClearInspectPlayer) end
end

local function Store(key, unit, gear, count)
  local m = NS.Member(key)
  if not m then return end
  local now = NS.Now()
  local d = m.detail or {}
  if d.source ~= "self" then d.source = "inspect" end
  d.ts = now
  if count > 0 then d.gear, d.gearTs = gear, now end

  local race, raceFile = Call(UnitRace, unit)
  d.race, d.raceFile = race or d.race, raceFile or d.raceFile
  d.sex = Call(UnitSex, unit) or d.sex
  m.level = Call(UnitLevel, unit) or m.level

  local specID = Call(GetInspectSpecialization, unit)
  if specID and specID > 0 then
    local _, specName = Call(GetSpecializationInfoByID, specID)
    d.spec = specName or d.spec
  end
  local ilvl = Call(C_PaperDollInfo and C_PaperDollInfo.GetInspectItemLevel, unit)
  if ilvl and ilvl > 0 then d.ilvl = math.floor(ilvl * 10 + 0.5) / 10 end
  local talents = Call(C_Traits and C_Traits.GenerateInspectImportString, unit)
  if talents and talents ~= "" then d.talents = talents end

  m.detail = d
  NS.Touch()
  if NS.debug then NS.Print(("Inspected %s (%d items)."):format(key, count)) end
end

-- Item links for uncached items arrive a moment after INSPECT_READY, so the
-- gear is read a few times and the fullest result is kept.
local function ReadInspect(guid, key, firstUnit, attempt)
  local unit = FindUnit(guid, firstUnit)
  if not unit then return Finish() end
  local gear, complete, count = NS.ReadGear(unit)
  if complete or attempt >= 3 then
    Store(key, unit, gear, count)
    return Finish()
  end
  C_Timer.After(0.6, function() ReadInspect(guid, key, firstUnit, attempt + 1) end)
end

function NS.TryInspect(unit)
  if not NS.db or pending or not unit then return end
  if InCombatLockdown and InCombatLockdown() then return end
  if InspectWindowOpen() then return end
  local now = GetTime()
  if now - lastRequest < MIN_GAP then return end

  local mate, key = IsGuildMate(unit)
  if not mate then return end
  local m = NS.Member(key)
  local last = m and m.detail and m.detail.gearTs
  if last and NS.Now() - last < REINSPECT_AFTER then return end

  if not Call(CanInspect, unit) then return end
  -- CheckInteractDistance is blocked in some situations; a failed call just
  -- means we let the server decide.
  local ok, near = pcall(CheckInteractDistance, unit, 1)
  if ok and Safe(near) == false then return end

  local guid = Call(UnitGUID, unit)
  if not guid then return end

  pending = { guid = guid, unit = unit, key = key, time = now }
  lastRequest = now
  pcall(NotifyInspect, unit)
  C_Timer.After(TIMEOUT, function()
    if pending and pending.guid == guid and pending.time == now and not pending.reading then Finish() end
  end)
end

NS.On("INSPECT_READY", function(guid)
  guid = Safe(guid)
  if not guid then return end
  if pending and pending.guid == guid then
    pending.reading = true
    return ReadInspect(guid, pending.key, pending.unit, 1)
  end
  -- An inspect started by the player or another addon: record it as well.
  if pending then return end
  local unit = FindUnit(guid)
  if not unit then return end
  local mate, key = IsGuildMate(unit)
  if not mate then return end
  local gear, _, count = NS.ReadGear(unit)
  Store(key, unit, gear, count)
end)

NS.On("PLAYER_TARGET_CHANGED", function() NS.TryInspect("target") end)
NS.On("UPDATE_MOUSEOVER_UNIT", function() NS.TryInspect("mouseover") end)
NS.On("NAME_PLATE_UNIT_ADDED", function(unit)
  unit = Safe(unit)
  if unit then nameplates[unit] = true end
end)
NS.On("NAME_PLATE_UNIT_REMOVED", function(unit)
  unit = Safe(unit)
  if unit then nameplates[unit] = nil end
end)

-- Sweep everyone we can currently see: group members and nameplates.
C_Timer.NewTicker(3, function()
  if pending or not NS.db then return end
  if InCombatLockdown and InCombatLockdown() then return end
  if not (IsInGuild and IsInGuild()) then return end
  local prefix, n = "party", 4
  if IsInRaid and IsInRaid() then prefix, n = "raid", 40 end
  for i = 1, n do
    if pending then return end
    if Call(UnitExists, prefix .. i) then NS.TryInspect(prefix .. i) end
  end
  for unit in pairs(nameplates) do
    if pending then return end
    NS.TryInspect(unit)
  end
end)
