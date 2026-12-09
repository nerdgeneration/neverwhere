-- Guild mates' addons pass each other what only a character's own player
-- knows - professions and recipes, worn gear, and which characters share an
-- account - so it reaches the website through whoever runs the uploader,
-- even when that person and the crafter are never online together.
--
-- Everything travels on the hidden guild addon channel as "cards": one per
-- character and section, plus one per account.
--
--   card id   5 characters naming the subject + 1 for the section
--             P professions and recipes   G gear   A characters on an account
--   version   when its author last changed it; the newest version wins
--
-- Messages (first character is the type; no separators, fixed widths):
--   H <32 x 3>            checksum of every bucket of cards we hold
--   I <bucket> <id v>...  the versions we hold in one bucket
--   R <id>...             please send these cards
--   D <id> <v> <i> <n> <own> <chunk>   a card, in pieces
--
-- A login costs one H. Buckets that differ are compared with I, missing
-- cards are asked for with R, and whoever holds them answers with D - the
-- author straight away, anyone else after a random pause, and nobody twice.

local _, NS = ...
local Call, Safe = NS.Call, NS.Safe

local PREFIX = "NWRoster"
local SEND_INTERVAL = 1.0     -- seconds between messages, whatever the backlog
local CHUNK = 235             -- bytes of card data per D message
local MAX_CARD = 6000         -- bytes; anything bigger is not ours
local MAX_QUEUE = 400
local RELAY_PER_HOUR = 300    -- D messages we send for cards that are not ours
local BUCKETS = 32

-- ------------------------------------------------------------- encoding

local B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_"
local B64I = {}
for i = 1, 64 do B64I[B64:byte(i)] = i - 1 end

-- Fixed-width number, most significant digit first.
local function Enc(n, width)
  local out = {}
  for i = width, 1, -1 do
    local r = n % 64
    out[i] = B64:sub(r + 1, r + 1)
    n = (n - r) / 64
  end
  return table.concat(out)
end

local function Dec(s)
  local n = 0
  for i = 1, #s do
    local v = B64I[s:byte(i)]
    if not v then return nil end
    n = n * 64.0 + v
  end
  return math.floor(n)
end

-- The website computes the same hash to tell which character a card is about.
-- (33.0, not 33: the sums pass 2^31, which whole-number-only Lua builds
-- such as the test harness's would wrap around.)
local MOD = 1073741789
local function Hash(s)
  local h = 7
  for i = 1, #s do h = (h * 33.0 + s:byte(i)) % MOD end
  return math.floor(h)
end

-- Ascending whole numbers as differences, five bits per character.
local function Pack(ids)
  local out, prev = {}, 0
  for i = 1, #ids do
    local d = ids[i] - prev
    prev = ids[i]
    repeat
      local r = d % 32
      d = (d - r) / 32
      local digit = d > 0 and r + 32 or r
      out[#out + 1] = B64:sub(digit + 1, digit + 1)
    until d == 0
  end
  return table.concat(out)
end

local function Unpack(s)
  local ids, value, n, mult = {}, 0, 0, 1
  for i = 1, #s do
    local digit = B64I[s:byte(i)]
    if not digit then return ids end
    local more = digit >= 32
    if more then digit = digit - 32 end
    n = n + digit * mult
    mult = mult * 32
    if not more then
      value = value + n
      ids[#ids + 1] = value
      n, mult = 0, 1
    end
  end
  return ids
end

local function Clean(s)
  return (tostring(s or "")):gsub("[|~%^;:]", "")
end

-- Cut `data` into pieces of at most `size` bytes without splitting a
-- multi-byte character (the game refuses malformed text).
local function Chunks(data, size)
  local out, pos, len = {}, 1, #data
  if len == 0 then return { "" } end
  while pos <= len do
    local stop = math.min(pos + size - 1, len)
    while stop < len and stop > pos do
      local b = data:byte(stop + 1)
      if b < 128 or b >= 192 then break end
      stop = stop - 1
    end
    out[#out + 1] = data:sub(pos, stop)
    pos = stop + 1
  end
  return out
end

NS.SyncCodec = { Enc = Enc, Dec = Dec, Hash = Hash, Pack = Pack, Unpack = Unpack, Chunks = Chunks }

-- ---------------------------------------------------------------- state

local mine = {}          -- card ids this account is the author of
local rosterIds, rosterStamp, rosterGuild   -- subject id -> roster key
local sums               -- cached bucket checksums; nil when cards changed
local heard = {}         -- [bucket][id] = { v, t }: versions seen in I messages
local want = {}          -- [id] = { v, t }: cards we lack
local asked = {}         -- [id] = time someone (maybe us) last sent R for it
local answering = {}     -- [id] = token of a pending answer
local dataSeen = {}      -- [id] = { v, t }: a D for it went by recently
local othersSent = {}    -- [id] = { v, t }: ... and it was not ours
local partial = {}       -- incoming cards, by sender and id
local indexPending = {}  -- [bucket] = true
local indexHeard = {}    -- [bucket] = time an I for it last went by (ours too)
local relayWindow, relayCount = 0, 0

local function Cards()
  local g = NS.Guild()
  if not g then return nil end
  g.cards = g.cards or {}
  return g.cards, g
end

local function Rand(a, b) return a + math.random() * (b - a) end

-- The id of a roster member: from the GUID, which every client sees alike.
function NS.MemberId(key, m)
  return Enc(Hash(m and m.guid or ("k:" .. key)), 5)
end

local function RosterIds()
  local g, guildKey = NS.Guild()
  if not g then return {} end
  if not rosterIds or rosterStamp ~= g.updated or rosterGuild ~= guildKey then
    rosterIds, rosterStamp, rosterGuild = {}, g.updated, guildKey
    for key, m in pairs(g.members) do rosterIds[NS.MemberId(key, m)] = key end
  end
  return rosterIds
end

-- The last digit of the subject's hash varies most between characters.
local function Bucket(id) return B64I[id:byte(5)] % BUCKETS end

-- Is this card about someone in the guild?
local function Wanted(id, data)
  local ids = RosterIds()
  local section = id:sub(6, 6)
  if section == "P" or section == "G" then return ids[id:sub(1, 5)] ~= nil end
  if section ~= "A" then return false end
  if not data then return true end
  for member in data:gmatch("[^%^]+") do
    if ids[member] then return true end
  end
  return false
end

-- ------------------------------------------------------------ own cards

-- "Name:rank:max:p:recipes;..." - recipes are packed recipe ids.
local function BuildProfessions(d)
  if not (d and d.professions) then return nil end
  local out = {}
  for _, p in ipairs(d.professions) do
    local ids, seen = {}, {}
    local known = d.recipes and d.recipes[p.name]
    for _, r in ipairs(known and known.list or {}) do
      if type(r.id) == "number" and r.id > 0 and not seen[r.id] then
        seen[r.id] = true
        ids[#ids + 1] = r.id
      end
    end
    table.sort(ids)
    out[#out + 1] = ("%s:%d:%d:%s:%s"):format(Clean(p.name), p.rank or 0, p.max or 0, p.primary and "p" or "", Pack(ids))
  end
  return table.concat(out, ";")
end

-- "spec^race^sex^slot.item.quality.itemlevel^..." Item names are left out:
-- the receiving end looks them up.
local function BuildGear(d)
  if not (d and d.gear and next(d.gear)) then return nil end
  local out = { Clean(d.spec), Clean(d.race), tostring(d.sex or "") }
  for slot = 1, 19 do
    local item = d.gear[slot]
    if item and type(item.id) == "number" then
      out[#out + 1] = ("%d.%d.%d.%d"):format(slot, item.id, item.quality or 1, math.floor(item.ilvl or 0))
    end
  end
  return table.concat(out, "^")
end

local pushPending = {}
local Push, Prune -- defined further down

local function Put(cards, id, data, now, changed)
  mine[id] = true
  if not data or #data > MAX_CARD then return end
  local card = cards[id]
  if card and card.d == data and card.own then return end
  cards[id] = { v = math.max(now, card and (card.v + 1) or 0), d = data, own = true }
  sums = nil
  changed[#changed + 1] = id
end

-- Rebuild the cards for every character of this account that is in the
-- guild. Only a card whose content really changed gets a new version.
local function BuildOwn()
  if not NS.db then return end
  local cards, g = Cards()
  local guildKey = NS.GuildKey()
  if not cards or not g.updated then return end

  local account = NS.db.account
  if not account.id then
    account.id = Enc(math.floor(Rand(0, MOD - 1)), 5)
  end
  local now, changed, members = NS.Now(), {}, {}
  for key, c in pairs(account.characters) do
    if c.guild == guildKey then
      local rosterKey = NS.ResolveKey(key, c.guid)
      local m = g.members[rosterKey]
      if m then
        local id = NS.MemberId(rosterKey, m)
        members[#members + 1] = id
        Put(cards, id .. "P", BuildProfessions(c.detail), now, changed)
        Put(cards, id .. "G", BuildGear(c.detail), now, changed)
      end
    end
  end
  table.sort(members)
  if #members > 0 then Put(cards, account.id .. "A", table.concat(members, "^"), now, changed) end

  Prune()
  if #changed > 0 then
    NS.Touch()
    for _, id in ipairs(changed) do
      -- Gear changes in bursts while levelling; let it settle.
      local delay = id:sub(6, 6) == "G" and 300 or 20
      if not pushPending[id] then
        pushPending[id] = true
        C_Timer.After(delay, function()
          pushPending[id] = nil
          -- Unless somebody asked for it in the meantime and already has it.
          local card, sent = cards[id], dataSeen[id]
          if card and not (sent and sent.v >= card.v) then Push(id, true) end
        end)
      end
    end
  end
end

function NS.SyncOwnChanged()
  NS.Debounce("syncOwn", 5, BuildOwn)
end

-- Forget cards about people who have left the guild.
function Prune()
  local cards, g = Cards()
  if not cards or not g.complete then return end
  for id, card in pairs(cards) do
    if not mine[id] and not Wanted(id, card.d) then
      cards[id] = nil
      sums = nil
    end
  end
end

-- -------------------------------------------------------------- sending

local queues = { {}, {}, {} }   -- 1 our own cards, 2 questions, 3 relayed cards
local pumping, backoff = false, nil

-- Nothing is sent in combat or during a boss fight; the queue just waits.
local function Blocked()
  if Call(InCombatLockdown) or Call(UnitAffectingCombat, "player") then return true end
  return Call(IsEncounterInProgress) and true or false
end

local function Pump()
  local q
  for pri = 1, 3 do
    if #queues[pri] > 0 then q = queues[pri]; break end
  end
  if not q then pumping = false; return end
  if Blocked() or not (IsInGuild and IsInGuild()) then
    C_Timer.After(5, Pump)
    return
  end
  local text = table.remove(q, 1)
  if q == queues[3] then
    -- A relayed card someone else got to first while ours waited its turn.
    local seen = othersSent[text:sub(2, 7)]
    if seen and seen.v >= Dec(text:sub(8, 13)) and GetTime() - seen.t < 60 then return Pump() end
  end
  local ok, result = pcall(C_ChatInfo.SendAddonMessage, PREFIX, text, "GUILD")
  -- Newer clients answer with a result code (0 is success), older with true.
  if not ok or result == false or (type(result) == "number" and result ~= 0) then
    if NS.Log then NS.Log("failed", nil, text) end
    table.insert(q, 1, text)
    backoff = math.min(60, (backoff or 2.5) * 2)
    C_Timer.After(backoff, Pump)
    return
  end
  backoff = nil
  if NS.Log then NS.Log("out", nil, text) end
  C_Timer.After(SEND_INTERVAL, Pump)
end

local function Send(text, pri)
  if not (C_ChatInfo and C_ChatInfo.SendAddonMessage) then return end
  local q = queues[pri]
  if #queues[1] + #queues[2] + #queues[3] >= MAX_QUEUE then return end
  q[#q + 1] = text
  if not pumping then
    pumping = true
    C_Timer.After(Rand(0.1, 0.6), Pump)
  end
end

function Push(id, own)
  local cards = Cards()
  local card = cards and cards[id]
  if not card then return end
  local now = GetTime()
  if not own then
    if now - relayWindow > 3600 then relayWindow, relayCount = now, 0 end
  end
  local parts = Chunks(card.d, CHUNK)
  if #parts > 63 then return end
  if not own then
    if relayCount + #parts > RELAY_PER_HOUR then return end
    relayCount = relayCount + #parts
  end
  local head = "D" .. id .. Enc(card.v, 6)
  for i, part in ipairs(parts) do
    Send(head .. Enc(i, 1) .. Enc(#parts, 1) .. (own and "1" or "0") .. part, own and 1 or 3)
  end
  dataSeen[id] = { v = card.v, t = now }
end

local function BucketSums()
  if sums then return sums end
  local cards = Cards()
  local lists = {}
  for b = 0, BUCKETS - 1 do lists[b] = {} end
  for id, card in pairs(cards or {}) do
    local list = lists[Bucket(id)]
    list[#list + 1] = id .. Enc(card.v, 6)
  end
  sums = {}
  for b = 0, BUCKETS - 1 do
    table.sort(lists[b])
    sums[b] = #lists[b] == 0 and "000" or Enc(Hash(table.concat(lists[b])) % 262144, 3)
  end
  return sums
end

local function SendHello()
  if not NS.db or not Cards() then return end
  BuildOwn()
  Prune()
  local s, out = BucketSums(), {}
  for b = 0, BUCKETS - 1 do out[#out + 1] = s[b] end
  Send("H" .. table.concat(out), 2)
end
NS.SyncHello = SendHello

-- Tell the guild which versions we hold in a bucket, leaving out whatever
-- somebody (ourselves included) has just said.
local function SendIndex(bucket)
  indexPending[bucket] = nil
  local cards = Cards()
  if not cards then return end
  local now, said = GetTime(), heard[bucket] or {}
  local entries = {}
  for id, card in pairs(cards) do
    if Bucket(id) == bucket then
      local h = said[id]
      if not (h and h.v >= card.v and now - h.t < 60) then
        entries[#entries + 1] = id .. Enc(card.v, 6)
        said[id] = { v = card.v, t = now }
      end
    end
  end
  heard[bucket] = said
  -- Nothing to add. Say so (an empty list invites theirs) unless someone has.
  if #entries == 0 and indexHeard[bucket] and now - indexHeard[bucket] < 60 then return end
  indexHeard[bucket] = now
  table.sort(entries)
  local head = "I" .. Enc(bucket, 1)
  if #entries == 0 then Send(head, 2) end
  for i = 1, #entries, 20 do
    Send(head .. table.concat(entries, "", i, math.min(i + 19, #entries)), 2)
  end
end

local function ScheduleIndex(bucket)
  if indexPending[bucket] then return end
  indexPending[bucket] = true
  C_Timer.After(Rand(2, 10), function() SendIndex(bucket) end)
end

local requestPending = false
local function SendRequests()
  requestPending = false
  local cards = Cards()
  if not cards then return end
  local now, ids = GetTime(), {}
  for id, w in pairs(want) do
    local card = cards[id]
    if (card and card.v >= w.v) or now - w.t > 90 then
      want[id] = nil
    elseif not (asked[id] and now - asked[id] < 20) then
      ids[#ids + 1] = id
      asked[id] = now
    end
  end
  table.sort(ids)
  for i = 1, #ids, 40 do
    Send("R" .. table.concat(ids, "", i, math.min(i + 39, #ids)), 2)
  end
end

local function ScheduleRequests()
  if requestPending then return end
  requestPending = true
  C_Timer.After(Rand(1.5, 4), SendRequests)
end

-- ------------------------------------------------------------ receiving

local function OnHello(body)
  if #body ~= BUCKETS * 3 then return end
  local s = BucketSums()
  for b = 0, BUCKETS - 1 do
    if body:sub(b * 3 + 1, b * 3 + 3) ~= s[b] then ScheduleIndex(b) end
  end
end

local function OnIndex(body)
  local bucket = Dec(body:sub(1, 1))
  if not bucket or bucket >= BUCKETS then return end
  local cards = Cards()
  if not cards then return end
  local now, clock = GetTime(), NS.Now()
  local said = heard[bucket] or {}
  heard[bucket] = said
  indexHeard[bucket] = now
  for pos = 2, #body - 11, 12 do
    local id, v = body:sub(pos, pos + 5), Dec(body:sub(pos + 6, pos + 11))
    if v and Bucket(id) == bucket then
      local h = said[id]
      if not h or h.v < v or now - h.t >= 60 then said[id] = { v = math.max(v, h and h.v or 0), t = now } end
      local card = cards[id]
      if not mine[id] and v <= clock + 86400 and (not card or card.v < v) and Wanted(id) then
        local w = want[id]
        if not w or w.v < v then want[id] = { v = v, t = now } end
        ScheduleRequests()
      end
    end
  end
  -- They may be missing something of ours in this bucket.
  for id, card in pairs(cards) do
    if Bucket(id) == bucket then
      local h = said[id]
      if not h or h.v < card.v then ScheduleIndex(bucket); break end
    end
  end
end

-- Is the player who wrote this card online (on any of their characters)?
-- Then they will answer a request for it themselves.
local function AuthorOnline(id, cards, groups)
  local ids = RosterIds()
  local subject = id:sub(1, 5)
  local group
  if id:sub(6, 6) == "A" then
    group = cards[id] and cards[id].d or ""
  else
    if not groups.built then
      groups.built = true
      for cardId, card in pairs(cards) do
        if cardId:sub(6, 6) == "A" then
          for member in card.d:gmatch("[^%^]+") do groups[member] = card.d end
        end
      end
    end
    group = groups[subject] or subject
  end
  for member in group:gmatch("[^%^]+") do
    local m = ids[member] and NS.Member(ids[member])
    if m and m.online then return true end
  end
  return false
end

local function OnRequest(body)
  local cards = Cards()
  if not cards then return end
  local now, groups = GetTime(), {}
  for pos = 1, #body - 5, 6 do
    local id = body:sub(pos, pos + 5)
    asked[id] = now
    local card = cards[id]
    local seen = dataSeen[id]
    if card and not answering[id] and not (seen and seen.v >= card.v and now - seen.t < 30) then
      local token = {}
      answering[id] = token
      -- The author answers first; anyone else only if the author stays
      -- quiet, and waits longer when the roster says the author is online
      -- (their answer may be queued behind others).
      local delay = Rand(0.3, 1.2)
      if not mine[id] then
        delay = AuthorOnline(id, cards, groups) and Rand(15, 25) or Rand(3, 9)
      end
      C_Timer.After(delay, function()
        if answering[id] ~= token then return end
        answering[id] = nil
        Push(id, mine[id] or false)
      end)
    end
  end
end

local function Accept(id, v, data, senderKey, own)
  local cards = Cards()
  if not cards or mine[id] or #data > MAX_CARD then return end
  if v > NS.Now() + 86400 then return end
  local card = cards[id]
  if card and card.v >= v then return end
  if not Wanted(id, data) then return end
  cards[id] = { v = v, d = data, by = senderKey, own = own or nil, at = NS.Now() }
  sums = nil
  want[id] = nil
  NS.Touch()
  if NS.NamesWanted then NS.NamesWanted() end
  if NS.debug then NS.Print(("Card %s from %s (%d bytes)."):format(id, tostring(senderKey), #data)) end
end

local function OnData(body, senderKey)
  if #body < 15 then return end
  local id, v = body:sub(1, 6), Dec(body:sub(7, 12))
  local i, n = Dec(body:sub(13, 13)), Dec(body:sub(14, 14))
  local own, chunk = body:sub(15, 15) == "1", body:sub(16)
  if not v or not i or not n or i < 1 or i > n then return end

  local now = GetTime()
  local seen = dataSeen[id]
  if not seen or seen.v <= v then dataSeen[id] = { v = v, t = now } end
  seen = othersSent[id]
  if not seen or seen.v <= v then othersSent[id] = { v = v, t = now } end
  -- Someone is already answering this one: stand down.
  local cards = Cards()
  local card = cards and cards[id]
  if answering[id] and card and card.v <= v then answering[id] = nil end
  if mine[id] or (card and card.v >= v) then return end

  local slot = senderKey .. id
  local p = partial[slot]
  if not p or p.v ~= v or p.n ~= n or now - p.t > 120 then
    p = { v = v, n = n, got = 0, parts = {}, t = now }
    partial[slot] = p
  end
  if not p.parts[i] then
    p.parts[i] = chunk
    p.got = p.got + 1
  end
  p.t = now
  if p.got == p.n then
    partial[slot] = nil
    Accept(id, v, table.concat(p.parts, "", 1, p.n), senderKey, own)
  end
end

-- Returns true when the message was one of ours (new format).
function NS.SyncReceive(sender, payload)
  local kind = payload:sub(1, 1)
  if kind ~= "H" and kind ~= "I" and kind ~= "R" and kind ~= "D" then return false end
  if not NS.db then return true end
  local senderKey = NS.ResolveKey(NS.FullName(sender))
  if not senderKey or senderKey == NS.ResolveKey(NS.PlayerKey(), Call(UnitGUID, "player")) then return true end
  if not NS.Member(senderKey) then return true end
  local body = payload:sub(2)
  if kind == "H" then OnHello(body)
  elseif kind == "I" then OnIndex(body)
  elseif kind == "R" then OnRequest(body)
  else OnData(body, senderKey) end
  return true
end

-- --------------------------------------------------------------- names

-- Cards carry recipe and item ids. Whoever uploads needs their names, so
-- they are looked up here, a few at a time, and saved with everything else.
local namesBusy, namesAgain = false, false
local itemTries, spellTried = {}, {}

local function Names()
  local db = NS.db
  db.names = db.names or {}
  db.names.s = db.names.s or {}
  db.names.i = db.names.i or {}
  return db.names
end

local function SpellName(id)
  local name = Call(C_Spell and C_Spell.GetSpellName, id)
  if not name then name = Call(GetSpellInfo, id) end
  return type(name) == "string" and name ~= "" and name or nil
end

local function ItemName(id)
  local name = Call(C_Item and C_Item.GetItemNameByID, id)
  if not name then name = Call(C_Item and C_Item.GetItemInfo, id) end
  if type(name) == "string" and name ~= "" then return name end
  if C_Item and C_Item.RequestLoadItemDataByID then pcall(C_Item.RequestLoadItemDataByID, id) end
  return nil
end

local function ResolveNames()
  local cards = Cards()
  if not cards then namesBusy = false; return end
  local names = Names()
  local todo, retry = {}, false
  for id, card in pairs(cards) do
    local section = id:sub(6, 6)
    if section == "P" then
      for entry in card.d:gmatch("[^;]+") do
        local packed = entry:match("^[^:]*:[^:]*:[^:]*:[^:]*:(.*)$")
        for _, rid in ipairs(Unpack(packed or "")) do
          if not names.s[rid] and not spellTried[rid] then todo[#todo + 1] = { "s", rid } end
        end
      end
    elseif section == "G" then
      for item in card.d:gmatch("%^%d+%.(%d+)%.") do
        local iid = tonumber(item)
        if iid and not names.i[iid] and (itemTries[iid] or 0) < 3 then todo[#todo + 1] = { "i", iid } end
      end
    end
  end

  local pos = 1
  local function Step()
    local stop = math.min(pos + 39, #todo)
    for i = pos, stop do
      local kind, id = todo[i][1], todo[i][2]
      if kind == "s" then
        spellTried[id] = true
        names.s[id] = SpellName(id)
      elseif not names.i[id] then
        local name = ItemName(id)
        if name then
          names.i[id] = name
        else
          itemTries[id] = (itemTries[id] or 0) + 1
          retry = true
        end
      end
    end
    pos = stop + 1
    if pos <= #todo then
      C_Timer.After(0.5, Step)
      return
    end
    namesBusy = false
    if #todo > 0 then NS.Touch() end
    -- Item names arrive from the server a moment after they are asked for.
    if namesAgain or retry then
      namesAgain = false
      NS.NamesWanted(retry and 30 or 5)
    end
  end
  Step()
end

function NS.NamesWanted(delay)
  if namesBusy then namesAgain = true; return end
  NS.Debounce("names", delay or 10, function()
    if namesBusy then namesAgain = true; return end
    namesBusy = true
    ResolveNames()
  end)
end

-- --------------------------------------------------------------- events

NS.On("PLAYER_ENTERING_WORLD", function()
  -- Spread out, so a raid logging in together does not talk all at once.
  C_Timer.After(Rand(45, 120), SendHello)
  NS.NamesWanted(60)
end)

local function Tick()
  SendHello()
  C_Timer.After(Rand(1500, 2100), Tick)
end
C_Timer.After(Rand(1500, 2100), Tick)
