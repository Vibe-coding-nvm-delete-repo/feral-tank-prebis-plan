import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const repoDir = 'C:/Users/chris/.gemini/antigravity/scratch/feral-tank-prebis-plan';
const itemsPath = 'C:/dev/wow-forever-druid/data/items.json';
const htmlPath = path.join(repoDir, 'prebis-tracker.html');
const outPath = path.join(repoDir, 'druid-catalog.js');

const rawItems = JSON.parse(fs.readFileSync(itemsPath, 'utf8'));
const html = fs.readFileSync(htmlPath, 'utf8');

// Extract verified scores from prebis-tracker.html so they never drift
const scriptMatch = html.match(/<script>\s*'use strict';([\s\S]*?)<\/script>\s*<\/body>/);
if (!scriptMatch) throw new Error('Could not parse prebis-tracker.html script');
const cutIdx = scriptMatch[1].indexOf('// STATE MANAGEMENT');
const ctx = {
  window: {},
  document: { getElementById: () => null, querySelectorAll: () => [] },
  localStorage: { getItem: () => null, setItem: () => {} },
};
vm.createContext(ctx);
vm.runInContext(
  scriptMatch[1].slice(0, cutIdx) + '\nthis.__OUT = { MASTER_ITEMS, ICONS };',
  ctx
);
const { MASTER_ITEMS, ICONS } = ctx.__OUT;

const qualMap = { Poor: 0, Common: 1, Uncommon: 2, Rare: 3, Epic: 4, Legendary: 5 };
const num = v => (v === '' || v === null || v === undefined ? 0 : Number(v) || 0);
const r1 = v => Math.round(v * 10) / 10;

// Calibrated WoW Forever 1.60.1 scoring formulas
function scoreBear(it) {
  const dps = num(it['Weapon DPS']);
  const ap = num(it['Attack power']) + num(it['Feral attack power']);
  return r1(
    num(it['Stamina']) * 1.0 +
    num(it['Defense rating']) * 2.04 +
    num(it['Dodge rating']) * 0.89 +
    num(it['Agility']) * 0.59 +
    num(it['Strength']) * 0.35 +
    ap * 0.15 +
    (num(it['Armor']) + num(it['Bonus armor'])) * 0.14 +
    (num(it['Hit rating (melee)']) || num(it['Hit rating'])) * 0.23 +
    num(it['Expertise rating']) * 0.5 +
    dps * 2.1
  );
}

function scoreCat(it) {
  const dps = num(it['Weapon DPS']);
  const ap = num(it['Attack power']) + num(it['Feral attack power']);
  return r1(
    num(it['Strength']) * 1.0 +
    num(it['Agility']) * 0.95 +
    (num(it['Hit rating (melee)']) || num(it['Hit rating'])) * 0.75 +
    (num(it['Crit rating (melee)']) || num(it['Crit rating'])) * 0.64 +
    num(it['Expertise rating']) * 0.8 +
    num(it['Haste rating']) * 0.7 +
    ap * 0.41 +
    dps * 4.2
  );
}

function scoreResto(it) {
  return r1(
    num(it['Healing']) * 1.0 +
    num(it['Intellect']) * 0.75 +
    num(it['Spirit']) * 0.6 +
    num(it['Spell power']) * 0.35
  );
}

const catalog = {};
for (const it of rawItems) {
  const id = String(it['Item ID']);
  if (!id || it['Test item'] === 'yes') continue;
  const q = qualMap[it.Quality] ?? 1;
  catalog[id] = [
    it.Name || '',
    it.Slot || '',
    q,
    scoreBear(it),
    scoreCat(it),
    scoreResto(it),
  ];
}

// Overlay exact verified scores from MASTER_ITEMS and RESTO/BEAR/CAT_SLOTS
for (const m of MASTER_ITEMS) {
  const id = String(m.itemId);
  const prev = catalog[id] || [m.name, m.slot, ICONS[id]?.q ?? m.quality ?? 3, 0, 0, 0];
  catalog[id] = [
    m.name || prev[0],
    m.slot || prev[1],
    ICONS[id]?.q ?? prev[2],
    m.uses.bear ? r1(m.uses.bear.score) : prev[3],
    m.uses.cat ? r1(m.uses.cat.score) : prev[4],
    m.uses.resto ? r1(m.uses.resto.score) : prev[5],
  ];
}
if (!catalog['22327']) catalog['22327'] = ['Amulet of the Redeemed', 'Neck', 3, 0, 0, 27.3];
if (!catalog['16714']) catalog['16714'] = ['Wildheart Bracers', 'Wrist', 3, 0, 0, 20.3];
if (!catalog['16706']) catalog['16706'] = ['Wildheart Vest', 'Chest', 3, 0, 0, 38.0];

const out = `// Auto-generated WoW Forever 1.60.1 Druid Item Catalog (${Object.keys(catalog).length} items)\nwindow.DRUID_CATALOG = ${JSON.stringify(catalog)};\n`;
fs.writeFileSync(outPath, out, 'utf8');
console.log(`Wrote ${Object.keys(catalog).length} items to ${outPath} (${(Buffer.byteLength(out) / 1024).toFixed(1)} KB)`);
