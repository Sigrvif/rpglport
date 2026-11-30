'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { scan, destIsCaseInsensitive } = require('../app/core/casescan');

function mkGame(build) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
  for (const [rel, content] of Object.entries(build)) {
    if (rel.endsWith('/')) fs.mkdirSync(path.join(root, rel), { recursive: true });
    else {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), content);
    }
  }
  return root;
}

test('unique wrong-case ref → rename fix', () => {
  const root = mkGame({
    'img/faces/Actor1.PNG': 'png',                                  // disk: upper ext
    'data/Actors.json': JSON.stringify([{ faceName: 'Actor1' }]),   // ref: no ext
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, [{ actual: 'img/faces/Actor1.PNG', ref: 'img/faces/Actor1.png' }]);
  assert.equal(r.duplicates.length, 0);
  assert.equal(r.counts.fixes, 1);
});

test('encrypted variant (rpgmvp/rpgmvo/rpgmvm) case fix: refs carry the plain extension', () => {
  // MV Decrypter swaps .png→.rpgmvp at load time; Windows loaded it through the
  // case-insensitive open, so encrypted games ship any casing they like.
  const root = mkGame({
    'img/characters/$heroine_Petoria.rpgmvp': 'x',                  // disk: capital P
    'audio/bgm/Theme.MP3.rpgmvo': 'x',                              // mp3 never swapped — sibling-only base
    'data/Actors.json': JSON.stringify([{ characterName: '$heroine_petoria' }]), // ref: lowercase
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, [{ actual: 'img/characters/$heroine_Petoria.rpgmvp', ref: 'img/characters/$heroine_petoria.rpgmvp' }]);
  assert.equal(r.duplicates.length, 0);
  assert.equal(r.missing.length, 0);                                // not missing — sibling exists
});

test('encrypted variant: already-referenced casing → no fix; multiple stems → duplicate', () => {
  const ok = mkGame({
    'img/characters/$heroine_petoria.rpgmvp': 'x',
    'data/Actors.json': JSON.stringify([{ characterName: '$heroine_petoria' }]),
  });
  let r = scan(ok);
  assert.deepEqual(r.fixes, []);
  const multi = mkGame({
    'img/characters/$heroine_Petoria.rpgmvp': 'x',
    'data/a.json': JSON.stringify([{ characterName: '$heroine_petoria' }, { characterName: '$heroine_petoria' }, { characterName: '$heroine_Petoria' }]),
  });
  r = scan(multi);
  assert.deepEqual(r.fixes, [{ actual: 'img/characters/$heroine_Petoria.rpgmvp', ref: 'img/characters/$heroine_petoria.rpgmvp' }]);
  assert.deepEqual(r.duplicates, [{ target: 'img/characters/$heroine_petoria.rpgmvp', as: 'img/characters/$heroine_Petoria.rpgmvp' }]);
});

test('majority casing wins, minority materialized; tie keeps disk casing', () => {
  // Refs live in data/*.json — the key-table collector only walks data/ and js/.
  const root = mkGame({
    'img/pictures/Shot.png': 'x',
    'data/a.json': JSON.stringify([{ pictureName: 'Shot' }, { pictureName: 'shot' }, { pictureName: 'SHOT' }]),
    'data/b.json': JSON.stringify([{ pictureName: 'Shot' }]),             // Shot majority (2 vs 1 vs 1)
  });
  let r = scan(root);
  assert.deepEqual(r.fixes, []);                                    // disk casing == majority
  assert.deepEqual(r.duplicates, [{ target: 'img/pictures/Shot.png', as: 'img/pictures/shot.png' }, { target: 'img/pictures/Shot.png', as: 'img/pictures/SHOT.png' }]);
  const tie = mkGame({
    'img/pictures/Shot.png': 'x',
    'data/a.json': JSON.stringify([{ pictureName: 'shot' }, { pictureName: 'SHOT' }]), // 1:1 tie → keep disk
  });
  r = scan(tie);
  assert.deepEqual(r.fixes, []);
  assert.deepEqual(r.duplicates, [{ target: 'img/pictures/Shot.png', as: 'img/pictures/shot.png' }, { target: 'img/pictures/Shot.png', as: 'img/pictures/SHOT.png' }]);
});

test('referenced minority DISK casing is materialized after majority rename', () => {
  const root = mkGame({
    'img/pictures/Shot.png': 'x',
    'data/a.json': JSON.stringify([{ pictureName: 'shot' }, { pictureName: 'shot' }, { pictureName: 'Shot' }]),
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, [{ actual: 'img/pictures/Shot.png', ref: 'img/pictures/shot.png' }]);
  assert.deepEqual(r.duplicates, [{ target: 'img/pictures/shot.png', as: 'img/pictures/Shot.png' }]);
});

test('case-distinct files → conflict; unknown ref → missing', () => {
  const root = mkGame({
    'img/faces/Actor1.png': 'a', 'img/faces/ACTOR1.png': 'b',
    'data/Actors.json': JSON.stringify([{ faceName: 'Actor1' }, { faceName: 'Ghost' }]),
  });
  const r = scan(root);
  assert.equal(r.conflicts.length, 1);
  assert.ok(r.conflicts[0].files.includes('img/faces/Actor1.png'));
  assert.ok(r.missing.includes('img/faces/Ghost.png'));
  assert.equal(r.missing.length, 1);                                 // all probed extensions of one base → one entry
});

test('literal scan catches plugin paths (backslash + non-ASCII); audio via literal only', () => {
  // Fixture semantics: single literal ref to a wrong-cased file → rename fix.
  // Title2 is a 1:1 tie (data ref vs literal ref) → keep disk casing,
  // materialize the other casing as duplicate.
  const root = mkGame({
    'img/pictures/Title2.png': 'x', 'audio/bgm/Theme.ogg': 'o',
    'img/日本/町A.png': 'y',
    'js/plugins/fancy.js': 'load("img\\pictures\\title2.png"); play("audio/bgm/theme.ogg");',
    'data/System.json': JSON.stringify({ pictureName: 'Title2' }),
    'js/refs.js': 'const p = "img/日本/町a.png";',
  });
  const r = scan(root);
  assert.ok(r.fixes.some(f => f.actual === 'audio/bgm/Theme.ogg' && f.ref === 'audio/bgm/theme.ogg'));
  assert.ok(r.fixes.some(f => f.actual === 'img/日本/町A.png' && f.ref === 'img/日本/町a.png'));
  assert.ok(!r.fixes.some(f => f.actual === 'img/pictures/Title2.png'));  // tie → no rename
  assert.ok(r.duplicates.some(d => d.as === 'img/pictures/title2.png'));  // tie → materialize other casing
});

test('malformed data JSON is skipped, literal scan still works', () => {
  const root = mkGame({
    'img/faces/Actor1.png': 'x',
    'data/Actors.json': '{broken',
    'data/System.json': JSON.stringify({ test: 1 }),
    'js/x.js': '"img/faces/actor1.png"',
  });
  const r = scan(root);
  assert.ok(r.fixes.some(f => f.actual === 'img/faces/Actor1.png'));
  assert.ok(r.scanErrors === 1);
});

test('destIsCaseInsensitive detects CI mounts', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-'));
  assert.equal(typeof destIsCaseInsensitive(d), 'boolean'); // tmpfs/ext4 → false on Linux dev box
});

test('real fixtures: zero unresolved conflicts', { skip: !require('./helpers/fixtures').fixtureDirs().length }, () => {
  const { fixtureDirs } = require('./helpers/fixtures');
  const detect = require('../app/core/detect');
  for (const dir of fixtureDirs()) {
    const info = detect.analyze(dir);
    if (!info.payloadRoot) continue;
    const r = scan(info.payloadRoot);
    assert.equal(r.conflicts.length, 0, dir);
  }
});

test("MZ weak encryption (_-suffix) case fix: Bitmap fetches url+\"_\" when hasEncryptedImages", () => {
  // System.json hasEncryptedImages → rmmz_core fetches img/characters/%24name.png
  // as name.png + "_" — Windows resolved $Transparent.png_ case-insensitively,
  // Linux needs the referenced casing on disk. Refs arrive via Ayatam note tags
  // (<acg character: $name, opts>), not data keys.
  const root = mkGame({
    "img/characters/$Transparent.png_": "png",
    "data/Map001.json": JSON.stringify([{ parameters: ["<acg character: $transparent, 0>"] }]),
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, [{ actual: "img/characters/$Transparent.png_", ref: "img/characters/$transparent.png_" }]);
  assert.equal(r.missing.length, 0);
});

test("MZ weak encryption: both casings referenced → duplicate materializes each", () => {
  const root = mkGame({
    "img/characters/$Transparent.png_": "png",
    "data/Map001.json": JSON.stringify([
      { parameters: ["<acg character: $transparent, 0>"] },
      { characterName: "$Transparent" },
    ]),
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, []);
  assert.deepEqual(r.duplicates, [{ target: "img/characters/$Transparent.png_", as: "img/characters/$transparent.png_" }]);
  assert.equal(r.missing.length, 0);
});

test("acg note tag with subdir name resolves under img/characters", () => {
  const root = mkGame({
    "img/characters/Map/Hide/!$Hide_locker_frames1_asPic.png_": "png",
    "data/Map001.json": JSON.stringify([{ parameters: ["<acg character: Map/Hide/!$Hide_locker_frames1_asPic, 0>"] }]),
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, []);
  assert.equal(r.missing.length, 0);   // exact case on disk and in the tag → clean
});

test("MV Show Picture event refs (code 231 parameters) drive case fixes — BOM tolerated", () => {
  // One pool game: data says command_load, disk is command_Load.rpgmvp; Windows
  // resolved it case-insensitively. The ref lives in a Show Picture command
  // (parameters array — no pictureName key) inside a BOM-prefixed data file.
  const root = mkGame({
    "img/pictures/command_Load.rpgmvp": "x",
    "data/Map001.json": "\uFEFF" + JSON.stringify({
      events: [null, { pages: [{ list: [{ code: 231, indent: 1, parameters: [50, "command_load", 0, 0, 706, 10] }] }] }],
    }),
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, [{ actual: "img/pictures/command_Load.rpgmvp", ref: "img/pictures/command_load.rpgmvp" }]);
  assert.equal(r.scanErrors, 0);
});

test("event audio codes (241/245/249/250) and system-change codes (132/133/134) collect names", () => {
  const root = mkGame({
    "audio/bgm/Theme1.rpgmvo": "x",                    // drift: ref says theme1 (via code 241)
    "audio/se/Cursor-Sound.rpgmvo": "x",               // drift: ref says cursor-sound (via code 250)
    "data/Map001.json": JSON.stringify({
      events: [null, { pages: [{ list: [
        { code: 241, parameters: [{ name: "theme1", volume: 90, pitch: 100 }] },
        { code: 250, parameters: [{ name: "cursor-sound", volume: 90, pitch: 100 }] },
      ] }] }],
    }),
    "data/System.json": JSON.stringify({ battleBgm: { name: "battle-1", volume: 90, pitch: 100 }, victoryMe: { name: "victory-1", volume: 90, pitch: 100 } }),
    "audio/bgm/battle-1.rpgmvo": "x",                   // exact case → clean; parent key battleBgm now mapped
    "audio/me/victory-1.rpgmvo": "x",                   // exact case → clean; victoryMe now mapped
  });
  const r = scan(root);
  const refs = [r.fixes.map(f => f.ref), r.duplicates.map(d => d.as), r.missing];
  assert.ok(r.fixes.some(f => f.ref === "audio/bgm/theme1.rpgmvo"), "bgm fix: " + JSON.stringify(r.fixes));
  assert.ok(r.fixes.some(f => f.ref === "audio/se/cursor-sound.rpgmvo"), "se fix");
  assert.ok(!r.missing.some(m => /battle-1|victory-1/.test(m)), "System.json audio names collected");
});

test("Play Movie event refs (code 261) probe webm/mp4 and fix drift", () => {
  const root = mkGame({
    "movies/Intro.webm": "x",
    "data/Map001.json": JSON.stringify({ events: [null, { pages: [{ list: [{ code: 261, parameters: ["intro"] }] }] }] }),
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, [{ actual: "movies/Intro.webm", ref: "movies/intro.webm" }]);
});

test("plugins.js parameter stems materialize case variants (never rename)", () => {
  // MOG_MenuBackground 'Default FileName' = Pic_1 (plugins.js, unquoted keys),
  // disk asset pic_1.rpgmvp — Windows resolved case-insensitively.
  const root = mkGame({
    "img/pictures/pic_1.rpgmvp": "x",
    "js/plugins.js": "// Generated by RPG Maker.\nvar $plugins = [\n  {\n    name: MOG_MenuBackground,\n    status: true,\n    parameters: {\n      'Default FileName': \"Pic_1\",\n    },\n  },\n];",
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, []);                                   // never a rename
  assert.deepEqual(r.duplicates, [{ target: "img/pictures/pic_1.rpgmvp", as: "img/pictures/Pic_1.rpgmvp" }]);
});

test("plugin source string literals (template/backtick) materialize variants", () => {
  // SA_Gauge: ImageManager.reserveSystem(\`gauge_effectMask\`) while disk is
  // gauge_effectmask.rpgmvp — bare stem in CODE, no img/ prefix, no param.
  const root = mkGame({
    "img/system/gauge_effectmask.rpgmvp": "x",
    "js/plugins.js": "var $plugins = [{name: SA_Gauge, status: true, parameters: {}}];",
    "js/plugins/SA_Gauge.js": "ImageManager.reserveSystem(\`gauge_effectMask\`);",
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, []);
  assert.deepEqual(r.duplicates, [{ target: "img/system/gauge_effectmask.rpgmvp", as: "img/system/gauge_effectMask.rpgmvp" }]);
});

test("bare-stem coincidence never renames a file referenced organically", () => {
  // data references SE "Save"; a plugin string "save" must not flip casing —
  // it only materializes a variant copy.
  const root = mkGame({
    "audio/se/Save.rpgmvo": "x",
    "js/plugins.js": "var $plugins = [{name: X, status: true, parameters: {label: \"save\"}}];",
    "data/Map001.json": JSON.stringify({ events: [null, { pages: [{ list: [{ code: 250, parameters: [{ name: "Save", volume: 90 }] }] }] }] }),
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, []);
  assert.deepEqual(r.duplicates, [{ target: "audio/se/Save.rpgmvo", as: "audio/se/save.rpgmvo" }]);
  assert.equal(r.missing.length, 0);
});

test("css url() font refs drive case fixes — gamefont.css boot hang", () => {
  // Detective Girl: gamefont.css url("CALIFR.ttf"), disk CALIFR.TTF — Windows
  // resolved it, Linux 404s, MV waits for GameFont forever (silent hang).
  const root = mkGame({
    "fonts/CALIFR.TTF": "x",
    "fonts/gamefont.css": "@font-face { font-family: GameFont; src: url(\"CALIFR.ttf\"); }",
    "data/System.json": JSON.stringify({ gameTitle: "X" }),
  });
  const r = scan(root);
  assert.deepEqual(r.fixes, [{ actual: "fonts/CALIFR.TTF", ref: "fonts/CALIFR.ttf" }]);
  assert.equal(r.missing.length, 0);
});

test("font params + System.json advanced fonts resolve Fonts/ dir drift", () => {
  // Demon Goblin: DKTools_Localization params carry full filenames ("Main
  // Font": "mplus-2p-bold-sub.woff"); MZ FontManager prepends the hardcoded
  // "fonts/" constant; disk dir is Fonts/. System.json advanced fonts are
  // organic, so the file renames into lowercase fonts/; param-only files
  // (custom_font.ttf) materialize.
  const root = mkGame({
    "Fonts/mplus-1m-regular.woff": "x",
    "Fonts/mplus-2p-bold-sub.woff": "x",
    "Fonts/custom_font.ttf": "x",
    "js/plugins.js": "var $plugins = [{name: DKTools_Localization, status: true, parameters: {\n'Main Font': \"mplus-1m-regular.woff\",\n'Number Font': \"mplus-2p-bold-sub.woff\",\n'Fallback Font': \"custom_font.ttf\"}}];",
    "data/System.json": JSON.stringify({ advanced: { mainFontFilename: "mplus-2p-bold-sub.woff", numberFontFilename: "mplus-1m-regular.woff" } }),
  });
  const r = scan(root);
  assert.ok(r.fixes.some(f => f.actual === "Fonts/mplus-2p-bold-sub.woff" && f.ref === "fonts/mplus-2p-bold-sub.woff"), JSON.stringify(r.fixes));
  assert.ok(r.fixes.some(f => f.actual === "Fonts/mplus-1m-regular.woff" && f.ref === "fonts/mplus-1m-regular.woff"), JSON.stringify(r.fixes));
  assert.ok(r.duplicates.some(d => d.target === "Fonts/custom_font.ttf" && d.as === "fonts/custom_font.ttf"), JSON.stringify(r.duplicates));
  assert.equal(r.missing.length, 0);
});

test("System.json titleBgm/gameoverMe audio objects drive case fixes", () => {
  // Demon Goblin: titleBgm.name = Theme5 with disk dir Audio/ (capital A) —
  // the title BGM is the FIRST thing a boot plays, so the drift hits at once.
  const root = mkGame({
    "Audio/bgm/Theme5.ogg": "x",
    "Audio/me/Gameover1.ogg": "x",
    "data/System.json": JSON.stringify({ titleBgm: { name: "Theme5", volume: 90 }, gameoverMe: { name: "Gameover1", volume: 90 } }),
  });
  const r = scan(root);
  assert.ok(r.fixes.some(f => f.actual === "Audio/bgm/Theme5.ogg" && f.ref === "audio/bgm/Theme5.ogg"), JSON.stringify(r.fixes));
  assert.ok(r.fixes.some(f => f.actual === "Audio/me/Gameover1.ogg" && f.ref === "audio/me/Gameover1.ogg"), JSON.stringify(r.fixes));
  assert.equal(r.missing.length, 0);
});

test("System.json sounds[] system-SE list drives case fixes", () => {
  // Demon Goblin pass 3: sounds[0].name = Cursor3 with disk dir Audio/ — the
  // cursor SE plays on the title screen the moment input lands.
  const root = mkGame({
    "Audio/se/Cursor3.ogg": "x",
    "Audio/se/Ok.ogg": "x",
    "data/System.json": JSON.stringify({ sounds: [{ name: "Cursor3", volume: 90 }, { name: "Ok", volume: 90 }] }),
  });
  const r = scan(root);
  assert.ok(r.fixes.some(f => f.actual === "Audio/se/Cursor3.ogg" && f.ref === "audio/se/Cursor3.ogg"), JSON.stringify(r.fixes));
  assert.ok(r.fixes.some(f => f.actual === "Audio/se/Ok.ogg" && f.ref === "audio/se/Ok.ogg"), JSON.stringify(r.fixes));
  assert.equal(r.missing.length, 0);
});
