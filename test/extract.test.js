'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { archiveKind, testArchive, extractArchive, resolveGameRoots } = require('../app/core/extract');

const SZ = path.join(__dirname, '..', 'bin', '7zz');
const has7zz = fs.existsSync(SZ);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ext-'));

test('archiveKind detects split volumes by name', () => {
  assert.equal(archiveKind('game.zip.001'), 'split');
  assert.equal(archiveKind('game.7z.002'), 'split');
  assert.equal(archiveKind('game.part1.rar'), 'split');
  assert.equal(archiveKind('game.7z'), 'archive');
  assert.equal(archiveKind('game.zip'), 'archive');
  assert.equal(archiveKind('game.rar'), 'archive');
  assert.equal(archiveKind('readme.txt'), null);
});

test('testArchive/extractArchive round trip', { skip: !has7zz }, async () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'src/www'), { recursive: true });
  fs.writeFileSync(path.join(d, 'src/package.json'), '{"main":"www/index.html"}');
  fs.writeFileSync(path.join(d, 'src/www/index.html'), 'x');
  execFileSync(SZ, ['a', path.join(d, 'game.7z'), path.join(d, 'src')], { stdio: 'pipe' });
  const t = await testArchive(SZ, path.join(d, 'game.7z'));
  assert.deepEqual([t.ok, t.split, t.encrypted], [true, false, false]);
  const out = path.join(d, 'out');
  const ex = await extractArchive(SZ, path.join(d, 'game.7z'), out);
  assert.equal(ex.ok, true);
  assert.ok(fs.existsSync(path.join(out, 'src/www/index.html')));
});

test('testArchive reports encrypted archives', { skip: !has7zz }, async () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'f.txt'), 'data');
  execFileSync(SZ, ['a', '-psecret', path.join(d, 'enc.7z'), path.join(d, 'f.txt')], { stdio: 'pipe' });
  const t = await testArchive(SZ, path.join(d, 'enc.7z'));
  assert.equal(t.encrypted, true);
  assert.equal(t.ok, false);
});

test('resolveGameRoots: direct MV, nested single child, multi-game archive', () => {
  const mkMV = (base, name) => {
    fs.mkdirSync(path.join(base, name, 'www'), { recursive: true });
    fs.mkdirSync(path.join(base, name, 'js'), { recursive: true }); // not needed for MV match
    fs.writeFileSync(path.join(base, name, 'package.json'), '{}');
    fs.writeFileSync(path.join(base, name, 'www/index.html'), 'x');
  };
  const d1 = tmp(); mkMV(d1, 'game');
  assert.deepEqual(resolveGameRoots(d1), [path.join(d1, 'game')]);     // parent itself is not a root; child is
  const d2 = tmp(); fs.mkdirSync(path.join(d2, 'inner')); mkMV(d2, 'inner/game');
  assert.deepEqual(resolveGameRoots(d2), [path.join(d2, 'inner/game')]);
  const d3 = tmp(); mkMV(d3, 'g1'); mkMV(d3, 'g2');
  assert.deepEqual(resolveGameRoots(d3).sort(), [path.join(d3, 'g1'), path.join(d3, 'g2')]);
});

test('resolveGameRoots: edge cases — file input, depth limit, dot-dirs, absorption', () => {
  const mkMV = (base) => {
    fs.mkdirSync(path.join(base, 'www'), { recursive: true });
    fs.writeFileSync(path.join(base, 'package.json'), '{}');
    fs.writeFileSync(path.join(base, 'www/index.html'), 'x');
  };
  const fd = tmp();
  const f = path.join(fd, 'game.zip');
  fs.writeFileSync(f, 'not-a-dir');
  assert.deepEqual(resolveGameRoots(f), []);                       // file input → []

  const d4 = tmp(); mkMV(path.join(d4, 'a/b/c/d'));
  assert.deepEqual(resolveGameRoots(d4), []);                      // depth-4 nesting → not found

  const dh = tmp(); mkMV(path.join(dh, '.hidden/game'));
  assert.deepEqual(resolveGameRoots(dh), []);                      // dot-dir skipped

  const da = tmp(); mkMV(da);                                      // outer root absorbs inner match
  mkMV(path.join(da, 'inner'));
  assert.deepEqual(resolveGameRoots(da), [da]);
});

test('resolveGameRoots accepts loose MV roots (no www/, titled exe)', () => {
  // 姫騎士エレーナ-style: index.html at root, js/rpg_core.js beside it —
  // the folder-drop gate (isGameRoot) must mirror detect.layoutOf.
  const d5 = tmp();
  const g = path.join(d5, 'g');
  fs.mkdirSync(path.join(g, 'js'), { recursive: true });
  fs.writeFileSync(path.join(g, 'index.html'), '<html></html>');
  fs.writeFileSync(path.join(g, 'js/rpg_core.js'), '// mv');
  fs.writeFileSync(path.join(g, 'Some Game.exe'), 'mz-header');
  assert.deepEqual(resolveGameRoots(d5), [g]);
});
