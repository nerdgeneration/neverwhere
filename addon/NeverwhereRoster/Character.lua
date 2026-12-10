-- Reading a character sheet: gear for any unit we can see (ourselves or an
-- inspected guild mate), plus professions, spec and stats for ourselves.

local _, NS = ...
local Call, Safe = NS.Call, NS.Safe

local FIRST_SLOT, LAST_SLOT = 1, 19

-- Returns gear[slot] = { id, link, name, quality, ilvl } and whether every
-- equipped slot could be read (links arrive late for uncached items).
function NS.ReadGear(unit)
  local gear, complete, count = {}, true, 0
  for slot = FIRST_SLOT, LAST_SLOT do
    local link = Call(GetInventoryItemLink, unit, slot)
    if link then
      local item = { link = link }
      item.id = tonumber(link:match("item:(%d+)")) or Call(GetInventoryItemID, unit, slot)
      item.name = link:match("%[(.-)%]")
      if C_Item then
        local name, _, quality, baseLevel = Call(C_Item.GetItemInfo, link)
        item.name = item.name or name
        item.quality = quality or Call(C_Item.GetItemQualityByID, link)
        item.ilvl = Call(C_Item.GetDetailedItemLevelInfo, link) or baseLevel
      end
      gear[slot] = item
      count = count + 1
    else
      local id = Call(GetInventoryItemID, unit, slot)
      if id then
        complete = false
        if C_Item and C_Item.RequestLoadItemDataByID then pcall(C_Item.RequestLoadItemDataByID, id) end
      end
    end
  end
  return gear, complete, count
end

local function Round1(n)
  return n and math.floor(n * 10 + 0.5) / 10 or nil
end

local function ReadProfessions()
  if not (GetProfessions and GetProfessionInfo) then return nil end
  local ok, prof1, prof2, arch, fish, cook, firstAid = pcall(GetProfessions)
  if not ok then return nil end
  local list = {}
  local function add(index, primary)
    index = Safe(index)
    if not index then return end
    local name, _, rank, maxRank, _, _, skillLine = Call(GetProfessionInfo, index)
    if name then
      list[#list + 1] = { name = name, rank = rank or 0, max = maxRank or 0, id = skillLine, primary = primary or nil }
    end
  end
  add(prof1, true)
  add(prof2, true)
  add(cook)
  add(fish)
  add(firstAid)
  add(arch)
  return list
end

local function ReadSpec()
  local SI = C_SpecializationInfo
  local index = Call(SI and SI.GetSpecialization) or Call(GetSpecialization)
  if not index then return nil end
  local _, name = Call(SI and SI.GetSpecializationInfo or GetSpecializationInfo, index)
  return name
end

local STAT_KEYS = { "strength", "agility", "stamina", "intellect", "spirit" }
local function ReadStats()
  local stats = {}
  for i, key in ipairs(STAT_KEYS) do
    local _, effective = Call(UnitStat, "player", i)
    if effective and effective > 0 then stats[key] = effective end
  end
  local _, armor = Call(UnitArmor, "player")
  stats.armor = armor
  stats.health = Call(UnitHealthMax, "player")
  return next(stats) and stats or nil
end

local function ReadTalentString()
  local configID = Call(C_ClassTalents and C_ClassTalents.GetActiveConfigID)
  if not configID then return nil end
  return Call(C_Traits and C_Traits.GenerateImportString, configID)
end

-- Which talents have points, as "node:rank:definition,..." (ascending node
-- id). The website turns this into a link to Wowhead's talent calculator.
local function ReadTalentNodes()
  local T = C_Traits
  local configID = Call(C_ClassTalents and C_ClassTalents.GetActiveConfigID)
  if not (configID and T and T.GetConfigInfo and T.GetTreeNodes and T.GetNodeInfo) then return nil end
  local config = Call(T.GetConfigInfo, configID)
  if type(config) ~= "table" or type(config.treeIDs) ~= "table" then return nil end
  local out = {}
  for _, treeID in ipairs(config.treeIDs) do
    local nodes = Call(T.GetTreeNodes, treeID)
    for _, nodeID in ipairs(type(nodes) == "table" and nodes or {}) do
      local node = Call(T.GetNodeInfo, configID, nodeID)
      local rank = type(node) == "table" and (node.activeRank or node.currentRank or node.ranksPurchased) or 0
      if type(rank) == "number" and rank > 0 and #out < 120 then
        local entryID = type(node.activeEntry) == "table" and node.activeEntry.entryID or (type(node.entryIDs) == "table" and node.entryIDs[1])
        local entry = entryID and Call(T.GetEntryInfo, configID, entryID)
        local definition = type(entry) == "table" and entry.definitionID or 0
        out[#out + 1] = { nodeID, ("%d:%d:%d"):format(nodeID, rank, definition or 0) }
      end
    end
  end
  -- Nothing read usually means "not loaded yet", not "no talents".
  if #out == 0 then return nil end
  table.sort(out, function(a, b) return a[1] < b[1] end)
  local parts = {}
  for i, entry in ipairs(out) do parts[i] = entry[2] end
  return table.concat(parts, ",")
end

-- Snapshot of the logged-in character, stored account-wide so the website
-- knows every character that belongs to the person uploading.
--
-- `reason` says what prompted it. While logging out (and sometimes right
-- after logging in) the game reports no gear and no professions at all, so an
-- empty answer only replaces what we know when the matching event said so:
-- "gear" after an equipment change, "skills" after a skill change.
function NS.SnapshotSelf(reason)
  if not NS.db then return end
  local key, name, realm = NS.PlayerKey()
  if not key then return end

  local now = NS.Now()
  local chars = NS.db.account.characters
  local c = chars[key] or {}
  chars[key] = c

  c.name, c.realm = name, realm
  c.level = Call(UnitLevel, "player") or c.level
  local _, classFile = Call(UnitClass, "player")
  c.class = classFile or c.class
  c.guild = NS.GuildKey()
  c.guid = Call(UnitGUID, "player") or c.guid
  c.lastSeen = now

  local d = c.detail or {}
  c.detail = d
  d.source = "self"
  d.ts = now
  local race, raceFile = Call(UnitRace, "player")
  d.race, d.raceFile = race or d.race, raceFile or d.raceFile
  d.sex = Call(UnitSex, "player") or d.sex
  d.spec = ReadSpec() or d.spec
  d.talents = ReadTalentString() or d.talents
  d.talentNodes = ReadTalentNodes() or d.talentNodes

  local gear, complete, count = NS.ReadGear("player")
  local gearTrusted = count > 0 or reason == "gear" or not (d.gear and next(d.gear))
  if gearTrusted and (complete or not d.gear) then
    d.gear, d.gearTs = gear, now
  end
  if count > 0 then
    local _, equipped = Call(GetAverageItemLevel)
    d.ilvl = Round1(equipped) or d.ilvl
  end

  local profs = ReadProfessions()
  local profsTrusted = profs and (#profs > 0 or reason == "skills" or not (d.professions and #d.professions > 0))
  if profsTrusted then d.professions, d.profTs = profs, now end
  if gearTrusted or not d.stats then d.stats = ReadStats() or d.stats end

  NS.Touch()
  NS.MergeOwnCharacter()
  if NS.SyncOwnChanged then NS.SyncOwnChanged() end
  return c
end

-- Copy our own sheet onto our guild roster entry so it reads like any other.
function NS.MergeOwnCharacter()
  local key = NS.PlayerKey()
  local c = key and NS.db.account.characters[key]
  local m = c and NS.Member(NS.ResolveKey(key, c.guid))
  if c and m and c.detail then m.detail = c.detail end
end

-- One pending snapshot at a time; it remembers every reason it was asked for.
local pending = {}
local function Run()
  local reason = pending.gear and "gear" or pending.skills and "skills" or nil
  -- Both at once: take the gear reason now, the skills one straight after.
  local both = pending.gear and pending.skills
  pending = {}
  NS.SnapshotSelf(reason)
  if both then NS.SnapshotSelf("skills") end
end
local function Refresh(reason)
  if reason then pending[reason] = true end
  NS.Debounce("self", 2, Run)
end

-- The game is still loading for a while after the loading screen; an early
-- skill or equipment event must not be taken as "nothing left".
local settled = false
NS.On("PLAYER_ENTERING_WORLD", function()
  settled = false
  C_Timer.After(4, function() NS.SnapshotSelf() end)
  C_Timer.After(15, function() settled = true end)
end)
NS.On("PLAYER_EQUIPMENT_CHANGED", function() Refresh(settled and "gear" or nil) end)
NS.On("PLAYER_LEVEL_UP", function() Refresh() end)
NS.On("SKILL_LINES_CHANGED", function() Refresh(settled and "skills" or nil) end)
NS.On("PLAYER_SPECIALIZATION_CHANGED", function() Refresh() end)
NS.On("TRAIT_CONFIG_UPDATED", function() Refresh() end)
NS.On("PLAYER_GUILD_UPDATE", function() Refresh() end)
-- No snapshot while logging out: the game has already let go of the
-- character's gear and professions by then, and reading them wiped both.
