-- /dge exports equipped gear, bags, Undermine Reals, keys, and completed Pre-BiS quests (DGE2)
local SLOTS = { 1, 2, 3, 15, 5, 9, 10, 6, 7, 8, 11, 12, 13, 14, 16, 17, 18 }
local KEYS = { 11000, 12382, 18249, 13704, 12344, 16309, 17333, 22754, 12219, 12336, 12335, 12337, 276339 }
local QUESTS = {
  89001, 89013, 89228, 89015, 88807, 88821, 88917, 88884, 89037, 89038, 89053, 92065,
  93617, 97010, 7141, 8271, 8464, 4261, 7488, 7703, 7462, 7506, 95798,
  5149, 5152, 5153, 5154, 5210, 5181, 5206, 5941, 5721, 5942,
  5089, 5102, 5242, 4764, 4765, 5243,
  3702, 3701, 4341, 4342, 4361, 4362, 4363,
  2988, 2989, 2990, 2991, 2992, 2993, 2994,
  5543, 5544, 5742, 5781, 5845, 5846, 5848, 5861, 5862, 5944,
  5251, 5262, 5263, 5264, 5265,
  9052, 9051, 9053,
  4182, 4183, 4184, 4185, 4186, 4223, 4224, 4241, 4242, 4264, 4282, 4322, 6402, 6403, 6501, 6502,
  7848, 7487, 7761, 3801, 3802, 4742, 4743,
  5533, 5537, 5538, 5801, 5803, 5505,
  6804, 6805, 6821, 6822, 6823, 6824, 7486,
  9121, 9122, 9123
}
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
  local eq, seen, bags, kowned, qdone = {}, {}, {}, {}, {}
  for _, slot in ipairs(SLOTS) do
    local id = GetInventoryItemID("player", slot)
    if id then
      eq[#eq + 1] = slot .. ":" .. id
      seen[id] = (seen[id] or 0) + 1
    end
  end
  for b = 0, 4 do
    local n = (C_Container and C_Container.GetContainerNumSlots and C_Container.GetContainerNumSlots(b)) or (GetContainerNumSlots and GetContainerNumSlots(b)) or 0
    for s = 1, n do
      local id = (C_Container and C_Container.GetContainerItemID and C_Container.GetContainerItemID(b, s)) or (GetContainerItemID and GetContainerItemID(b, s))
      if id and (seen[id] or 0) < 2 then
        seen[id] = (seen[id] or 0) + 1
        bags[#bags + 1] = id
      end
    end
  end
  for _, kid in ipairs(KEYS) do
    if getItemCountSafe(kid) > 0 then kowned[#kowned + 1] = kid end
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
    "k=" .. table.concat(kowned, ","),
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
