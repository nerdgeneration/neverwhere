-- The guild addon channel. Sync.lua does the talking; this file listens,
-- and still understands the short profession message that addon versions
-- before 1.2 send.

local _, NS = ...
local Call = NS.Call

local PREFIX = "NWRoster"

-- "1~spec~ilvl~race~sex~Name:rank:max:p;Name:rank:max"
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
  if prefix ~= PREFIX or channel ~= "GUILD" or type(payload) ~= "string" or type(sender) ~= "string" then return end
  -- The game echoes our own messages back; those are logged when sent.
  if NS.Log and NS.ResolveKey(NS.FullName(sender)) ~= NS.ResolveKey(NS.PlayerKey(), Call(UnitGUID, "player")) then
    NS.Log("in", sender, payload)
  end
  if NS.SyncReceive(sender, payload) then return end
  Receive(sender, payload)
end)
