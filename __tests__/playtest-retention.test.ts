import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { clearPlaytestRunActive, markPlaytestRunActive, prunePlaytestArtifacts } from '@/lib/runtime/playtest-retention';
import { evidenceIdentity } from '@/lib/runtime/evidence-identity';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function workspace(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playtest-retention-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'output/playtests'), { recursive: true });
  return root;
}
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

describe('bounded playtest failure artifact retention', () => {
  it('keeps the newest reports and their captures and drops older ones', () => {
    const root = workspace();
    const dir = path.join(root, 'output/playtests');
    for (let n = 1; n <= 5; n++) {
      fs.writeFileSync(path.join(dir, id(n) + '.json'), '{}');
      fs.writeFileSync(path.join(dir, id(n) + '-boot.jpg'), 'jpg');
      const time = new Date(Date.now() + n * 1000);
      fs.utimesSync(path.join(dir, id(n) + '.json'), time, time);
    }
    const deleted = prunePlaytestArtifacts(root, 2);
    expect(fs.existsSync(path.join(dir, id(5) + '.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, id(4) + '.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, id(4) + '-boot.jpg'))).toBe(true);
    expect(fs.existsSync(path.join(dir, id(1) + '.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, id(1) + '-boot.jpg'))).toBe(false);
    expect(deleted.sort()).toEqual([
      id(1) + '.json', id(1) + '-boot.jpg', id(2) + '.json', id(2) + '-boot.jpg',
      id(3) + '.json', id(3) + '-boot.jpg',
    ].sort());
  });

  it('never removes the report the active loop still needs, nor unrelated files', () => {
    const root = workspace();
    const dir = path.join(root, 'output/playtests');
    fs.mkdirSync(path.join(root, 'output/agent-loop'), { recursive: true });
    fs.writeFileSync(path.join(root, 'output/agent-loop/state.json'), JSON.stringify({
      reportId: id(1), tests: [{ reportId: id(2) }, { reportId: id(3) }],
    }));
    for (let n = 1; n <= 5; n++) {
      fs.writeFileSync(path.join(dir, id(n) + '.json'), '{}');
      const time = new Date(Date.now() + n * 1000);
      fs.utimesSync(path.join(dir, id(n) + '.json'), time, time);
    }
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'keep');
    fs.mkdirSync(path.join(dir, id(9) + '.json'));
    prunePlaytestArtifacts(root, 0);
    expect(fs.existsSync(path.join(dir, id(1) + '.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, id(2) + '.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, id(3) + '.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, id(4) + '.json'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8')).toBe('keep');
    expect(fs.statSync(path.join(dir, id(9) + '.json')).isDirectory()).toBe(true);
  });

  it('protects an explicitly named in-flight run and its captures', () => {
    const root = workspace();
    const dir = path.join(root, 'output/playtests');
    for (let n = 1; n <= 3; n++) {
      fs.writeFileSync(path.join(dir, id(n) + '.json'), '{}');
      fs.writeFileSync(path.join(dir, id(n) + '-boot.jpg'), 'jpg');
      const time = new Date(Date.now() + n * 1000);
      fs.utimesSync(path.join(dir, id(n) + '.json'), time, time);
    }
    // id(1) is the oldest, but the current run still owns it.
    prunePlaytestArtifacts(root, 0, [id(1)]);
    expect(fs.existsSync(path.join(dir, id(1) + '.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, id(1) + '-boot.jpg'))).toBe(true);
    expect(fs.existsSync(path.join(dir, id(2) + '.json'))).toBe(false);
    // An announced active run marker also protects a run whose report is not written yet.
    markPlaytestRunActive(root, id(4));
    fs.writeFileSync(path.join(dir, id(4) + '-boot.jpg'), 'jpg');
    prunePlaytestArtifacts(root, 0);
    expect(fs.existsSync(path.join(dir, id(4) + '-boot.jpg'))).toBe(true);
    clearPlaytestRunActive(root, id(4));
  });
  it('does nothing for a workspace without playtests', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playtest-retention-'));
    roots.push(root);
    expect(prunePlaytestArtifacts(root)).toEqual([]);
  });
});

describe('bound evidence identity tuple', () => {
  it('derives every field on the host from the candidate and evaluator', () => {
    const identity = evidenceIdentity({
      taskId: id(1), attempt: 2, sourceSha: 'a'.repeat(64),
      html: '<html></html>', seed: 20260101, isolated: true,
      image: 'sha256:' + 'b'.repeat(64),
    });
    expect(identity.task).toBe(id(1));
    expect(identity.attempt).toBe(2);
    expect(identity.source).toBe('a'.repeat(64));
    expect(identity.candidate).toMatch(/^[a-f0-9]{64}$/);
    expect(identity.evaluator).toMatch(/^docker:[a-f0-9]{64}$/);
    expect(identity.seed).toBe(20260101);
  });

  it('labels non-isolated and anonymous runs explicitly', () => {
    const identity = evidenceIdentity({ html: 'x', seed: 7, isolated: false });
    expect(identity.task).toBe('playtest');
    expect(identity.attempt).toBe(1);
    expect(identity.image).toBe('none');
    expect(identity.evaluator).toBe('development-chromium');
    expect(identity.source).toBe(identity.candidate);
  });
});
