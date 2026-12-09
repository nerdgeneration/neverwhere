-- /nwlogs: a movable window listing every message this addon sends to, and
-- hears from, guild mates' addons. The last few hundred are kept in memory
-- only (nothing is saved), so opening the window shows what already went by.

local _, NS = ...

local MAX_LINES = 500
local lines, first, count = {}, 1, 0   -- ring buffer of formatted lines
local frame, messages

local IN, OUT, FAILED = "|cff66dd66", "|cffffb040", "|cffff5555"

-- What a message is, in a few words. See the format notes in Sync.lua.
local function Describe(text)
  local kind = text:sub(1, 1)
  if kind == "H" then
    return "checksums of everything held"
  elseif kind == "I" then
    return ("versions held, %d card(s)"):format(math.floor((#text - 2) / 12))
  elseif kind == "R" then
    return ("request for %d card(s)"):format(math.floor((#text - 1) / 6))
  elseif kind == "D" and #text >= 16 then
    local codec = NS.SyncCodec
    local part, parts = codec and codec.Dec(text:sub(14, 14)), codec and codec.Dec(text:sub(15, 15))
    local section = text:sub(7, 7)
    local what = section == "P" and "professions" or section == "G" and "gear" or section == "A" and "account" or "card"
    return ("%s card %s, part %s of %s%s"):format(what, text:sub(2, 7), tostring(part or "?"), tostring(parts or "?"), text:sub(16, 16) == "1" and "" or ", relayed")
  elseif kind == "1" then
    return "professions (addon before 1.2)"
  end
  return "unknown"
end

local function Stamp()
  local ok, s = pcall(date, "%H:%M:%S")
  return ok and s or ""
end

local function Add(line)
  local slot = (first + count - 1) % MAX_LINES + 1
  if count < MAX_LINES then
    count = count + 1
  else
    slot = first
    first = first % MAX_LINES + 1
  end
  lines[slot] = line
  if messages and frame:IsShown() then messages:AddMessage(line) end
end

-- direction: "in", "out", or "failed" (the game refused it; it is retried).
function NS.Log(direction, who, text)
  if type(text) ~= "string" then return end
  local colour = direction == "in" and IN or direction == "out" and OUT or FAILED
  local arrow = direction == "in" and "<-" or direction == "out" and "->" or "x>"
  local label = direction == "in" and tostring(who or "?") or direction == "out" and "guild" or "refused, will retry"
  -- "|" starts colour codes in the game's text; ours never contain one, but
  -- other addons' might.
  local raw = text:gsub("|", "||")
  if #raw > 90 then raw = raw:sub(1, 90) .. "..." end
  Add(("|cff888888%s|r %s%s %s|r  %s  |cff888888%d bytes: %s|r"):format(Stamp(), colour, arrow, label, Describe(text), #text, raw))
end

local function Refill()
  messages:Clear()
  for i = 0, count - 1 do
    messages:AddMessage(lines[(first + i - 1) % MAX_LINES + 1])
  end
end

local function Build()
  frame = CreateFrame("Frame", "NeverwhereRosterLogFrame", UIParent, BackdropTemplateMixin and "BackdropTemplate" or nil)
  frame:SetSize(680, 360)
  frame:SetPoint("CENTER")
  frame:SetFrameStrata("DIALOG")
  frame:SetClampedToScreen(true)
  frame:SetMovable(true)
  frame:EnableMouse(true)
  frame:RegisterForDrag("LeftButton")
  frame:SetScript("OnDragStart", frame.StartMoving)
  frame:SetScript("OnDragStop", frame.StopMovingOrSizing)
  if frame.SetBackdrop then
    frame:SetBackdrop({
      bgFile = "Interface\\ChatFrame\\ChatFrameBackground",
      edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
      edgeSize = 14,
      insets = { left = 3, right = 3, top = 3, bottom = 3 },
    })
    frame:SetBackdropColor(0, 0, 0, 0.88)
    frame:SetBackdropBorderColor(1, 0.82, 0, 0.9)
  end

  local title = frame:CreateFontString(nil, "OVERLAY", "GameFontNormal")
  title:SetPoint("TOPLEFT", 12, -10)
  title:SetText("Neverwhere Roster - addon messages")

  local hint = frame:CreateFontString(nil, "OVERLAY", "GameFontDisableSmall")
  hint:SetPoint("LEFT", title, "RIGHT", 10, 0)
  hint:SetText("drag to move, wheel to scroll, /nwlogs clear")

  local close = CreateFrame("Button", nil, frame, "UIPanelCloseButton")
  close:SetPoint("TOPRIGHT", -2, -2)

  messages = CreateFrame("ScrollingMessageFrame", nil, frame)
  messages:SetPoint("TOPLEFT", 12, -32)
  messages:SetPoint("BOTTOMRIGHT", -12, 12)
  messages:SetFontObject(ChatFontNormal or GameFontHighlightSmall)
  messages:SetJustifyH("LEFT")
  messages:SetFading(false)
  messages:SetMaxLines(MAX_LINES)
  messages:EnableMouseWheel(true)
  messages:SetScript("OnMouseWheel", function(self, delta)
    local step = (IsShiftKeyDown and IsShiftKeyDown()) and 10 or 3
    for _ = 1, step do
      if delta > 0 then self:ScrollUp() else self:ScrollDown() end
    end
  end)

  -- Resize from the bottom-right corner, where the client allows it.
  pcall(function()
    frame:SetResizable(true)
    if frame.SetResizeBounds then frame:SetResizeBounds(360, 160) elseif frame.SetMinResize then frame:SetMinResize(360, 160) end
    local grip = CreateFrame("Button", nil, frame)
    grip:SetSize(16, 16)
    grip:SetPoint("BOTTOMRIGHT", -2, 2)
    grip:SetNormalTexture("Interface\\ChatFrame\\UI-ChatIM-SizeGrabber-Up")
    grip:SetHighlightTexture("Interface\\ChatFrame\\UI-ChatIM-SizeGrabber-Highlight")
    grip:SetScript("OnMouseDown", function() frame:StartSizing("BOTTOMRIGHT") end)
    grip:SetScript("OnMouseUp", function() frame:StopMovingOrSizing() end)
  end)

  -- Escape closes it, like the game's own windows.
  if UISpecialFrames then table.insert(UISpecialFrames, "NeverwhereRosterLogFrame") end
  frame:SetScript("OnShow", Refill)
  frame:Hide()
end

SLASH_NEVERWHERELOG1 = "/nwlogs"
SLASH_NEVERWHERELOG2 = "/nwlog"
SlashCmdList.NEVERWHERELOG = function(msg)
  msg = (msg or ""):lower():match("^%s*(.-)%s*$")
  if msg == "clear" then
    lines, first, count = {}, 1, 0
    if messages then messages:Clear() end
    return
  end
  if not frame then Build() end
  if frame:IsShown() then
    frame:Hide()
  else
    frame:Show()
    -- (OnShow fills it; done here too for clients that do not fire OnShow.)
    Refill()
  end
end
