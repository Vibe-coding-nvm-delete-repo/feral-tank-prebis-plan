-- /dge exports equipped gear, bags, Undermine Reals, and completed Pre-BiS quests (DGE2)
local SLOTS = { 1, 2, 3, 15, 5, 9, 10, 6, 7, 8, 11, 12, 13, 14, 16, 17, 18 }
local QUESTS = { 89001, 89228, 89015, 88807, 92065, 5944, 5942, 5251, 5265, 5102, 7141, 8271, 7506, 8464, 4261, 89053, 7488, 7703, 7462, 9053, 4363, 4765, 2994, 5243, 95798 }
local REALS_ID = 272390

local function getItemCountSafe(id)
  if C_Item and C_Item.GetItemCount then return C_Item.GetItemCount(id, true) or 0 end
  if GetItemCount then return GetItemCount(id, true) or 0 end
  return 0
end

local function isQuestDone(qid)
  if C_QuestLog and C_QuestLog.IsQuestFlaggedCompleted then return C_QuestLog.IsQuestFlaggedCompleted(qid) end
  if IsQuestFlaggedCompleted then return IsQuestFlaggedCompleted(qid) end
  return false
end

local function exportText()
  local eq, seen, bags, qdone = {}, {}, {}, {}
  for _, slot in ipairs(SLOTS) do
    local id = GetInventoryItemID("player", slot)
    if id then
      eq[#eq + 1] = slot .. ":" .. id
      seen[id] = true
    end
  end
  for b = 0, 4 do
    local n = (C_Container and C_Container.GetContainerNumSlots and C_Container.GetContainerNumSlots(b)) or (GetContainerNumSlots and GetContainerNumSlots(b)) or 0
    for s = 1, n do
      local id = (C_Container and C_Container.GetContainerItemID and C_Container.GetContainerItemID(b, s)) or (GetContainerItemID and GetContainerItemID(b, s))
      if id and not seen[id] then
        seen[id] = true
        bags[#bags + 1] = id
      end
    end
  end
  for _, qid in ipairs(QUESTS) do
    if isQuestDone(qid) then qdone[#qdone + 1] = qid end
  end
  local parts = {
    "DGE2",
    "n=" .. (UnitName("player") or ""),
    "r=" .. (GetRealmName() or ""),
    "f=" .. (UnitFactionGroup("player") or ""),
    "l=" .. (UnitLevel("player") or 0),
    "reals=" .. getItemCountSafe(REALS_ID),
    "eq=" .. table.concat(eq, ","),
    "bag=" .. table.concat(bags, ","),
    "q=" .. table.concat(qdone, ",")
  }
  return table.concat(parts, ";")
end

StaticPopupDialogs["DRUIDGEAREXPORT"] = {
  text = "Press Ctrl+C to copy, then paste into the Pre-BiS Tracker (Import / Macros tab).",
  button1 = OKAY,
  hasEditBox = true,
  editBoxWidth = 350,
  OnShow = function(self, data)
    local box = self.editBox or _G[self:GetName() .. "EditBox"]
    box:SetText(data)
    box:HighlightText()
    box:SetFocus()
  end,
  EditBoxOnEscapePressed = function(self) self:GetParent():Hide() end,
  EditBoxOnEnterPressed = function(self) self:GetParent():Hide() end,
  timeout = 0,
  whileDead = true,
  hideOnEscape = true,
}

SLASH_DRUIDGEAREXPORT1 = "/dge"
SlashCmdList["DRUIDGEAREXPORT"] = function()
  StaticPopup_Show("DRUIDGEAREXPORT", nil, nil, exportText())
end
