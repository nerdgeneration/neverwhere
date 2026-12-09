-- Guild roster scan: name, level, class, rank, notes, zone and last-online
-- for every member, refreshed whenever the game pushes a roster update.

local _, NS = ...
local Call = NS.Call

local REQUEST_INTERVAL = 300 -- seconds between our own roster requests

function NS.RequestRoster(force)
  if not (IsInGuild and IsInGuild()) then return end
  if C_GuildInfo and C_GuildInfo.GuildRoster then
    pcall(C_GuildInfo.GuildRoster)
  elseif GuildRoster then
    pcall(GuildRoster)
  end
  if force then NS.Debounce("roster", 1, NS.ScanRoster) end
end

-- GetGuildRosterLastOnline gives "time since"; turn it into a timestamp.
local function LastOnline(index, now)
  local years, months, days, hours = Call(GetGuildRosterLastOnline, index)
  if not years and not months and not days and not hours then return nil end
  local ago = (years or 0) * 31536000 + (months or 0) * 2592000 + (days or 0) * 86400 + (hours or 0) * 3600
  -- Hour precision only: round so repeated scans give a stable value.
  return math.floor((now - ago) / 3600) * 3600
end

function NS.ScanRoster()
  local g = NS.Guild()
  if not g then return end

  local total = Call(GetNumGuildMembers)
  if not total or total == 0 then return end

  local now = NS.Now()
  local seen, count = {}, 0

  for i = 1, total do
    -- name, rank, rankIndex, level, classDisplay, zone, note, officerNote,
    -- online, status, classFile, achPoints, achRank, isMobile, canSoR, rep, guid
    local r = { pcall(GetGuildRosterInfo, i) }
    local S = NS.Safe
    local name = r[1] and S(r[2]) or nil
    if name then
      local rank, rankIndex, level, zone, note, officerNote = S(r[3]), S(r[4]), S(r[5]), S(r[7]), S(r[8]), S(r[9])
      local online, class, isMobile, guid = S(r[10]), S(r[12]), S(r[15]), S(r[18])

      local key, short, realm = NS.FullName(name)
      local m = g.members[key] or {}
      m.name, m.realm = short, realm
      m.level = level or m.level
      m.class = class or m.class
      m.rank = rank or m.rank
      m.rankIndex = rankIndex or m.rankIndex
      m.note = note or ""
      -- Only present when this character is allowed to read officer notes.
      if officerNote and officerNote ~= "" then
        m.officerNote = officerNote
      elseif Call(C_GuildInfo and C_GuildInfo.CanViewOfficerNote) then
        m.officerNote = nil
      end
      m.zone = zone or m.zone
      m.guid = guid or m.guid
      m.online = (online and not isMobile) and true or nil
      if m.online then
        m.lastOnline = now
      else
        m.lastOnline = LastOnline(i, now) or m.lastOnline
      end
      m.seen = now
      g.members[key] = m
      seen[key] = true
      count = count + 1
    end
  end

  -- Only forget members when we are sure we read the whole roster.
  if count >= total then
    for key in pairs(g.members) do
      if not seen[key] then g.members[key] = nil end
    end
  end

  NS.ForgetMemberIndex()
  local _, _, gRealm = NS.GuildKey()
  g.realm = gRealm or g.realm
  g.faction = Call(UnitFactionGroup, "player") or g.faction
  g.motd = Call(GetGuildRosterMOTD) or g.motd
  g.numMembers = count
  g.complete = count >= total or nil
  -- Lets the website tell "no officer note" apart from "not allowed to see".
  g.officerNotes = Call(C_GuildInfo and C_GuildInfo.CanViewOfficerNote) and true or nil
  g.updated = now
  g.scannedBy = NS.PlayerKey()
  NS.Touch()

  if NS.debug then NS.Print(("Scanned %d/%d guild members."):format(count, total)) end
  if NS.MergeOwnCharacter then NS.MergeOwnCharacter() end
  if NS.SyncOwnChanged then NS.SyncOwnChanged() end
end

NS.On("GUILD_ROSTER_UPDATE", function()
  NS.Debounce("roster", 2, NS.ScanRoster)
end)

NS.On("PLAYER_GUILD_UPDATE", function()
  NS.Debounce("rosterRequest", 3, NS.RequestRoster)
end)

NS.On("PLAYER_ENTERING_WORLD", function()
  C_Timer.After(5, function() NS.RequestRoster() end)
end)

C_Timer.NewTicker(REQUEST_INTERVAL, function() NS.RequestRoster() end)
