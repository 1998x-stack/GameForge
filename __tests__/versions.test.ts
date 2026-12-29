import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildGame } from '@/lib/build/packager';
import { inputsDigest, installVersion, readVersion, snapshotVersion } from '@/lib/agent-loop/versions';
import { projectKey, store } from '@/lib/agent-loop/job-store';
import { sha256, type LoopState } from '@/lib/agent-loop/state';
import { CONFIG } from '@/lib/config';
import { generateAtlas, getAsset, importAsset, listAssets } from '@/lib/assets/catalog';
import { encodePng } from '@/lib/assets/png';

let dir: string, original: string, target: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-version-'));
  original = path.join(dir, 'game');
  target = path.join(dir, 'copy');
  for (const root of [original, target]) {
    for (const folder of ['scripts', 'assets', 'output']) fs.mkdirSync(path.join(root, folder), { recursive: true });
  }
  fs.copyFileSync('workspace/templates/2048/design.json', path.join(original, 'game.design.json'));
  fs.writeFileSync(path.join(original, 'scripts/game.js'), 'const title = "星图";\n');
  fs.writeFileSync(path.join(original, 'scripts/effects.js'), 'const effect = 1;');
  fs.writeFileSync(path.join(original, 'assets/星.png'), Buffer.from([0, 1, 129, 254, 255]));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function captured() {
  const result = buildGame(original);
  expect(result.success).toBe(true);
  const state = { htmlSha: sha256(result.html), buildId: result.buildId, inputsSha: inputsDigest(original) } as LoopState;
  return snapshotVersion(original, state);
}

it('retains asset library names, attribution and atlas frames without private fields', () => {
  const png = encodePng({ width: 2, height: 2, pixels: Buffer.alloc(16, 208) });
  const sprite = importAsset(original, 'image/png', png, {
    filename: 'star.png', license: 'CC-BY-4.0', source: 'https://example.org/credits',
  }).asset;
  const atlas = generateAtlas(original, [sprite.id]).asset;
  const filename = path.join(original, 'assets.catalog.json');
  const raw = JSON.parse(fs.readFileSync(filename, 'utf8'));
  raw.entries[0].unrelated = 'private extra data';
  fs.writeFileSync(filename, JSON.stringify(raw));
  const row = captured();
  expect(row.payload).not.toContain('private extra data');
  store().transaction(() => store().saveVersion(projectKey(original), row));
  installVersion(target, readVersion(original, row.buildId));
  expect(listAssets(target).entries).toEqual([sprite, atlas]);
  expect(getAsset(target, sprite.id).bytes).toEqual(png);
  expect(getAsset(target, atlas.id).asset.atlasFrames?.[0].id).toBe(sprite.id);
  expect(importAsset(target, 'image/png', png, sprite).duplicate).toBe(true);
});

it('copies only the versioned inputs including binary assets, preserving the build after unrelated edits', () => {
  for (const filename of ['session.jsonl', 'scripts/notes.txt', 'assets/INDEX.md', 'output/private.txt']) {
    fs.writeFileSync(path.join(original, filename), 'private notes');
  }
  const row = captured();
  const db = store();
  db.transaction(() => db.saveVersion(projectKey(original), row));
  expect(JSON.stringify(db.versions(projectKey(original)))).not.toMatch(/payload|game\.js/);
  expect(() => readVersion(target, row.buildId)).toThrow('unavailable');
  fs.writeFileSync(path.join(original, 'scripts/game.js'), 'throw new Error();');
  fs.unlinkSync(path.join(original, 'scripts/effects.js'));
  fs.unlinkSync(path.join(original, 'assets/星.png'));
  fs.unlinkSync(path.join(original, 'game.design.json'));
  const version = readVersion(original, row.buildId);
  expect(version.source).toBe('const title = "星图";\n');
  installVersion(target, version);
  expect(inputsDigest(target)).toBe(row.inputsSha);
  expect(fs.readdirSync(path.join(target, 'scripts')).sort()).toEqual(['effects.js', 'game.js']);
  expect(fs.readdirSync(path.join(target, 'assets'))).toEqual(['星.png']);
  expect(fs.readdirSync(path.join(target, 'output'))).toEqual([]);
  expect(fs.existsSync(path.join(target, 'session.jsonl'))).toBe(false);
  expect(sha256(buildGame(target).html)).toBe(row.htmlSha);
  expect(() => installVersion(target, version)).toThrow('EEXIST');
  expect(fs.readFileSync(path.join(original, 'scripts/game.js'), 'utf8')).toBe('throw new Error();');
});

it.each(['file', 'filename', 'design', 'html', 'digest', 'symlink', 'duplicate'])(
  'rejects inconsistent version data and changed destinations (%s)', kind => {
    const row = captured();
    const payload = JSON.parse(row.payload);
    if (kind === 'file') payload.files[0][1] = Buffer.from('changed').toString('base64');
    if (kind === 'filename') payload.files[0][0] = 'scripts/../../elsewhere.js';
    if (kind === 'duplicate') payload.files.push(payload.files[0]);
    if (kind === 'design') payload.design = '{}';
    if (kind === 'html') fs.appendFileSync(path.join(original, 'output/builds', row.buildId, 'index.html'), ' ');
    if (kind === 'digest') row.inputsSha = sha256('wrong');
    row.payload = JSON.stringify(payload);
    store().transaction(() => store().saveVersion(projectKey(original), row));
    if (kind === 'symlink') {
      fs.rmdirSync(path.join(target, 'scripts'));
      fs.symlinkSync(dir, path.join(target, 'scripts'), 'dir');
    }
    expect(() => installVersion(target, readVersion(original, row.buildId))).toThrow();
    expect(fs.existsSync(path.join(dir, 'effects.js'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'elsewhere.js'))).toBe(false);
    expect(fs.existsSync(path.join(target, 'game.design.json'))).toBe(false);
  },
);

it('prevents overwrite and keeps the last accepted version visible beyond the history limit', () => {
  const row = captured();
  const db = store();
  const key = projectKey(original);
  expect(() => db.saveVersion(key, row)).toThrow('transaction');
  db.transaction(() => db.saveVersion(key, row));
  expect(() => db.transaction(() => db.saveVersion(key, { ...row, payload: 'changed' }))).toThrow();
  db.transaction(() => {
    for (let n = 1; n <= CONFIG.forge.historyLimit + 5; n++) {
      db.saveVersion(key, { ...row, buildId: randomUUID(), createdAt: new Date(Date.parse(row.createdAt) + n).toISOString() });
    }
  });
  expect(db.versions(key).map(item => item.buildId)).not.toContain(row.buildId);
  expect(db.versions(key, row.buildId).at(-1)?.buildId).toBe(row.buildId);
  expect(db.version(key, row.buildId)).toEqual(row);
});
