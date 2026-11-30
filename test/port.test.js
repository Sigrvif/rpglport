'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { buildPort, slugify } = require('../app/core/port');
const { analyze } = require('../app/core/detect');

const RT = 'runtimes/nwjs-v0.29.0-linux-x64';  // real runtime from fetch-dev-deps
const RT3 = 'runtimes/nwjs-v0.12.3-linux-x64'; // oldest runtime: legacy-lib era
const haveRT3 = fs.existsSync(path.join(RT3, 'nw'));
const haveRT = fs.existsSync(path.join(RT, 'nw'));
const RT2 = 'runtimes/nwjs-v0.48.4-linux-x64'; // modern runtime: no fontconfig workaround
const haveRT2 = fs.existsSync(path.join(RT2, 'nw'));

const isElf = (p) => fs.readFileSync(p).subarray(0, 4).toString('latin1') === '\x7fELF';

function mkMV(base, name = 'Test Game') {
  const g = path.join(base, name.replace(/\s+/g, '_'));
  fs.mkdirSync(path.join(g, 'www/img/faces'), { recursive: true });
  fs.mkdirSync(path.join(g, 'www/data'), { recursive: true });
  fs.writeFileSync(path.join(g, 'Game.exe'), Buffer.alloc(64));
  fs.writeFileSync(path.join(g, 'node.dll'), Buffer.alloc(64));
  fs.writeFileSync(path.join(g, 'icudtl.dat'), Buffer.alloc(16));
  fs.writeFileSync(path.join(g, 'package.json'), JSON.stringify({ main: 'www/index.html', 'js-flags': '--expose-gc' }));
  fs.writeFileSync(path.join(g, 'www/index.html'), '<html>game</html>');
  fs.writeFileSync(path.join(g, 'www/img/faces/Actor1.PNG'), 'png');
  fs.writeFileSync(path.join(g, 'www/data/Actors.json'), JSON.stringify([{ faceName: 'Actor1' }]));
  fs.writeFileSync(path.join(g, 'readme.txt'), 'hello');
  fs.mkdirSync(path.join(g, 'saves'), { recursive: true });
  fs.writeFileSync(path.join(g, 'saves/file1.rpgsave'), 'save');
  return g;
}

test('slugify', () => {
  // NFKD strips kana/kanji (no transliteration — by design); ASCII slugs survive.
  // All-Japanese names fall back to a constant slug (NOTES.txt records the original).
  assert.equal(slugify('サンプルゲーム 1.5'), '1-5');  // CJK stripped, digits kept
  assert.equal(slugify('My GAME!'), 'my-game');
  assert.equal(slugify('アニマ'), 'rpgl-port-game');                           // never empty
});

test('analyze: extra root executables hashed against Game.exe', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'det-'));
  try {
    const g = mkMV(base);
    fs.copyFileSync(path.join(g, 'Game.exe'), path.join(g, 'Game_E.exe'));            // branding stub
    fs.writeFileSync(path.join(g, 'Setting.exe'), Buffer.alloc(32));                  // differing tool
    const info = analyze(g);
    const byName = Object.fromEntries(info.extraExes.map(x => [x.name, x.identical]));
    assert.equal(byName['Game_E.exe'], true);   // byte-identical → covered by the one port
    assert.equal(byName['Setting.exe'], false); // differs → must warn
    assert.equal(info.extraExes.length, 2);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('buildPort end-to-end on real runtime', { skip: !haveRT }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'port-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const game = mkMV(base);
  fs.copyFileSync(path.join(game, 'Game.exe'), path.join(game, 'Game_C.exe'));  // branding stub
  const out = path.join(base, 'out');
  const r = await buildPort({
    gameDir: game,
    info: { engine: 'MV', payloadRoot: path.join(game, 'www'), extraExes: [
      { name: 'Game_C.exe', identical: true },
      { name: 'Setting.exe', identical: false },
    ] },
    scan: { fixes: [{ actual: 'img/faces/Actor1.PNG', ref: 'img/faces/Actor1.png' }], duplicates: [], conflicts: [], missing: [], counts: { fixes: 1, warnings: 0 } },
    runtimeDir: RT,
    outParent: out,
    dirName: 'Test Game (Linux)',
    onExists: 'refuse',
  });
  const port = r.finalDir;
  assert.ok(fs.existsSync(path.join(port, 'nw')));
  assert.ok(fs.statSync(path.join(port, 'nw')).mode & 0o111);
  // original Windows runtime files ship as inert data — launcher-integrity
  // DRM hash-checks them; they must be present with ORIGINAL bytes
  assert.ok(fs.existsSync(path.join(port, 'Game.exe')));
  assert.ok(fs.existsSync(path.join(port, 'node.dll')));
  assert.ok(fs.existsSync(path.join(port, 'www/index.html')));
  assert.ok(fs.existsSync(path.join(port, 'icudtl.dat')));                     // runtime's own, required
  assert.ok(fs.existsSync(path.join(port, 'locales')));                        // full-fidelity runtime copy
  assert.ok(fs.existsSync(path.join(port, 'readme.txt')));                     // MV game-root extra
  assert.ok(fs.existsSync(path.join(port, 'saves/file1.rpgsave')));            // MV game-root save dir
  assert.ok(fs.existsSync(path.join(port, 'www/index.html')));
  assert.ok(fs.existsSync(path.join(port, 'www/img/faces/Actor1.png')));      // renamed
  assert.ok(!fs.existsSync(path.join(port, 'www/img/faces/Actor1.PNG')));
  assert.ok(fs.existsSync(path.join(port, 'start.sh')));
  assert.ok(fs.statSync(path.join(port, 'start.sh')).mode & 0o111);
  assert.match(fs.readFileSync(path.join(port, 'start.sh'), 'latin1'), /GDK_BACKEND=x11/); // Wayland-poison hardening
  assert.match(fs.readFileSync(path.join(port, 'start.sh'), 'latin1'), /XDG_CONFIG_HOME="\$\{?d\}?\/\.userdata/); // port-local profile — no shared-key poisoning
  assert.match(fs.readFileSync(path.join(port, 'start.sh'), 'latin1'), /LD_LIBRARY_PATH=/); // belt-and-braces lib resolution
  assert.match(fs.readFileSync(path.join(port, 'credits.html'), 'utf8'), /RPGLPort/);      // real credits, not the sample page
  const pkg = JSON.parse(fs.readFileSync(path.join(port, 'package.json'), 'utf8'));
  assert.equal(pkg.main, 'www/index.html');
  assert.equal(pkg['js-flags'], '--expose-gc');
  assert.match(pkg.name, /^test-game/);
  assert.match(fs.readFileSync(path.join(port, 'NOTES.txt'), 'utf8'), /0\.29\.0/);
  // extra-exe reporting: identical _S stub → variant launcher; differing exe → warning
  assert.ok(r.notes.some(n => /variant launcher start-C\.sh.*nw_C.*Game_C\.exe/.test(n)));
  assert.ok(r.warnings.some(w => /Setting\.exe.*inert data/.test(w)));
  assert.match(fs.readFileSync(path.join(port, 'NOTES.txt'), 'utf8'), /start-C\.sh/);
  // variant launcher + hardlink: same inode as the real binary, zero disk
  assert.ok(fs.existsSync(path.join(port, 'start-C.sh')));
  assert.ok(fs.statSync(path.join(port, 'start-C.sh')).mode & 0o111);
  assert.match(fs.readFileSync(path.join(port, 'start-C.sh'), 'utf8'), /NW_SUFFIX=_C/);
  assert.ok(isElf(path.join(port, 'nw_C')));
  assert.equal(fs.statSync(path.join(port, 'nw_C')).ino, fs.statSync(path.join(port, 'nw.bin')).ino);
  // old-runtime start.sh must exec the WRAPPER (fontconfig env), never nw_<S> directly
  assert.doesNotMatch(fs.readFileSync(path.join(port, 'start.sh'), 'latin1'), /nw\$\{?NW_SUFFIX\}?|nw\$NW_SUFFIX/);
  const so = fs.readFileSync(path.join(port, 'lib/libnode.so'));
  assert.ok(so.length > 1000);
  // <0.30 fontconfig gate: nw is a shell wrapper, real ELF moved to nw.bin.
  const nw = fs.readFileSync(path.join(port, 'nw'), 'latin1');
  assert.notEqual(nw.substring(0, 4), '\x7fELF');                             // wrapper, not ELF
  assert.match(nw, /nw\.bin/);
  assert.match(nw, /FONTCONFIG_FILE/);
  assert.match(nw, /GDK_BACKEND=x11/);   // wrapper hardens too (Test Run / direct ./nw)
  assert.match(nw, /XDG_CONFIG_HOME=/);  // port-local profile — no shared-key poisoning
  assert.match(nw, /LD_LIBRARY_PATH=/);  // belt-and-braces alongside rpath
  assert.match(nw, /--disable-breakpad/); // old breakpad raises SIGSEGV in a child at close — popup fix
  assert.match(nw, /&& pwd/);   // d must be absolutized — old fontconfig ignores a relative FONTCONFIG_FILE
  assert.ok(isElf(path.join(port, 'nw.bin')));
  assert.equal(fs.statSync(path.join(port, 'nw.bin')).mode & 0o777, 0o755);
  assert.ok(fs.existsSync(path.join(port, 'fonts.conf')));
  // 0.29.0 is clean of legacy needs — no GTK2-era bundle
  assert.ok(!fs.existsSync(path.join(port, 'libgconf-2.so.4')));
});

test('launcher-integrity self-check → note (original runtime files shipped)', { skip: !haveRT }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'port-drm-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const game = mkMV(base);
  fs.mkdirSync(path.join(game, 'www/js'), { recursive: true });
  fs.appendFileSync(path.join(game, 'www/js/rpg_managers.js'), '\nif (bad) process.exit();\n');
  const out = path.join(base, 'out');
  const r = await buildPort({
    gameDir: game,
    info: { engine: 'MV', payloadRoot: path.join(game, 'www') },
    scan: { fixes: [], duplicates: [], conflicts: [], missing: [], counts: { fixes: 0, warnings: 0 } },
    runtimeDir: RT,
    runtimeVersion: '0.29.0',
    outParent: out,
    dirName: 'DRM Game (Linux)',
    onExists: 'refuse',
  });
  assert.ok(r.notes.some(n => /launcher-integrity self-check/.test(n)));
  assert.ok(!r.warnings.some(w => /launcher-integrity/.test(w)));
});

test('buildPort on 0.12.3 runtime: legacy GTK2-era lib set bundled', { skip: !haveRT3 }, async (t) => {  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'port-legacy-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const game = mkMV(base);
  const out = path.join(base, 'out');
  const r = await buildPort({
    gameDir: game,
    info: { engine: 'MV', payloadRoot: path.join(game, 'www') },
    scan: { fixes: [], duplicates: [], conflicts: [], missing: [], counts: { fixes: 0, warnings: 0 } },
    runtimeDir: RT3,
    runtimeVersion: '0.12.3',
    outParent: out,
    dirName: 'Legacy Game (Linux)',
    onExists: 'refuse',
  });
  const port = r.finalDir;
  // the four hard-linked legacy libs + gconf's dbus-glib, in the port root
  // where LD_LIBRARY_PATH already points; soname links must resolve
  for (const so of ['libgconf-2.so.4', 'libgtk-x11-2.0.so.0', 'libgdk-x11-2.0.so.0', 'libnotify.so.4', 'libdbus-glib-1.so.2']) {
    assert.ok(fs.existsSync(path.join(port, so)), so);
  }
  // attribution ships with the binaries (ports are public artifacts)
  assert.ok(fs.readdirSync(path.join(port, 'licenses', 'legacy-libs')).length >= 4);
  assert.ok(r.notes.some(n => /legacy libs bundled/.test(n)));
});

test('buildPort on 0.48.4 runtime: no fontconfig workaround', { skip: !haveRT2 }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'port-new-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const game = mkMV(base);
  const out = path.join(base, 'out');
  const r = await buildPort({
    gameDir: game,
    info: { engine: 'MV', payloadRoot: path.join(game, 'www') },
    scan: { fixes: [], duplicates: [], conflicts: [], missing: [], counts: { fixes: 0, warnings: 0 } },
    runtimeDir: RT2,
    runtimeVersion: '0.48.4',
    outParent: out,
    dirName: 'Test Game (Linux)',
    onExists: 'refuse',
  });
  const port = r.finalDir;
  assert.ok(isElf(path.join(port, 'nw')));                                     // real binary, no wrapper
  assert.ok(!fs.existsSync(path.join(port, 'nw.bin')));
  assert.ok(!fs.existsSync(path.join(port, 'fonts.conf')));
});

test('buildPort: existing dest refuse/overwrite/newname', { skip: !haveRT }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'port2-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const game = mkMV(base);
  const out = path.join(base, 'out');
  const baseOpts = () => ({ gameDir: game, info: { engine: 'MV', payloadRoot: path.join(game, 'www') }, scan: { fixes: [], duplicates: [], conflicts: [], missing: [], counts: { fixes: 0, warnings: 0 } }, runtimeDir: RT, outParent: out, dirName: 'G', onExists: 'refuse' });
  await buildPort(baseOpts());
  await assert.rejects(() => buildPort(baseOpts()), /exists/);
  const ow = await buildPort({ ...baseOpts(), onExists: 'overwrite' });
  assert.equal(ow.finalDir, path.join(out, 'G'));
  const nn = await buildPort({ ...baseOpts(), onExists: 'newname' });
  assert.match(path.basename(nn.finalDir), /^G-2$/);
});

test('cancel token stops at file boundary and cleans temp dir', { skip: !haveRT }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'port3-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const game = mkMV(base);
  const cancel = { cancelled: false };
  const p = buildPort({ gameDir: game, info: { engine: 'MV', payloadRoot: path.join(game, 'www') }, scan: { fixes: [], duplicates: [], conflicts: [], missing: [], counts: { fixes: 0, warnings: 0 } }, runtimeDir: RT, outParent: path.join(base, 'out'), dirName: 'G', onExists: 'refuse', cancel, onProgress: () => { cancel.cancelled = true; } });
  await assert.rejects(() => p, /cancel/i);
  assert.equal(fs.readdirSync(path.join(base, 'out')).filter(n => n.startsWith('.tmp-')).length, 0);
});

test('buildPort MZ layout + duplicate materialization', { skip: !haveRT }, async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'port4-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const g = path.join(base, 'MZ_Game');
  fs.mkdirSync(path.join(g, 'img/pictures'), { recursive: true });
  fs.writeFileSync(path.join(g, 'index.html'), '<html></html>');
  fs.writeFileSync(path.join(g, 'package.json'), JSON.stringify({ main: 'index.html' }));
  fs.writeFileSync(path.join(g, 'img/pictures/Shot.png'), 'x');
  const r = await buildPort({
    gameDir: g,
    info: { engine: 'MZ', payloadRoot: g },
    scan: { fixes: [], duplicates: [{ target: 'img/pictures/Shot.png', as: 'img/pictures/shot.png' }], conflicts: [], missing: [], counts: { fixes: 1, warnings: 0 } },
    runtimeDir: RT, outParent: path.join(base, 'out'), dirName: 'MZ_Game (Linux)', onExists: 'refuse',
  });
  assert.ok(fs.existsSync(path.join(r.finalDir, 'index.html')));
  assert.ok(fs.existsSync(path.join(r.finalDir, 'img/pictures/Shot.png')));
  assert.ok(fs.existsSync(path.join(r.finalDir, 'img/pictures/shot.png')));   // materialized duplicate
  const same = fs.statSync(path.join(r.finalDir, 'img/pictures/shot.png'));
  assert.ok(same.nlink >= 2 || same.blocks > 0);                              // hardlink or copy fallback
});
test('enc_lv2d boot check: inert backslash-named copies + fs shim injected', async () => {
  // The Black Guards of Odom: enc_lv2d hooks SceneManager.run and exits when
  // dirname(exe) + '\\img\\system\\game_end_icon3.png'/.rpgmvp both miss —
  // Windows backslash literals that never resolve on Linux. The port ships
  // inert copies under the literal names and injects the fs fallback shim.
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'port-lv2d-'));
  const write = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    fs.writeFileSync(path.join(d, rel), content);
  };
  write('Game.exe', 'exe');
  write('package.json', JSON.stringify({ main: 'www/index.html' }));
  write('www/index.html', '<html><head></head><body></body></html>');
  write('www/js/rpg_core.js', 'Utils.RPGMAKER_VERSION = ' + JSON.stringify('1.6.1') + ';');
  write('www/js/plugins/enc_lv2d.js', '// live2d');
  write('www/img/system/game_end_icon3.rpgmvp', 'encrypted');
  const { analyze } = require('../app/core/detect');
  const { scan } = require('../app/core/casescan');
  const { buildPort } = require('../app/core/port');
  const info = analyze(d);
  assert.equal(info.engine, 'MV');
  const rtName = fs.existsSync(path.join(__dirname, '..', 'runtimes', 'nwjs-v0.29.0-linux-x64')) ? 'nwjs-v0.29.0-linux-x64' : 'nwjs-v0.48.4-linux-x64';
  const r = await buildPort({
    gameDir: d, info, scan: scan(info.payloadRoot),
    runtimeDir: path.join(__dirname, '..', 'runtimes', rtName),
    runtimeVersion: rtName.match(/([\d.]+)-linux/)[1],
    outParent: fs.mkdtempSync(path.join(os.tmpdir(), 'port-out-')),
    dirName: 'lv2d-test', onExists: 'overwrite',
  });
  const html = fs.readFileSync(path.join(r.finalDir, 'www', 'index.html'), 'utf8');
  assert.ok(html.includes('RPGLPORT-FS-BACKSLASH-SHIM'), 'shim injected');
  assert.ok(fs.existsSync(path.join(r.finalDir, 'www\\img\\system\\game_end_icon3.rpgmvp')), 'inert literal-name copy shipped');
  assert.ok(fs.readFileSync(path.join(r.finalDir, 'NOTES.txt'), 'utf8').match(/enc_lv2d/));
});
