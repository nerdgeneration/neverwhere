-- What each of the player's professions can make. The game only hands out a
-- profession's recipe list while its window is open, so the list is recorded
-- whenever the player opens (or learns something in) a profession.

local _, NS = ...
local Call = NS.Call

local MAX_RECIPES = 2000

local function OwnDetail()
  if not NS.db then return nil end
  local key = NS.PlayerKey()
  local c = key and NS.db.account.characters[key]
  return c and c.detail
end

-- Keep the fuller list: filters in the profession window can hide recipes,
-- and nothing is unlearned unless the profession was dropped (rank resets).
local function Store(profession, rank, list)
  local d = OwnDetail()
  if not d or not profession or profession == "" or #list == 0 then return end
  d.recipes = d.recipes or {}
  local old = d.recipes[profession]
  if old and old.list and #old.list > #list and (rank or 0) >= (old.rank or 0) then return end
  table.sort(list, function(a, b) return a.name < b.name end)
  d.recipes[profession] = { ts = NS.Now(), rank = rank, list = list }
  NS.Touch()
  if NS.SyncOwnChanged then NS.SyncOwnChanged() end
  if NS.debug then NS.Print(("Recorded %d %s recipes."):format(#list, profession)) end
end

-- Modern profession window (C_TradeSkillUI).
local function ReadModern()
  local T = C_TradeSkillUI
  if not (T and T.GetAllRecipeIDs and T.GetRecipeInfo) then return false end
  -- Someone else's linked profession, the guild's, or an NPC crafting table.
  if Call(T.IsTradeSkillLinked) or Call(T.IsTradeSkillGuild) or Call(T.IsNPCCrafting) then return true end
  if T.IsTradeSkillReady and not Call(T.IsTradeSkillReady) then return true end

  local info = Call(T.GetBaseProfessionInfo) or Call(T.GetChildProfessionInfo)
  if type(info) ~= "table" then return true end
  local profession = info.parentProfessionName or info.professionName
  local ids = Call(T.GetAllRecipeIDs)
  if type(ids) ~= "table" then return true end

  local list = {}
  for _, id in ipairs(ids) do
    local r = Call(T.GetRecipeInfo, id)
    if type(r) == "table" and r.learned and r.name and r.name ~= "" and #list < MAX_RECIPES then
      local entry = { id = id, name = r.name }
      local out = Call(T.GetRecipeOutputItemData, id)
      if type(out) == "table" then entry.item = out.itemID end
      list[#list + 1] = entry
    end
  end
  Store(profession, info.skillLevel, list)
  return true
end

-- Classic-style windows: trade skills, and "crafts" (Enchanting).
local function ReadClassic()
  if not (GetNumTradeSkills and GetTradeSkillInfo and GetTradeSkillLine) then return end
  if Call(IsTradeSkillLinked) then return end
  local profession, rank = Call(GetTradeSkillLine)
  if not profession or profession == "UNKNOWN" then return end
  local list = {}
  for i = 1, Call(GetNumTradeSkills) or 0 do
    local name, kind = Call(GetTradeSkillInfo, i)
    if name and kind ~= "header" and kind ~= "subheader" and #list < MAX_RECIPES then
      local link = Call(GetTradeSkillItemLink, i)
      list[#list + 1] = { name = name, item = link and tonumber(link:match("item:(%d+)")) or nil }
    end
  end
  Store(profession, rank, list)
end

local function ReadCrafts()
  if not (GetNumCrafts and GetCraftInfo and GetCraftDisplaySkillLine) then return end
  local profession, rank = Call(GetCraftDisplaySkillLine)
  if not profession then return end
  local list = {}
  for i = 1, Call(GetNumCrafts) or 0 do
    local name, _, kind = Call(GetCraftInfo, i)
    if name and kind ~= "header" and #list < MAX_RECIPES then list[#list + 1] = { name = name } end
  end
  Store(profession, rank, list)
end

local function Read()
  if not ReadModern() then ReadClassic() end
end

local function Refresh() NS.Debounce("recipes", 1, Read) end

NS.On("TRADE_SKILL_SHOW", Refresh)
NS.On("TRADE_SKILL_LIST_UPDATE", Refresh)
NS.On("TRADE_SKILL_DATA_SOURCE_CHANGED", Refresh)
NS.On("TRADE_SKILL_UPDATE", Refresh)
NS.On("NEW_RECIPE_LEARNED", Refresh)
NS.On("CRAFT_SHOW", function() NS.Debounce("crafts", 1, ReadCrafts) end)
NS.On("CRAFT_UPDATE", function() NS.Debounce("crafts", 1, ReadCrafts) end)
