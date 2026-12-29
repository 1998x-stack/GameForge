import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readBuildDownload, readLatestBuild, storeBuildArtifact } from '@/lib/build/artifacts';
import { loadScene3D, listSceneVersions, saveScene3D } from '@/lib/scene3d/store';
import { starterScene3D } from '@/lib/scene3d/model';

const dirs: string[] = [];
function temp() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gameforge-snapshot-')));
  dirs.push(root);
  return root;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Copy the exact on-disk state after one rename, before the next one. The
// production smoke test additionally sends SIGKILL to the real Next child.
function stopped(first = false, committed = false) {
  const original = temp(), root = temp();
  fs.mkdirSync(path.join(original, 'output'));
  const scene = (title: string) => JSON.stringify({ ...starterScene3D(), title });
  const build = (title: string) => storeBuildArtifact(original, '<h1>' + title + '</h1>',
    'threejs', undefined, true, scene(title));
  const prior = first ? null : build('Prior');
  const dest = path.join(original, committed ? 'output/latest.json' : 'scene3d.json');
  const rename = fs.renameSync;
  const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    rename(from, to);
    if (to === dest) fs.cpSync(original, root, { recursive: true });
  });
  try {
    const next = build('Next');
    expect(fs.existsSync(path.join(root, 'output/.publishing/plan.json'))).toBe(true);
    return { root, prior, next, scene };
  } finally { spy.mockRestore(); }
}

describe('publication recovery', () => {
  it('restores the unbuilt state after a first build is interrupted', () => {
    const { root } = stopped(true);
    expect(readLatestBuild(root)).toBeNull();
    for (const file of ['scene3d.json', 'output/build-manifest.json', 'output/index.html', 'output/.publishing']) {
      expect(fs.existsSync(path.join(root, file))).toBe(false);
    }
    expect(listSceneVersions(root)).toEqual([]);
    const draft = loadScene3D(root);
    expect(saveScene3D(root, draft.scene, draft.revision).scene).toEqual(draft.scene);
  });
  it.each([false, true])('keeps a newer local draft after restart (committed %s)', committed => {
    const { root, prior, next, scene } = stopped(false, committed);
    fs.writeFileSync(path.join(root, 'scene3d.json'), scene('A newer local edit'));
    expect(loadScene3D(root).scene.title).toBe('A newer local edit');
    expect(readLatestBuild(root)).toEqual(committed ? next : prior);
    expect(fs.readFileSync(path.join(root, 'scene3d.json'), 'utf8')).toBe(scene('A newer local edit'));
  });
  it('checks all backups before rollback and keeps the prior download available', () => {
    const { root, prior } = stopped();
    const before = fs.readFileSync(path.join(root, 'scene3d.json'));
    fs.writeFileSync(path.join(root, 'output/.publishing/1.old'), 'damaged');
    expect(() => readLatestBuild(root)).toThrow(/integrity/);
    expect(fs.readFileSync(path.join(root, 'scene3d.json'))).toEqual(before);
    expect(readBuildDownload(root, prior!.buildId, 'html').content.toString()).toBe('<h1>Prior</h1>');
  });
  it('rejects unrelated files and symlinks in a pending journal without deleting them', () => {
    const { root } = stopped();
    const foreign = path.join(root, 'output/.publishing/notes.txt');
    fs.writeFileSync(foreign, 'local');
    expect(() => readLatestBuild(root)).toThrow(/Unexpected/);
    expect(fs.readFileSync(foreign, 'utf8')).toBe('local');
    fs.unlinkSync(foreign);
    const backup = path.join(root, 'output/.publishing/1.old');
    fs.unlinkSync(backup);
    const outside = path.join(temp(), 'file');
    fs.writeFileSync(outside, 'private');
    fs.symlinkSync(outside, backup);
    expect(() => loadScene3D(root)).toThrow();
    expect(fs.readFileSync(outside, 'utf8')).toBe('private');
  });
  it('can resume a second interruption during rollback', () => {
    const { root, prior } = stopped();
    const rename = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      rename(from, to);
      if (to === path.join(root, 'scene3d.json')) throw new Error('Interrupted recovery');
    });
    try { expect(() => readLatestBuild(root)).toThrow('Interrupted recovery'); }
    finally { spy.mockRestore(); }
    expect(readLatestBuild(root)).toEqual(prior);
    expect(loadScene3D(root).scene.title).toBe('Prior');
    expect(fs.readFileSync(path.join(root, 'output/index.html'), 'utf8')).toBe('<h1>Prior</h1>');
    expect(readLatestBuild(root)).toEqual(prior);
  });
});
