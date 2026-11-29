-- Guild mates running the addon tell each other what inspecting cannot
-- show: professions (plus spec and item level, so they stay fresh without
-- anyone standing nearby). One short message on the hidden guild channel.

local _, NS = ...
local Call = NS.Call

local PREFIX = "NWRoster"
local BROADCAST_INTERVAL = 1800
local lastSent, lastPayload = 0, nil

local function Clean(s)
  return (tostring(s or "")):gsub("[|;:~]", "")
end

-- "1~spec~ilvl~race~sex~Name:rank:max:p;Name:rank:max"
local function BuildPayload()
  local key = NS.PlayerKey()
  local c = key and NS.db.account.characters[key]
  local d = c and c.detail
  if not d then return nil end
  local profs = {}
  for _, p in ipairs(d.professions or {}) do
    profs[#profs + 1] = ("%s:%d:%d:%s"):format(Clean(p.name), p.rank or 0, p.max or 0, p.primary and "p" or "")
  end
  local payload = table.concat({
    "1", Clean(d.spec), tostring(d.ilvl or ""), Clean(d.race), tostring(d.sex or ""), table.concat(profs, ";"),
  }, "~")
  if #payload > 250 then payload = payload:sub(1, 250) end
  return payload
end

function NS.Broadcast(force)
  if not NS.db or not (IsInGuild and IsInGuild()) then return end
  if not (C_ChatInfo and C_ChatInfo.SendAddonMessage) then return end
  local payload = BuildPayload()
  if not payload then return end
  local now = GetTime()
  if not force and payload == lastPayload and now - lastSent < BROADCAST_INTERVAL then return end
  if now - lastSent < 30 then return end
  lastSent, lastPayload = now, payload
  pcall(C_ChatInfo.SendAddonMessage, PREFIX, payload, "GUILD")
end

local function Receive(sender, payload)
  local key = NS.ResolveKey(NS.FullName(sender))
  if not key or key == NS.ResolveKey(NS.PlayerKey(), Call(UnitGUID, "player")) then return end
  local m = NS.Member(key)
  if not m then return end

  local version, spec, ilvl, race, sex, profs = strsplit("~", payload)
  if version ~= "1" then return end

  local now = NS.Now()
  local d = m.detail or {}
  d.source = d.source or "comm"
  d.ts = now
  if spec and spec ~= "" then d.spec = spec end
  if tonumber(ilvl) then d.ilvl = tonumber(ilvl) end
  if race and race ~= "" then d.race = race end
  if tonumber(sex) then d.sex = tonumber(sex) end

  local list = {}
  for entry in (profs or ""):gmatch("[^;]+") do
    local name, rank, maxRank, primary = strsplit(":", entry)
    if name and name ~= "" then
      list[#list + 1] = { name = name, rank = tonumber(rank) or 0, max = tonumber(maxRank) or 0, primary = primary == "p" or nil }
    end
  end
  d.professions, d.profTs = list, now

  m.detail = d
  NS.Touch()
end

NS.On("PLAYER_LOGIN", function()
  if C_ChatInfo and C_ChatInfo.RegisterAddonMessagePrefix then
    pcall(C_ChatInfo.RegisterAddonMessagePrefix, PREFIX)
  end
end)

NS.On("CHAT_MSG_ADDON", function(prefix, payload, channel, sender)
  prefix, payload, channel, sender = NS.Safe(prefix), NS.Safe(payload), NS.Safe(channel), NS.Safe(sender)
  if prefix ~= PREFIX or channel ~= "GUILD" or not payload or not sender then return end
  Receive(sender, payload)
end)

NS.On("PLAYER_ENTERING_WORLD", function() C_Timer.After(20, function() NS.Broadcast() end) end)
NS.On("SKILL_LINES_CHANGED", function() NS.Debounce("broadcast", 60, NS.Broadcast) end)
C_Timer.NewTicker(BROADCAST_INTERVAL, function() NS.Broadcast(true) end)
