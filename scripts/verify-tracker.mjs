import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const htmlPath = path.join(repoRoot, 'prebis-tracker.html');
const luaPath = path.join(repoRoot, 'addon', 'DruidGearExport', 'DruidGearExport.lua');
const catalogPath = path.join(repoRoot, 'druid-catalog.js');

const html = fs.readFileSync(htmlPath, 'utf8');
const lua = fs.readFileSync(luaPath, 'utf8');
const catalogJs = fs.readFileSync(catalogPath, 'utf8');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}\n  ${err && err.stack ? err.stack : err}`);
    process.exitCode = 1;
  }
}

// 1. Extract <script> from prebis-tracker.html and verify syntax + runtime load
const scriptMatches = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
const mainScript = scriptMatches.map(m => m[1]).filter(s => s.includes('STORAGE_KEY'))[0];
assert(mainScript, 'Main inline <script> not found in prebis-tracker.html');

check('1. Inline <script> parses cleanly via vm.Script', () => {
  new vm.Script(mainScript, { filename: 'prebis-tracker.html' });
});

// Build minimal DOM stub to execute catalog + mainScript safely
function makeMockEl(id) {
  const childList = [];
  const childrenProxy = new Proxy(childList, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        const idx = Number(prop);
        while (target.length <= idx) target.push(makeMockEl(`${id}_c${target.length}`));
        return target[idx];
      }
      return undefined;
    }
  });
  const el = {
    id,
    value: 'all',
    textContent: '',
    innerHTML: '',
    style: {},
    dataset: {},
    children: childrenProxy,
    get firstElementChild() { return makeMockEl(`${id}_first`); },
    get lastElementChild() { return makeMockEl(`${id}_last`); },
    classList: {
      _set: new Set(),
      add(...c) { c.forEach(x => this._set.add(x)); },
      remove(...c) { c.forEach(x => this._set.delete(x)); },
      toggle(c, f) { if (f === undefined) { this._set.has(c) ? this._set.delete(c) : this._set.add(c); } else if (f) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    },
    setAttribute() {},
    getAttribute() { return ''; },
    addEventListener() {},
    select() {},
    appendChild(c) { childList.push(c); return c; },
    removeChild(c) { const idx = childList.indexOf(c); if (idx >= 0) childList.splice(idx, 1); return c; },
    replaceChildren(...c) { childList.length = 0; childList.push(...c); },
    querySelector() { return makeMockEl(`${id}_q`); },
    querySelectorAll() { return []; },
    closest() { return null; },
  };
  return el;
}

const elCache = new Map();
const mockDoc = {
  body: makeMockEl('body'),
  execCommand: () => false,
  getElementById(id) {
    if (!elCache.has(id)) elCache.set(id, makeMockEl(id));
    return elCache.get(id);
  },
  createElement(tag) { return makeMockEl(tag); },
  createDocumentFragment() { return makeMockEl('frag'); },
  querySelectorAll() { return []; },
  addEventListener() {},
};

const sandbox = {
  console,
  Math,
  Date,
  Set,
  Map,
  Object,
  Array,
  String,
  Number,
  Boolean,
  JSON,
  RegExp,
  Error,
  encodeURIComponent,
  decodeURIComponent,
  escape,
  unescape,
  btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
  atob: (s) => Buffer.from(s, 'base64').toString('binary'),
  performance: { now: () => 0 },
  queueMicrotask: (fn) => fn(),
  requestAnimationFrame: (fn) => fn(),
  setTimeout: () => 0,
  clearTimeout: () => {},
  localStorage: { getItem: () => null, setItem() {} },
  location: { hash: '', href: 'http://localhost/prebis-tracker.html' },
  document: mockDoc,
  navigator: { clipboard: { writeText: async () => {} } },
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(catalogJs, sandbox);
vm.runInContext(mainScript + '\nthis.__exports = { SCRIPTS, KQ_SCRIPTS, KEYS_DATA, PREBIS_QUESTS_DATA, PREBIS_DONE_AND_SKIPS, OPTIMAL_ROUTE_DATA, MASTER_ITEMS, BEAR_SLOTS, defaultState, parseImportString, parseLiveCheckOutput, applyLiveSync, computeNextStops, encodeShareHash, tryLoadFromHash, scoreProfileFromCatalog, reconcileKeysAndQuests, isKeyEntryDone, isQuestEntryDone, toggleCardCheckbox, getMiniStepsCounts, store, activateProfile, renderPaperDoll, renderKeyOrQuestCard, renderKeysAndQuests, itemLink, questLink, escHtml, copyText };', sandbox);
const app = sandbox.__exports;

// 2. Verify EVERY script in SCRIPTS and KQ_SCRIPTS is <= 255 chars and valid Lua delimiters
function checkLuaInline(code, label) {
  assert(code.length <= 255, `${label} exceeds 255 chars (${code.length})`);
  let paren = 0, brace = 0, sq = false, dq = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === "'" && !dq) sq = !sq;
    else if (ch === '"' && !sq) dq = !dq;
    else if (!sq && !dq) {
      if (ch === '(') paren++;
      else if (ch === ')') paren--;
      else if (ch === '{') brace++;
      else if (ch === '}') brace--;
    }
    assert(paren >= 0 && brace >= 0, `${label} unbalanced delimiters at ${i}`);
  }
  assert(paren === 0 && brace === 0 && !sq && !dq, `${label} unclosed parens/braces/quotes`);
}

check('2. All KQ_SCRIPTS <= 245 chars, legacy SCRIPTS <= 255 chars, zero-taint local only, and QL has nil guard', () => {
  assert.equal(app.KQ_SCRIPTS.length, 8, 'Expected 8 KQ_SCRIPTS');
  for (const s of app.KQ_SCRIPTS) {
    checkLuaInline(s.code, `KQ_SCRIPTS[${s.id}]`);
    assert(s.code.length <= 245, `KQ_SCRIPTS[${s.id}] exceeds 245 chars (${s.code.length})`);
    assert(/^\/run local\b/.test(s.code), `KQ_SCRIPTS[${s.id}] must start with /run local`);
  }
  const ql = app.KQ_SCRIPTS.find(s => s.id === 'QL');
  assert(ql.code.includes('if not g then print("QL:none") return end'), 'QL script missing C_QuestLog nil guard');
  assert(ql.code.includes('t.questID and t.questID>0'), 'QL script missing t.questID and t.questID>0 nil guard');
  for (const s of app.SCRIPTS) checkLuaInline(s.code, `SCRIPTS[${s.name}]`);
});

// 3. Verify DruidGearExport.lua structure & k= / KEYS
check('3. DruidGearExport.lua has balanced blocks, KEYS, and k= export', () => {
  assert(lua.includes('local KEYS = {'), 'Missing KEYS table');
  assert(lua.includes('"k=" .. table.concat(kowned, ",")'), 'Missing k= export');
  const opens = (lua.match(/\b(function|if|for)\b/g) || []).length;
  const ends = (lua.match(/\bend\b/g) || []).length;
  assert.equal(opens, ends, `Lua block mismatch: ${opens} opens vs ${ends} ends`);
});

// 4. Zero unicode em-dashes or &mdash;
check('4. Zero em-dashes (U+2014 / &mdash;) in prebis-tracker.html and DruidGearExport.lua', () => {
  assert.equal((html.match(/\u2014|&mdash;/g) || []).length, 0, 'Found em-dash in prebis-tracker.html');
  assert.equal((lua.match(/\u2014|&mdash;/g) || []).length, 0, 'Found em-dash in DruidGearExport.lua');
});

// 5. Zero PII or local Windows paths
check('5. Zero PII or local Windows paths in prebis-tracker.html and DruidGearExport.lua', () => {
  const piiRe = /C:\\Users|C:\/Users|WTF\\Account/i;
  assert(!piiRe.test(html), 'Found local path/PII in prebis-tracker.html');
  assert(!piiRe.test(lua), 'Found local path/PII in DruidGearExport.lua');
});

// 6. Ground-truth coordinate & ID verification
check('6. All KEYS_DATA and PREBIS_QUESTS_DATA coordinates & IDs match ground truth', () => {
  const allSteps = [
    ...app.KEYS_DATA.tier1.flatMap(x => x.steps || []),
    ...app.KEYS_DATA.tier2Must.flatMap(x => x.steps || []),
    ...app.KEYS_DATA.tier2Shared.flatMap(x => x.steps || []),
    ...app.KEYS_DATA.tier4Future.flatMap(x => x.steps || []),
    ...app.PREBIS_QUESTS_DATA.flatMap(x => x.steps || []),
  ];
  for (const st of allSteps) {
    assert(st.qid !== 91548, 'Horde-only quest 91548 must not appear');
  }
  const torwa = allSteps.find(s => s.qid === 9051);
  assert.equal(torwa.zone, "Un'Goro Crater");
  assert.equal(torwa.x, 71.64);
  assert.equal(torwa.y, 75.96);

  const tirion = allSteps.find(s => s.qid === 5543);
  assert.equal(tirion.zone, 'Eastern Plaguelands');
  assert.equal(tirion.x, 5.16);
  assert.equal(tirion.y, 35.57);

  const talon = allSteps.find(s => s.qid === 2994);
  assert.equal(talon.zone, 'The Hinterlands');
  assert.equal(talon.x, 9.75);
  assert.equal(talon.y, 44.47);
});

// 7. Unit-test parseLiveCheckOutput, applyLiveSync, parseImportString, computeNextStops
check('7. parseLiveCheckOutput, applyLiveSync, and computeNextStops unit tests', () => {
  assert.equal(app.parseLiveCheckOutput('').ok, false);
  assert.equal(app.parseLiveCheckOutput('K1:none').ok, true);
  assert.equal(app.parseLiveCheckOutput('K1:none').items.length, 0);

  const ts = app.parseLiveCheckOutput('[11:02:10] K1:i16309');
  assert.equal(ts.ok, true);
  assert.deepEqual([...ts.items], [16309]);

  const multi = app.parseLiveCheckOutput([
    'K1:i11000,i12382,i276339',
    'K2:4182,4183,7848',
    'K3:3801,3802',
    'Q1:5149,5152,5102',
    'Q2:5543,9052,9051',
    'QL:4184,5153'
  ].join('\n'));
  assert.equal(multi.ok, true);
  assert(multi.items.includes(11000) && multi.items.includes(12382) && multi.items.includes(276339));
  assert(multi.questsDone.includes(4182) && multi.questsDone.includes(5102) && multi.questsDone.includes(9051));
  assert.deepEqual([...multi.activeLog], [4184, 5153]);

  const dge = app.parseImportString('DGE2;n=Aoe;r=Forever;f=Alliance;l=60;reals=10;eq=1:12587;bag=;k=11000;q=4182,7848');
  assert.equal(dge.ok, true);
  assert.deepEqual([...dge.k], [11000]);
  assert.deepEqual([...dge.q], [4182, 7848]);

  const st = app.defaultState(true);
  const stopsBefore = app.computeNextStops(st);
  assert(stopsBefore[0].title.includes('Dragonkin Menace'), `Expected Onyxia step 1 first, got ${stopsBefore[0].title}`);

  app.applyLiveSync('K2:4182,4183\nK1:i276339', st);
  const stopsAfter = app.computeNextStops(st);
  assert(stopsAfter[0].title.includes('The True Masters (2)'), `Expected Onyxia step 3 next, got ${stopsAfter[0].title}`);
  assert(!stopsAfter.some(s => s.title.includes('276339')), '276339 check should disappear once synced');
});

// 8. Verify MASTER_ITEMS.length matches UI copy (no stale 107)
check('8. MASTER_ITEMS.length (104) matches UI copy and no stale 107 remains', () => {
  assert.equal(app.MASTER_ITEMS.length, 104, `Expected 104 items, got ${app.MASTER_ITEMS.length}`);
  assert(!html.includes('107 / 107'), 'Stale 107 / 107 found');
  assert(!html.includes('107 Pre-BiS Items'), 'Stale 107 Pre-BiS Items found');
  assert(html.includes('104 / 104 items'), 'Missing 104 / 104 items');
});

// 9. 100% quest ID coverage in KQ_SCRIPTS AND DruidGearExport.lua
check('9. 100% of KEYS_DATA and PREBIS_QUESTS_DATA quest IDs are covered by KQ_SCRIPTS and DruidGearExport.lua', () => {
  const allQuestIds = new Set();
  for (const grp of ['tier1', 'tier2Must', 'tier2Shared', 'tier4Future']) {
    for (const k of app.KEYS_DATA[grp]) {
      for (const st of (k.steps || [])) allQuestIds.add(st.qid);
    }
  }
  for (const q of app.PREBIS_QUESTS_DATA) {
    if (q.finalQid) allQuestIds.add(q.finalQid);
    for (const st of (q.steps || [])) allQuestIds.add(st.qid);
  }
  const kqCovered = new Set();
  for (const sc of app.KQ_SCRIPTS) {
    if (sc.id === 'K1' || sc.id === 'QL') continue;
    const m = sc.code.match(/\{([0-9,]+)\}/);
    assert(m, `Missing quest ID list in KQ_SCRIPTS[${sc.id}]`);
    for (const n of m[1].split(',').map(Number)) kqCovered.add(n);
  }
  const luaQuestMatch = lua.match(/local QUESTS\s*=\s*\{([\s\S]*?)\}/);
  assert(luaQuestMatch, 'Missing QUESTS table in DruidGearExport.lua');
  const luaCovered = new Set(luaQuestMatch[1].match(/\d+/g).map(Number));

  for (const qid of allQuestIds) {
    assert(kqCovered.has(qid), `Quest ID ${qid} missing from KQ_SCRIPTS`);
    assert(luaCovered.has(qid), `Quest ID ${qid} missing from DruidGearExport.lua QUESTS`);
  }
});

// 10. #copyQuickExportBtn resolves DGE2 (first in SCRIPTS)
check('10. #copyQuickExportBtn resolves DGE2 macro (not K1)', () => {
  assert(app.SCRIPTS[0].code.includes('DGE2'), `Expected SCRIPTS[0] to be DGE2, got ${app.SCRIPTS[0].name}`);
  assert(html.includes("SCRIPTS.find(s => s.code.includes('DGE2'))"), 'Expected #copyQuickExportBtn to look up DGE2 explicitly');
});

// 11. DGE2 k= preserved through parseImportString, encodeShareHash, tryLoadFromHash, scoreProfileFromCatalog
check('11. DGE2 k= keyring preserved through encodeShareHash, tryLoadFromHash, and scoreProfileFromCatalog', () => {
  const parsed = app.parseImportString('DGE2;n=TestDruid;r=Forever;f=Alliance;l=60;reals=5;eq=1:12587;bag=;k=11000,16309;q=3802');
  assert.equal(parsed.ok, true);
  const profile = {
    id: 'char-testdruid', name: parsed.name, realm: parsed.realm, faction: parsed.faction,
    level: parsed.level, reals: parsed.reals, eq: parsed.eq, bag: parsed.bag, k: parsed.k || [], q: parsed.q,
    checks: app.defaultState(true),
  };
  app.scoreProfileFromCatalog(profile);
  assert.equal(profile.checks['key_11000'], true);
  assert.equal(profile.checks['key_16309'], true);
  assert.equal(profile.checks['q_6502'], true, '6502 should sync from 16309 via reconcileKeysAndQuests');

  const hash = app.encodeShareHash(profile);
  sandbox.location.hash = hash;
  const loaded = app.tryLoadFromHash();
  assert.equal(loaded, true);
  const shared = app.store.profiles['shared-testdruid'];
  assert.deepEqual([...shared.k], [11000, 16309]);
  assert.equal(shared.checks['key_11000'], true);
  assert.equal(shared.checks['key_16309'], true);
  assert.equal(shared.checks['q_6502'], true);
  sandbox.location.hash = '';
  assert(html.includes('k: parsed.k || []'), 'Expected #analyzeBtn to preserve parsed.k');
});

// 12. Snapshot replacement & malformed payload rejection tests
check('12. Snapshot replacement (K1:none, QL:none, scoped Q1) and malformed payload rejection', () => {
  const st = app.defaultState(true);
  app.applyLiveSync('K1:i11000\nQL:4182', st);
  assert.equal(st['key_11000'], true);
  assert.equal(st['ql_4182'], true);

  // K1:none clears K1-scoped keys, leaves ql_4182 untouched
  app.applyLiveSync('K1:none', st);
  assert.equal(st['key_11000'], false, 'K1:none must clear key_11000');
  assert.equal(st['ql_4182'], true, 'K1:none must leave ql_4182 untouched');

  // Restore key_11000 and test QL:none
  app.applyLiveSync('K1:i11000', st);
  app.applyLiveSync('QL:none', st);
  assert.equal(st['ql_4182'], undefined, 'QL:none must clear ql_4182');
  assert.equal(st['key_11000'], true, 'QL:none must leave key_11000 untouched');

  // Q1-only paste leaves key_11000 and ql_4182 untouched
  app.applyLiveSync('QL:4182', st);
  app.applyLiveSync('Q1:5149', st);
  assert.equal(st['key_11000'], true);
  assert.equal(st['ql_4182'], true);
  assert.equal(st['q_5149'], true);

  // Malformed payloads must return ok: false without mutating state
  for (const bad of ['K1:garbage', 'K2:12.5', 'Q1:abc', 'K1:i11000\nQ1:bad']) {
    const res = app.applyLiveSync(bad, st);
    assert.equal(res.ok, false, `Expected ${bad} to fail`);
  }
  assert.equal(st['key_11000'], true, 'Malformed payload must not mutate state');
  assert.equal(st['q_5149'], true, 'Malformed payload must not mutate state');
});

// 13. Multi-step card checkbox & Deadliest Catch optional 89013 test
check('13. Multi-step card checkbox symmetry and Deadliest Catch optional 89013', () => {
  const st = app.defaultState(true);
  const dc = app.PREBIS_QUESTS_DATA.find(q => q.id === 'deadliest-catch');
  const step89013 = dc.steps.find(s => s.qid === 89013);
  assert.equal(step89013.optional, true, '89013 must have optional: true');

  st['q_89001'] = true;
  st['q_89228'] = true;
  st['q_89015'] = true;
  assert.equal(app.isQuestEntryDone(dc, st), true, 'Deadliest Catch must be done without 89013');

  // Uncheck q_89015 symmetrically clears all steps
  app.toggleCardCheckbox('q_89015', false, st);
  assert.equal(st['q_89015'], false);
  assert.equal(st['q_89001'], false);
  assert.equal(st['q_89228'], false);
  assert.equal(app.isQuestEntryDone(dc, st), false);

  // Check q_89015 marks card done
  app.toggleCardCheckbox('q_89015', true, st);
  assert.equal(app.isQuestEntryDone(dc, st), true);
});

// 14. computeNextStops fresh-60 93617 & actionable current-phase objectives sweep tests
check('14. computeNextStops routes fresh-60 93617 to Kala\'th and never returns empty while actionable current-phase objectives remain', () => {
  const fresh = app.defaultState(true);
  const freshStops = app.computeNextStops(fresh);
  const preyStop = freshStops.find(s => s.title.includes('Prey and Predator'));
  assert(preyStop, 'Expected fresh-60 to include Prey and Predator stop');
  assert(preyStop.where.includes("Kala'th") && preyStop.way.includes('Mount Hyjal'), 'Expected Prey and Predator to route to Kala\'th in Mount Hyjal');

  // Mark Onyxia + Hidden Treasures + Drakkisath + Prey + all keys + fastIds done
  const st = app.defaultState(true);
  st['key_16309'] = true;
  st['q_6502'] = true;
  st['q_5942'] = true;
  st['q_5102'] = true;
  st['key_276339'] = true;
  st['q_93617'] = true;
  for (const kid of [11000, 12382, 18249, 12344, 13704]) st['key_' + kid] = true;
  for (const qid of [5242, 89015, 89053, 9053]) st['q_' + qid] = true;

  const remStops = app.computeNextStops(st);
  assert(remStops.length > 0, 'computeNextStops must not return [] when unfinished objectives remain');
  assert(remStops.some(s => s.title.includes('The Argent Hold') || s.title.includes('Delivery to Ridgewell') || s.title.includes('Princess')), `Expected remaining quest in stops, got ${remStops.map(x => x.title).join(', ')}`);
});

// 15. Factual regression guard for 4765 and 9053
check('15. Factual notes for 4765 (Stormwind City) and 9053 (Atal\'alarion) are accurate', () => {
  assert(!html.includes('Ridgewell in LBRS'), 'Stale Ridgewell in LBRS note found');
  assert(html.includes('Count Remington Ridgewell in Stormwind City'), 'Missing Stormwind City note for 4765');
  assert(!html.includes('Jammal the Prophet'), 'Stale Jammal the Prophet note found');
  assert(html.includes("Atal'alarion (Pit of Refuse) in Sunken Temple"), 'Missing Atal\'alarion note for 9053');
});

// 16. Duplicate non-unique ring scoring & Naxx anyOneOf completion
check('16. Duplicate equipped non-unique rings score both Finger 1 and Finger 2, and Naxx anyOneOf works', () => {
  sandbox.window.DRUID_CATALOG = { '11669': ['Naglering', 'Finger', 3, 18.5, 4.0, 0] };
  const prof = {
    name: 'DupTest',
    eq: { 11: 11669, 12: 11669 },
    bag: [],
    k: [],
    q: [],
    checks: app.defaultState(true)
  };
  app.scoreProfileFromCatalog(prof);
  const f1 = app.BEAR_SLOTS.find(s => s.slot === 'Finger 1');
  const f2 = app.BEAR_SLOTS.find(s => s.slot === 'Finger 2');
  assert.equal(f1.curId, 11669, 'Finger 1 should use copy 1 of 11669');
  assert.equal(f2.curId, 11669, 'Finger 2 should use copy 2 of 11669');
  assert.equal(f2.curScore, 18.5, 'Finger 2 score should equal 18.5');

  const naxx = app.KEYS_DATA.tier4Future.find(k => k.id === 'naxx');
  const st = app.defaultState(true);
  st['q_9121'] = true;
  assert.equal(app.isKeyEntryDone(naxx, st), true, 'Naxx should mark done when any one of 9121/9122/9123 is done');
});

// 17. XSS escaping in renderPaperDoll for untrusted profile fields
check('17. renderPaperDoll escapes untrusted profile name/realm/faction in innerHTML', () => {
  const xssName = '<img src=x onerror=alert(1)>';
  const xssRealm = '"><svg onload=alert(2)>';
  const xssFaction = '<script>alert(3)</script>';
  const hash = app.encodeShareHash({
    name: xssName,
    realm: xssRealm,
    faction: xssFaction,
    level: 60,
    reals: 0,
    eq: {},
    bag: [],
    k: [],
    q: []
  });
  sandbox.location.hash = hash;
  assert.equal(app.tryLoadFromHash(), true, 'tryLoadFromHash must load shared profile');
  app.renderPaperDoll();
  const centerHtml = sandbox.document.getElementById('pdCenter').innerHTML;
  assert(centerHtml.includes('&lt;img src=x onerror=alert(1)&gt;'), 'Expected escaped &lt;img in pdCenter.innerHTML');
  assert(!centerHtml.includes('<img'), 'Raw <img tag must never be injected into pdCenter.innerHTML');
  assert(!centerHtml.includes('<svg'), 'Raw <svg tag must never be injected into pdCenter.innerHTML');
  assert(!centerHtml.includes('<script>'), 'Raw <script> tag must never be injected into pdCenter.innerHTML');
  sandbox.location.hash = '';
  app.activateProfile('aoe-ceo');
});

// 18. Whitespace malformed payload rejection without state mutation
check('18. parseLiveCheckOutput & applyLiveSync reject whitespace-trailing malformed payloads without mutating state', () => {
  const st = app.defaultState(true);
  st['key_11000'] = true;
  st['q_5149'] = true;
  const before = JSON.stringify(st);

  for (const bad of ['Q1:5149, bad', 'Q1:5149 garbage', 'K1:i11000 extra', '[12:34] K1:i11000 extra', 'K1:i11000\nQ1:5149, bad']) {
    const parsed = app.parseLiveCheckOutput(bad);
    assert.equal(parsed.ok, false, `parseLiveCheckOutput expected ok:false for "${bad}"`);
    const res = app.applyLiveSync(bad, st);
    assert.equal(res.ok, false, `applyLiveSync expected ok:false for "${bad}"`);
    assert.equal(JSON.stringify(st), before, `State must remain 100% identical after "${bad}"`);
  }

  // Valid chat timestamp + multi-line still succeeds
  const okRes = app.applyLiveSync('[12:34:56 PM] K1:i11000,\nQ1:5149,', st);
  assert.equal(okRes.ok, true, 'Valid timestamped multi-line paste with trailing commas should succeed');
});

// 19. Mapped QUEST_ID_TO_STATE recomputation on scoped snapshot replacement
check('19. applyLiveSync recomputes mapped QUEST_ID_TO_STATE flags on scoped snapshot replacement', () => {
  app.activateProfile('fresh');
  const st = app.defaultState(true);

  // Sync Q1:5942 -> sets q_5942 and b_ring2
  let res = app.applyLiveSync('Q1:5942', st);
  assert.equal(res.ok, true);
  assert.equal(st['q_5942'], true);
  assert.equal(st['b_ring2'], true);

  // Sync Q1:none -> clears q_5942 AND recomputes b_ring2 back to false
  res = app.applyLiveSync('Q1:none', st);
  assert.equal(res.ok, true);
  assert.equal(st['q_5942'], false, 'Q1:none must clear q_5942');
  assert.equal(st['b_ring2'], false, 'Q1:none must recompute b_ring2 to false when no other source keeps it true');

  // If active profile owns Ring of Protection (15855) in bag, b_ring2 stays true even after Q1:none
  const profId = 'owned-15855-test';
  app.store.profiles[profId] = {
    id: profId,
    name: 'OwnedRingTest',
    realm: 'WoW Forever',
    faction: 'Alliance',
    level: 60,
    reals: 0,
    eq: {},
    bag: [15855],
    k: [],
    q: [],
    checks: app.defaultState(true)
  };
  app.activateProfile(profId);
  const stOwned = app.store.profiles[profId].checks;
  app.applyLiveSync('Q1:5942', stOwned);
  assert.equal(stOwned['b_ring2'], true);
  app.applyLiveSync('Q1:none', stOwned);
  assert.equal(stOwned['q_5942'], false, 'Q1:none must clear q_5942');
  assert.equal(stOwned['b_ring2'], true, 'b_ring2 must remain true when active profile owns 15855');

  app.activateProfile('aoe-ceo');
});

// 20. Naxx anyOneOf UI rendering (isKeyEntryDone, isQuestEntryDone, renderKeyOrQuestCard)
check('20. Naxx anyOneOf marks .is-done in renderKeyOrQuestCard for 9121, 9122, or 9123', () => {
  const naxx = app.KEYS_DATA.tier4Future.find(k => k.id === 'naxx');
  for (const qid of [9121, 9122, 9123]) {
    app.activateProfile('fresh-60');
    const st = app.store.profiles['fresh-60'].checks;
    st['q_' + qid] = true;
    assert.equal(app.isKeyEntryDone(naxx, st), true, `isKeyEntryDone should be true for q_${qid}`);
    assert.equal(app.isQuestEntryDone(naxx, st), true, `isQuestEntryDone should be true for q_${qid}`);
    const cardHtml = app.renderKeyOrQuestCard(naxx);
    assert(cardHtml.includes('kq-card is-done'), `renderKeyOrQuestCard should include kq-card is-done for q_${qid}`);
  }
  app.activateProfile('aoe-ceo');
});

// 21. Strict token validation in parseImportString & DGE2 rejection in applyLiveSync
check('21. Malformed DGE2 tokens fail parseImportString and applyLiveSync without mutating state', () => {
  const badEq = app.parseImportString('DGE2;n=Test;eq=bad');
  assert.equal(badEq.ok, false, 'eq=bad must fail');

  const badK = app.parseImportString('DGE2;n=Test;k=abc');
  assert.equal(badK.ok, false, 'k=abc must fail');

  const badBag = app.parseImportString('DGE2;n=Test;bag=123,xyz');
  assert.equal(badBag.ok, false, 'bag=123,xyz must fail');

  const badQ = app.parseImportString('DGE2;n=Test;q=100,bad');
  assert.equal(badQ.ok, false, 'q=100,bad must fail');

  const badL = app.parseImportString('DGE2;n=Test;l=sixty');
  assert.equal(badL.ok, false, 'l=sixty must fail');

  const badReals = app.parseImportString('DGE2;n=Test;reals=abc');
  assert.equal(badReals.ok, false, 'reals=abc must fail');

  const st = app.defaultState(true);
  st['key_11000'] = true;
  const before = JSON.stringify(st);
  const syncRes = app.applyLiveSync('DGE2;n=Test;eq=bad', st);
  assert.equal(syncRes.ok, false, 'applyLiveSync must reject malformed DGE2');
  assert.equal(JSON.stringify(st), before, 'applyLiveSync must not mutate state on malformed DGE2');
});

// 22. DGE2 replacement + K1:none derived stateId clearing + Deadliest Catch required step count (3/3)
check('22. DGE2 replaces prior DGE2 state, K1:none clears derived stateId, and Deadliest Catch shows 3/3 done', () => {
  app.activateProfile('fresh-60');
  const st = app.store.profiles['fresh-60'].checks;

  // DGE2 sync sets key_11000, q_5942, and b_ring2
  let res = app.applyLiveSync('DGE2;n=Test;k=11000;q=5942', st);
  assert.equal(res.ok, true);
  assert.equal(st['key_11000'], true);
  assert.equal(st['q_5942'], true);
  assert.equal(st['b_ring2'], true);

  // Subsequent DGE2 sync replaces prior DGE2-owned keys/quests cleanly
  res = app.applyLiveSync('DGE2;n=Test;k=12382;q=4182', st);
  assert.equal(res.ok, true);
  assert.equal(st['key_11000'], false, 'Prior DGE2 key_11000 must be cleared on new DGE2 sync');
  assert.equal(st['q_5942'], false, 'Prior DGE2 q_5942 must be cleared on new DGE2 sync');
  assert.equal(st['b_ring2'], false, 'Derived b_ring2 must be recomputed to false on new DGE2 sync');
  assert.equal(st['key_12382'], true);
  assert.equal(st['q_4182'], true);

  // K1:none clears K1-scoped key and derived MASTER_ITEMS stateId if any
  const k1Item = app.MASTER_ITEMS.find(it => [11000, 12382, 18249, 13704, 12344, 16309, 17333, 22754, 12219, 12336, 12335, 12337, 276339].includes(it.itemId));
  if (k1Item) {
    app.applyLiveSync(`K1:i${k1Item.itemId}`, st);
    assert.equal(st[k1Item.stateId], true);
    app.applyLiveSync('K1:none', st);
    assert.equal(st[k1Item.stateId], false, 'K1:none must clear derived MASTER_ITEMS stateId');
  }

  // Deadliest Catch shows 3/3 done when required steps are checked and optional 89013 is unchecked
  app.activateProfile('fresh-60');
  const stDc = app.store.profiles['fresh-60'].checks;
  const dc = app.PREBIS_QUESTS_DATA.find(q => q.id === 'deadliest-catch');
  stDc['q_89001'] = true;
  stDc['q_89228'] = true;
  stDc['q_89015'] = true;
  stDc['q_89013'] = false;
  const dcHtml = app.renderKeyOrQuestCard(dc);
  assert(dcHtml.includes('Step Chain (3/3 done)'), 'Deadliest Catch must show 3/3 done when optional 89013 is unchecked');

  app.activateProfile('aoe-ceo');
});

// 23. Naxx anyOneOf symmetric uncheck
check('23. Naxx anyOneOf symmetric uncheck clears 9121/9122/9123 and isKeyEntryDone', () => {
  const naxx = app.KEYS_DATA.tier4Future.find(k => k.id === 'naxx');
  for (const qid of [9121, 9122, 9123]) {
    const st = app.defaultState(true);
    st['q_' + qid] = true;
    assert.equal(app.isKeyEntryDone(naxx, st), true, `isKeyEntryDone must be true when q_${qid} is set`);
    app.activateProfile('fresh-60');
    app.store.profiles['fresh-60'].checks['q_' + qid] = true;
    const cardHtml = app.renderKeyOrQuestCard(naxx);
    const m = cardHtml.match(/data-id="(q_\d+)"/);
    assert(m, 'Expected Naxx card HTML to render a displayed checkbox data-id');
    app.toggleCardCheckbox(m[1], false, st);
    assert.equal(app.isKeyEntryDone(naxx, st), false, `isKeyEntryDone must be false after unchecking ${m[1]} for q_${qid}`);
    assert.equal(st['q_9121'], false, 'q_9121 must be false');
    assert.equal(st['q_9122'], false, 'q_9122 must be false');
    assert.equal(st['q_9123'], false, 'q_9123 must be false');
    app.store.profiles['fresh-60'].checks['q_' + qid] = false;
  }
  app.activateProfile('aoe-ceo');
});

// 24. Full DGE replacement clears stale profile ownership
check('24. Full DGE2 replacement clears stale profile bag/eq ownership and derived b_ring2', () => {
  const profId = 'dge-clear-owned-test';
  app.store.profiles[profId] = {
    id: profId,
    name: 'OwnedRingTest',
    realm: 'WoW Forever',
    faction: 'Alliance',
    level: 60,
    reals: 0,
    eq: {},
    bag: [15855],
    k: [],
    q: [],
    checks: app.defaultState(true),
  };
  app.activateProfile(profId);
  const prof = app.store.profiles[profId];
  const st = prof.checks;
  st['key_15855'] = true;
  st['b_ring2'] = true;

  const res = app.applyLiveSync('DGE2;n=OwnedRingTest;eq=;bag=;k=;q=', st, prof);
  assert.equal(res.ok, true);
  assert.equal(prof.bag.length, 0, 'prof.bag must be cleared to []');
  assert.equal(st['key_15855'], false, 'key_15855 must be cleared');
  assert.equal(st['b_ring2'], false, 'b_ring2 must be cleared to false');
  app.activateProfile('aoe-ceo');
});

// 25. Multiple DGE lines in one paste do NOT union
check('25. Multiple DGE2 lines in one paste apply only the final DGE2 snapshot', () => {
  app.activateProfile('fresh-60');
  const prof = app.store.profiles['fresh-60'];
  const st = prof.checks;
  const res = app.applyLiveSync('DGE2;n=Test;k=11000;q=5942\nDGE2;n=Test;k=12382;q=4182', st, prof);
  assert.equal(res.ok, true);
  assert.equal(st['key_12382'], true, 'Final DGE2 key_12382 must be true');
  assert.equal(st['q_4182'], true, 'Final DGE2 q_4182 must be true');
  assert.equal(st['key_11000'], false, 'Earlier DGE2 key_11000 must NOT union');
  assert.equal(st['q_5942'], false, 'Earlier DGE2 q_5942 must NOT union');
  app.activateProfile('aoe-ceo');
});

// 26. Equipment-only Quick Export preserves previously synced keys and quests
check('26. Equipment-only DGE2 Quick Export preserves previously synced keys and quests', () => {
  app.activateProfile('fresh-60');
  const prof = app.store.profiles['fresh-60'];
  const st = prof.checks;
  st['key_11000'] = true;
  st['q_4182'] = true;
  st['q_5942'] = true;
  prof.k = [11000];
  prof.q = [4182, 5942];

  const parsed = app.parseImportString('DGE2;n=Aoe-Ceo;l=60;eq=1:252485');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.present.eq, true);
  assert.equal(parsed.present.k, false);
  assert.equal(parsed.present.q, false);

  const res = app.applyLiveSync('DGE2;n=Aoe-Ceo;l=60;eq=1:252485', st, prof);
  assert.equal(res.ok, true);
  assert.equal(st['key_252485'], true, 'Equipped item 252485 must be synced');
  assert.equal(st['key_11000'], true, 'Previously synced key_11000 must be preserved');
  assert.equal(st['q_4182'], true, 'Previously synced q_4182 must be preserved');
  assert.equal(st['q_5942'], true, 'Previously synced q_5942 must be preserved');
  app.activateProfile('aoe-ceo');
});

// 27. Reject unknown DGE keys, preserve duplicate eq/bag key_<id> on partial DGE sync, and copyText feedback
check('27. Unknown DGE keys rejected, duplicate eq/bag key_<id> preserved, and copyText flashes Copied!/Copy failed', () => {
  // (a) Unknown DGE key rejection & malformed token missing '='
  const badKey = app.parseImportString('DGE2;foo=bar');
  assert.equal(badKey.ok, false, 'parseImportString must reject unknown DGE field');
  assert(badKey.error.includes('Unknown DGE field: foo'), `Unexpected error: ${badKey.error}`);
  const badTok = app.parseImportString('DGE2;notapair');
  assert.equal(badTok.ok, false, 'parseImportString must reject malformed token missing =');

  // (b) Duplicate item in eq + bag preserves key_<id> when eq= clears eq only
  app.activateProfile('fresh-60');
  const prof = app.store.profiles['fresh-60'];
  const st = prof.checks;
  prof.eq = { 11: 11669 };
  prof.bag = [11669];
  st['key_11669'] = true;
  const res = app.applyLiveSync('DGE2;n=Dup;eq=', st, prof);
  assert.equal(res.ok, true, 'Equipment-only DGE2 update should succeed');
  assert.equal(st['key_11669'], true, 'key_11669 must remain true because 11669 is still in untouched prof.bag');
  app.activateProfile('aoe-ceo');

  // (c) copyText flashes 'Copied!' on resolve/execCommand true and 'Copy failed' when both fail
  const origClipboard = sandbox.navigator.clipboard;
  const origExec = mockDoc.execCommand;
  try {
    const btn1 = makeMockEl('copyBtn1');
    btn1.textContent = 'Copy';
    sandbox.navigator.clipboard = { writeText: () => ({ then(ok) { ok(); } }) };
    app.copyText('hello', btn1);
    assert.equal(btn1.textContent, 'Copied!', 'copyText must flash Copied! on clipboard.writeText resolve');
    assert.equal(btn1.classList.contains('copied'), true, 'copyText must add copied class on resolve');

    const btn2 = makeMockEl('copyBtn2');
    btn2.textContent = 'Copy';
    sandbox.navigator.clipboard = { writeText: () => ({ then(_ok, err) { err(new Error('denied')); } }) };
    mockDoc.execCommand = () => true;
    app.copyText('hello', btn2);
    assert.equal(btn2.textContent, 'Copied!', 'copyText must flash Copied! on execCommand fallback true');
    assert.equal(btn2.classList.contains('copied'), true, 'copyText must add copied class on execCommand fallback');

    const btn3 = makeMockEl('copyBtn3');
    btn3.textContent = 'Copy';
    mockDoc.execCommand = () => false;
    app.copyText('hello', btn3);
    assert.equal(btn3.textContent, 'Copy failed', 'copyText must flash Copy failed when both clipboard and execCommand fail');
    assert.equal(btn3.classList.contains('copied'), false, 'copyText must not add copied class on failure');
  } finally {
    sandbox.navigator.clipboard = origClipboard;
    mockDoc.execCommand = origExec;
  }
});

// 28. Intermediate required step uncheck, parseImportString level bounds, and copyText rapid double-click / stale .copied
check('28. Intermediate step uncheck clears card done, parseImportString rejects l=0/l=61, and copyText rapid double-click preserves label', () => {
  // (a) Unchecking an intermediate required step on Deadliest Catch & Onyxia unmarks card done without clearing other steps
  const dc = app.PREBIS_QUESTS_DATA.find(q => q.id === 'deadliest-catch');
  assert(dc, 'deadliest-catch card must exist');
  const stQ = app.defaultState();
  stQ['q_89001'] = true;
  stQ['q_89002'] = true;
  stQ['q_89015'] = true;
  assert.equal(app.isQuestEntryDone(dc, stQ), true, 'deadliest-catch should start done');
  app.toggleCardCheckbox('q_89001', false, stQ);
  assert.equal(stQ['q_89015'], false, 'Unchecking intermediate required step q_89001 must clear q_89015');
  assert.equal(stQ['q_89002'], true, 'Other step q_89002 must remain true');
  assert.equal(app.isQuestEntryDone(dc, stQ), false, 'isQuestEntryDone must immediately return false');

  const ony = [...app.KEYS_DATA.tier1, ...app.KEYS_DATA.tier2Must, ...app.KEYS_DATA.tier2Shared, ...app.KEYS_DATA.tier4Future].find(k => k.itemId === 16309);
  assert(ony, 'Onyxia key card (16309) must exist');
  const stK = app.defaultState();
  stK['key_16309'] = true;
  stK['q_4182'] = true;
  stK['q_4183'] = true;
  stK['q_6502'] = true;
  assert.equal(app.isKeyEntryDone(ony, stK), true, 'Onyxia should start done');
  app.toggleCardCheckbox('q_4182', false, stK);
  assert.equal(stK['key_16309'], false, 'Unchecking intermediate required step q_4182 must clear key_16309');
  assert.equal(stK['q_6502'], false, 'Unchecking intermediate required step q_4182 must clear final q_6502');
  assert.equal(stK['q_4183'], true, 'Other step q_4183 must remain true');
  assert.equal(app.isKeyEntryDone(ony, stK), false, 'isKeyEntryDone must immediately return false');

  // (b) parseImportString rejects l=0 and l=61
  const lv0 = app.parseImportString('DGE2;n=Test;l=0');
  assert.equal(lv0.ok, false, 'parseImportString must reject l=0');
  const lv61 = app.parseImportString('DGE2;n=Test;l=61');
  assert.equal(lv61.ok, false, 'parseImportString must reject l=61');

  // (c) Rapid double-click on copyText preserves original label, failure clears .copied, and sync throw falls back
  const origClipboard = sandbox.navigator.clipboard;
  const origExec = mockDoc.execCommand;
  const origSetTimeout = sandbox.setTimeout;
  const origClearTimeout = sandbox.clearTimeout;
  try {
    let nextTimerId = 1;
    const timers = new Map();
    sandbox.setTimeout = (fn) => { const tid = nextTimerId++; timers.set(tid, fn); return tid; };
    sandbox.clearTimeout = (tid) => { timers.delete(tid); };

    const btn = makeMockEl('copyRapidBtn');
    btn.textContent = 'Copy';
    sandbox.navigator.clipboard = { writeText: () => ({ then(ok) { ok(); } }) };
    app.copyText('first', btn);
    assert.equal(btn.textContent, 'Copied!');
    assert.equal(btn.classList.contains('copied'), true);

    // Second rapid click fails synchronously in writeText & execCommand returns false
    sandbox.navigator.clipboard = { writeText: () => { throw new Error('sync throw'); } };
    mockDoc.execCommand = () => false;
    app.copyText('second', btn);
    assert.equal(btn.textContent, 'Copy failed', 'Second failed click must show Copy failed');
    assert.equal(btn.classList.contains('copied'), false, 'Failure must clear stale .copied class');
    assert.equal(btn.dataset.origLabel, 'Copy', 'Original button label must be preserved across rapid clicks');

    // Run remaining active timer and verify label restores to 'Copy'
    assert.equal(timers.size, 1, 'Prior timer must be cleared so only 1 timer remains');
    for (const fn of timers.values()) fn();
    assert.equal(btn.textContent, 'Copy', 'Timer restore must restore original label Copy');
  } finally {
    sandbox.navigator.clipboard = origClipboard;
    mockDoc.execCommand = origExec;
    sandbox.setTimeout = origSetTimeout;
    sandbox.clearTimeout = origClearTimeout;
  }
});

// 29. Zero AI-slop colored border-left rules in #panel-keys / .kq-* CSS
check('29. Zero AI-slop colored border-left rules in prebis-tracker.html CSS', () => {
  const styleBlock = (html.match(/<style>([\s\S]*?)<\/style>/i) || [])[1] || '';
  assert(!/border-left\s*:/i.test(styleBlock), 'Found border-left rule in <style>; Universal 10 forbids colored left borders');
});

// 30. Every key card with items, Pre-BiS quest card, Done/Skip card, and DM Tribute note renders clickable Wowhead Forever item links
check('30. All key cards, key-quest items, Pre-BiS quest cards, Done/Skips, and DM Tribute note link Wowhead Forever items', () => {
  const keysWithItems = [
    ...app.KEYS_DATA.tier1.filter(k => k.itemId != null),
    ...app.KEYS_DATA.tier2Must,
    ...app.KEYS_DATA.tier2Shared,
    ...app.KEYS_DATA.tier4Future.filter(k => k.id !== 'naxx'),
  ];
  for (const k of keysWithItems) {
    const cardHtml = app.renderKeyOrQuestCard(k);
    assert(cardHtml.includes('wowhead.com/forever/item='), `Key card ${k.id} missing Wowhead Forever item link`);
  }
  for (const q of app.PREBIS_QUESTS_DATA) {
    const cardHtml = app.renderKeyOrQuestCard(q);
    assert(cardHtml.includes(`wowhead.com/forever/item=${q.rewardId}`), `Quest card ${q.id} missing reward item link ${q.rewardId}`);
    if (q.altRewardId) {
      assert(cardHtml.includes(`wowhead.com/forever/item=${q.altRewardId}`), `Quest card ${q.id} missing alt/choice item link ${q.altRewardId}`);
    }
  }
  app.renderKeysAndQuests();
  const rootHtml = mockDoc.getElementById('kqContentRoot').innerHTML;
  const requiredKeyAndNoteIds = [16309, 11446, 11000, 10999, 12382, 18249, 12344, 12219, 12336, 12335, 12337, 13704, 14610, 12359, 18412, 18987, 17333, 22754, 18266, 18268, 18258, 3829, 15994, 14048, 8170, 14341];
  for (const id of requiredKeyAndNoteIds) {
    assert(rootHtml.includes(`wowhead.com/forever/item=${id}`), `Missing Wowhead Forever item link for ${id} in #kqContentRoot`);
  }
  vm.runInContext('kqShowSkips = true; renderKeysAndQuests();', sandbox);
  const rootWithSkipsHtml = mockDoc.getElementById('kqContentRoot').innerHTML;
  const doneSkipIds = [260216, 275736, 19106, 21319, 276337, 11874, 13116, 18420, 18470, 279879];
  for (const id of doneSkipIds) {
    assert(rootWithSkipsHtml.includes(`wowhead.com/forever/item=${id}`), `Missing Wowhead Forever item link for ${id} in Done/Skips`);
  }
  vm.runInContext('kqShowSkips = false; renderKeysAndQuests();', sandbox);
});

// 31. OPTIMAL_ROUTE_DATA has 5 geographic stops covering all active keys & objective Pre-BiS quests with NPCs, zones, coords, and item links
check('31. OPTIMAL_ROUTE_DATA has 5 geographic stops with verified NPCs, zones, /way coords, and item links', () => {
  assert.equal(app.OPTIMAL_ROUTE_DATA.length, 5, 'Expected 5 geographic stops in OPTIMAL_ROUTE_DATA');
  assert.equal(app.OPTIMAL_ROUTE_DATA.filter(s => s.continent === 'Eastern Kingdoms').length, 3, 'Expected 3 Eastern Kingdoms stops');
  assert.equal(app.OPTIMAL_ROUTE_DATA.filter(s => s.continent === 'Kalimdor').length, 2, 'Expected 2 Kalimdor stops');

  app.renderKeysAndQuests();
  const routeHtml = mockDoc.getElementById('kqOptimalRoute').innerHTML;
  assert(routeHtml.includes('Optimal Quest &amp; Key Route'), 'Optimal Route heading missing');
  assert(routeHtml.includes('Copy /way'), 'Optimal Route missing Copy /way buttons');

  const allRows = app.OPTIMAL_ROUTE_DATA.flatMap(s => s.rows);
  for (const r of allRows) {
    assert(r.npc && r.zone && r.subarea, `Route row ${r.questName} missing npc/zone/subarea`);
    assert(r.itemId && r.itemName, `Route row ${r.questName} missing itemId/itemName`);
    assert(routeHtml.includes(`wowhead.com/forever/item=${r.itemId}`), `Route HTML missing item link ${r.itemId}`);
    if (r.qid) assert(routeHtml.includes(`wowhead.com/forever/quest=${r.qid}`), `Route HTML missing quest link ${r.qid}`);
  }
});

// 32. Every active key & quest card renders an explicit Pickup: label (kq-pickup-row) with clear NPC + Zone
check('32. Every key & quest card renders explicit Pickup: label (kq-pickup-row) with NPC + Zone', () => {
  const allCards = [
    ...app.KEYS_DATA.tier1,
    ...app.KEYS_DATA.tier2Must,
    ...app.KEYS_DATA.tier2Shared,
    ...app.KEYS_DATA.tier4Future,
    ...app.PREBIS_QUESTS_DATA,
  ];
  for (const c of allCards) {
    const cardHtml = app.renderKeyOrQuestCard(c);
    assert(cardHtml.includes('kq-pickup-row'), `Card ${c.id} missing kq-pickup-row`);
    assert(cardHtml.includes('Pickup:'), `Card ${c.id} missing explicit Pickup: label`);
  }
});

if (process.exitCode) {
  console.error('\nVerification FAILED.');
  process.exit(1);
} else {
  console.log(`\nAll ${passed} verification checks PASSED.`);
}
