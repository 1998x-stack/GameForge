import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JobStore } from '@/lib/agent-loop/job-store';
import { reclaimSandboxes, sandboxLabel } from '@/lib/sandbox/cleanup';

const roots: string[] = [];
let db: JobStore;
const later = () => Date.now() + 60000;
beforeEach(() => { db = new JobStore(':memory:'); });
afterEach(() => {
  db.close();
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture(active = false) {
  const run = crypto.randomUUID(), name = 'ai-game-' + run.replaceAll('-', '');
  const dir = path.join(fs.realpathSync(os.tmpdir()), 'ai-game-sandbox-' + run);
  roots.push(dir);
  fs.mkdirSync(path.join(dir, 'input'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'input/job.json'), 'fixture');
  db.trackSandbox(run, dir);
  if (!active) db.deferSandboxCleanup(run);
  return { run, name, dir };
}

describe('abandoned Docker jobs', () => {
  it('does not contact Docker for an active job or during the startup grace period', async () => {
    fixture(true);
    const command = vi.fn(async () => '');
    await reclaimSandboxes(db, command, later());
    fixture();
    await reclaimSandboxes(db, command);
    expect(command).not.toHaveBeenCalled();
  });
  it('removes only the matching created ID without forcing a running or unregistered container', async () => {
    const { name, dir } = fixture();
    const other = fixture(), mislabeled = fixture();
    const id = 'a'.repeat(64);
    const command = vi.fn(async () => [
      [id, name, 'created', name],
      ['b'.repeat(64), other.name, 'running', other.name],
      ['c'.repeat(64), mislabeled.name, 'created', 'wrong-owner'],
      ['d'.repeat(64), 'another', 'created', 'another'],
    ].map(row => row.join(' ')).join('\n'));
    await reclaimSandboxes(db, command, later());
    expect(command).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenLastCalledWith(['rm', id]);
    expect(fs.existsSync(dir)).toBe(false);
    expect(fs.existsSync(other.dir)).toBe(true);
    expect(db.sandboxRuns()).toHaveLength(2);
  });
  it('retries cleanup when Docker is unavailable and preserves unexpected local files', async () => {
    const { dir } = fixture();
    await expect(reclaimSandboxes(db, async () => { throw new Error('offline'); }, later())).rejects.toThrow('offline');
    expect(db.sandboxRuns()).toHaveLength(1);
    const link = path.join(dir, 'extra');
    fs.symlinkSync(os.tmpdir(), link);
    await reclaimSandboxes(db, async () => '', later());
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'input/job.json'), 'utf8')).toBe('fixture');
    fs.unlinkSync(link);
    await reclaimSandboxes(db, async () => '', later());
    expect(fs.existsSync(dir)).toBe(false);
    expect(db.sandboxRuns()).toHaveLength(0);
  });
  it('does not act on a record pointing outside this host temporary root', async () => {
    const run = crypto.randomUUID();
    db.trackSandbox(run, os.tmpdir());
    db.deferSandboxCleanup(run);
    const command = vi.fn(async () => '');
    await reclaimSandboxes(db, command, later());
    expect(command).not.toHaveBeenCalled();
    expect(db.sandboxRuns()).toHaveLength(1);
  });
});

describe.skipIf(process.env.RUN_REAL_DOCKER !== '1')('real interrupted container creation', () => {
  it('reclaims a registered unstarted sandbox while leaving its neighbor alone', async () => {
    const { execFileSync } = await import('node:child_process');
    const image = process.env.AI_GAME_SANDBOX_IMAGE!;
    const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', timeout: 10000 }).trim();
    const target = fixture();
    const neighbor = 'ai-game-' + crypto.randomUUID().replaceAll('-', '');
    const ids: string[] = [];
    try {
      for (const name of [target.name, neighbor]) {
        ids.push(docker('create', '--pull=never', '--rm', '--network=none', '--read-only', '--cap-drop=ALL',
          '--name', name, '--label=' + sandboxLabel + '=' + name, image));
      }
      expect(docker('inspect', '--format={{.State.Status}}', ids[0])).toBe('created');
      await reclaimSandboxes(db, undefined, later());
      const remaining = docker('ps', '-aq', '--no-trunc', '--filter=label=' + sandboxLabel).split('\n');
      expect(remaining).not.toContain(ids[0]);
      expect(remaining).toContain(ids[1]);
      expect(db.sandboxRuns()).toHaveLength(0);
      expect(fs.existsSync(target.dir)).toBe(false);
    } finally {
      for (const id of ids) {
        if (/^[a-f0-9]{64}$/.test(id) && docker('ps', '-aq', '--filter=id=' + id)) docker('rm', id);
      }
    }
  }, 45000);
});
