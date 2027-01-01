import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '@/lib/config';
import { executeCommand } from '@/lib/agent-loop/commands';
import { advanceLoop, beginLoop, type LoopDriver } from '@/lib/agent-loop/engine';
import { execution, JobStore, projectKey, store } from '@/lib/agent-loop/job-store';
import { executeAgentLoop, isRunning, launchRun, stopRun } from '@/lib/agent-loop/service';
import { loadLoopState, loopPaths, readLoopSource, saveLoopState } from '@/lib/agent-loop/state';
import { buildGame } from '@/lib/build/packager';
import { readLatestBuild } from '@/lib/build/artifacts';
import { prepareStarter } from '@/lib/workspace/starter';
import { editGame, gameLocked, ProjectBusyError } from '@/lib/agent-loop/edit-guard';

const roots: string[] = [];
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-lease-'));
  roots.push(root);
  for (const name of ['scripts','assets','output']) fs.mkdirSync(path.join(root, name));
  fs.copyFileSync('workspace/lib/utils.js', path.join(root, 'scripts/utils.js'));
  prepareStarter(root, 'snake');
  return root;
}
afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('single-host durable scheduler', () => {
  it('blocks competing edits for legacy reviews and queued runs until the terminal checkpoint', () => {
    const root = project();
    const op = vi.fn(() => 'written');
    expect(gameLocked(root)).toBe(false);
    const state = beginLoop(root, { goal: 'Protect the source', verifyOnly: true });
    state.phase = 'awaiting-approval';
    saveLoopState(root, state);
    expect(() => editGame(root, op)).toThrow(ProjectBusyError);
    state.phase = 'cancelled';
    saveLoopState(root, state);
    const db = store();
    const key = projectKey(root);
    db.enqueue(key, 'verify');
    expect(() => editGame(root, op)).toThrow(ProjectBusyError);
    const lease = db.claim(key)!;
    expect(() => editGame(root, op)).toThrow(ProjectBusyError);
    expect(op).not.toHaveBeenCalled();
    db.finish(lease, true);
    expect(editGame(root, op)).toBe('written');
  });
  it('leaves abnormal and expired executions reclaimable and fences late finalizers', () => {
    const db = new JobStore(':memory:');
    try {
      const now = Date.now();
      db.enqueue('retry', 'verify');
      const first = db.claim('retry', now)!;
      expect(db.finish(first, false, now)).toBe(true);
      const second = db.claim('retry', now)!;
      const later = now + CONFIG.forge.leaseMs;
      expect(db.finish(second, true, later)).toBe(false);
      const third = db.claim('retry', later)!;
      expect(third.epoch).toBe(3);
      expect(db.finish(first, true, later)).toBe(false);
      expect(db.finish(third, true, later)).toBe(true);
      expect(db.pending()).toEqual([]);
    } finally { db.close(); }
  });
  it('refuses credentials in either development goal without saving them', async () => {
    const root = project();
    const apiKey = crypto.randomUUID();
    const githubToken = crypto.randomUUID();
    const config = { provider: 'deepseek' as const, model: 'example', apiKey, githubToken };
    const result = await executeAgentLoop(root, { action: 'start', goal: 'Improve ' + githubToken }, config);
    expect(JSON.parse(result).error).toBe('Invalid development goal');
    expect(result).not.toContain(githubToken);
    expect(() => launchRun(root, { mode: 'develop', goal: 'Change ' + apiKey, config })).toThrow('Invalid goal');
    expect(loadLoopState(root)).toBeNull();
  });
  it('shares playtest capacity in FIFO order and recovers abandoned slots across server connections', () => {
    const file = path.join(project(), 'quality.sqlite');
    const a = new JobStore(file);
    const b = new JobStore(file);
    const now = Date.now();
    try {
      expect(a.joinQualityQueue('manual', now)).toBe(true);
      expect(b.joinQualityQueue('agent', now)).toBe(true);
      expect(a.joinQualityQueue('forge', now)).toBe(false);
      expect(b.joinQualityQueue('other', now)).toBe(false);
      a.leaveQualityQueue('manual');
      expect(b.claimQualitySlot('other', now)).toBe(false);
      expect(a.claimQualitySlot('forge', now)).toBe(true);
      expect(a.renewQualitySlot('forge', now + 100)).toBe(true);
      expect(b.claimQualitySlot('other', now + CONFIG.forge.leaseMs)).toBe(true);
      expect(b.renewQualitySlot('agent', now + CONFIG.forge.leaseMs)).toBe(false);
      for (let i = 0; i < CONFIG.sandbox.maxQueued; i++) {
        expect(a.joinQualityQueue('queued-' + i, now + CONFIG.forge.leaseMs)).toBe(false);
      }
      expect(() => b.joinQualityQueue('overflow', now + CONFIG.forge.leaseMs)).toThrow('capacity');
      a.leaveQualityQueue('queued-0');
      expect(a.joinQualityQueue('replacement', now + CONFIG.forge.leaseMs)).toBe(false);
    } finally { a.close(); b.close(); }
  });
  it('fences delayed commits and renewals across 100 lease transfers using two SQLite connections', () => {
    const file = path.join(project(), 'leases.sqlite');
    const a = new JobStore(file);
    const b = new JobStore(file);
    try {
      a.enqueue('game', 'verify');
      let now = Date.now();
      let owner = a.claim('game', now)!;
      for (let i = 0; i < 100; i++) {
        const [old, next] = i % 2 ? [b, a] : [a, b];
        expect(next.claim('game', now)).toBeNull();
        now += CONFIG.forge.leaseMs;
        const winner = next.claim('game', now)!;
        expect(winner.epoch).toBe(owner.epoch + 1);
        expect(old.renew(owner, now)).toBe(false);
        expect(() => old.commit(owner, () => 1)).toThrow('lease lost');
        expect(old.release(owner)).toBe(false);
        expect(next.commit(winner, () => 1)).toBe(1);
        owner = winner;
      }
      expect(a.release(owner)).toBe(true);
      expect(b.pending()).toHaveLength(0);
    } finally { a.close(); b.close(); }
  });
  it('rolls back failed transactions, enforces bounded concurrency and durable idempotency', () => {
    const file = path.join(project(), 'jobs.sqlite');
    const db = new JobStore(file);
    const op = vi.fn(() => ({ id: crypto.randomUUID() }));
    const id = crypto.randomUUID();
    const result = db.command('project', id, 'first', op);
    db.close();
    const after = new JobStore(file);
    try {
      expect(after.command('project', id, 'first', op)).toEqual(result);
      expect(() => after.command('project', id, 'second', op)).toThrow('parameters changed');
      expect(op).toHaveBeenCalledTimes(1);
      expect(() => after.transaction(() => { after.enqueue('failure','verify'); throw new Error('disk'); })).toThrow('disk');
      expect(after.job('failure')).toBeUndefined();
      for (let i = 0; i < CONFIG.forge.maxConcurrent; i++) {
        after.enqueue('p' + i, 'verify');
        expect(after.claim('p' + i)).toBeTruthy();
      }
      after.enqueue('waiting', 'verify');
      expect(after.claim('waiting')).toBeNull();
      after.release(after.job('p0')!);
      expect(after.claim('waiting')).toBeTruthy();
    } finally { after.close(); }
  });
  it('replays only the same owner command and never writes an unrelated script', () => {
    const root = project();
    fs.unlinkSync(path.join(root,'game.design.json'));
    const original = readLoopSource(root);
    const cmd = { action: 'prepare', commandId: crypto.randomUUID(), template: 'breakout', runId: null };
    expect(executeCommand(root, cmd).body).toEqual({ seedSource: false });
    expect(executeCommand(root, cmd).body).toEqual({ seedSource: false });
    expect(() => executeCommand(root, { ...cmd, template: '2048' })).toThrow('parameters changed');
    expect(readLoopSource(root)).toBe(original);
  });
  it('rejects a model that does not belong to the resolved provider endpoint', () => {
    const root = project();
    expect(() => executeCommand(root, { action: 'develop', runId: null, goal: 'Improve controls',
      apiKey: 'sk-test-only', model: 'iagent/standard', baseUrl: 'https://api.deepseek.com' }))
      .toThrow('does not belong to provider deepseek');
    expect(() => executeCommand(root, { action: 'develop', runId: null, goal: 'Improve controls',
      apiKey: 'sk-test-only', model: 'deepseek-v4-pro', baseUrl: 'https://iagent.iauto.com/v1' }))
      .toThrow('does not belong to provider iagent');
    expect(loadLoopState(root)).toBeNull();
  });
  it('rejects stale commands on either route and skips paid requests when isolation is missing', () => {
    const root = project();
    const env = process.env.AI_GAME_SANDBOX_MODE;
    const image = process.env.AI_GAME_SANDBOX_IMAGE;
    try {
      process.env.AI_GAME_SANDBOX_MODE = 'required';
      delete process.env.AI_GAME_SANDBOX_IMAGE;
      expect(() => executeCommand(root, { action: 'develop', runId: null, goal: 'Improve controls',
        apiKey: 'test-only-key', model: 'offline' })).toThrow('Isolated testing unavailable');
      expect(loadLoopState(root)).toBeNull();
      for (const legacy of [true,false]) {
        expect(() => executeCommand(root, { action:'approve', runId:'stale' }, legacy)).toThrow('Run changed');
      }
    } finally {
      if (env === undefined) delete process.env.AI_GAME_SANDBOX_MODE; else process.env.AI_GAME_SANDBOX_MODE = env;
      if (image === undefined) delete process.env.AI_GAME_SANDBOX_IMAGE; else process.env.AI_GAME_SANDBOX_IMAGE = image;
    }
  });
  it('keeps the last preview while a candidate is testing and refuses late evidence after stop', async () => {
    const root = project();
    const original = buildGame(root);
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    const test = vi.fn(async () => {
      await waiting;
      throw new Error('delayed worker');
    });
    const factory = () => ({
      generate: vi.fn(async () => { throw new Error('unreachable'); }),
      build: async () => ({ ...buildGame(root, { candidate: true }), success: true, staged: true }),
      test,
    });
    const id = launchRun(root, { mode: 'verify' }, factory);
    await vi.waitFor(() => expect(test).toHaveBeenCalledOnce());
    const state = loadLoopState(root)!;
    expect(state.modelCalls).toBe(0);
    expect(state.buildId).not.toBe(original.buildId);
    expect(readLatestBuild(root)?.buildId).toBe(original.buildId);
    expect(() => stopRun(root, crypto.randomUUID())).toThrow();
    stopRun(root, id);
    const stopped = loadLoopState(root)!;
    expect(stopped.phase).toBe('needs-human');
    expect(isRunning(root)).toBe(false);
    finish();
    await new Promise(resolve => setImmediate(resolve));
    expect(loadLoopState(root)).toEqual(stopped);
    expect(readLatestBuild(root)?.buildId).toBe(original.buildId);
  });
  it('rolls back the canonical checkpoint if the file projection cannot be saved', () => {
    const root = project();
    const key = projectKey(root);
    const db = store();
    const current = db.transaction(() => {
      db.ensure(key);
      return beginLoop(root, { goal: 'Test disk failure', verifyOnly: true });
    });
    const write = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Disk full'); });
    expect(() => db.transaction(() => saveLoopState(root, { ...current, phase: 'building' }))).toThrow('Disk full');
    write.mockRestore();
    expect(loadLoopState(root)).toEqual(current);
    expect(JSON.parse(fs.readFileSync(loopPaths(root).state, 'utf8'))).toEqual(current);
  });
});

describe('recovery of a reserved model operation', () => {
  it.each(['unknown','stored','written'] as const)('does not send another request when the response is %s', async stage => {
    const db = store();
    const root = project();
    const key = projectKey(root);
    const source = 'const recoveredCandidate = 1;';
    const generate = vi.fn();
    const driver: LoopDriver = { generate, build: vi.fn(), test: vi.fn() };
    const lease = db.transaction(() => {
      db.enqueue(key, 'develop');
      beginLoop(root, { goal: 'Use saved generation' });
      return db.claim(key)!;
    });
    try {
      const initial = await execution.run(lease, () => advanceLoop(root, driver));
      expect(initial.phase).toBe('generating');
      db.commit(lease, () => {
        initial.modelCalls = initial.attempt = 1;
        initial.generationReserved = true;
        saveLoopState(root, initial);
        if (stage !== 'unknown') db.rememberCandidate(key, initial, source, 317);
        if (stage === 'written') fs.writeFileSync(loopPaths(root).source, source);
      });
      const state = await execution.run(lease, () => advanceLoop(root, driver));
      expect(generate).not.toHaveBeenCalled();
      expect(state.modelCalls).toBe(1);
      if (stage === 'unknown') {
        expect(state.phase).toBe('needs-human');
        expect(state.lastFailure).toContain('charge');
      } else {
        expect(state.phase, state.lastFailure).toBe('building');
        expect(readLoopSource(root)).toBe(source);
        expect(state.tokensUsed).toBe(317);
        expect(db.candidate(key, state)).toBeUndefined();
      }
    } finally { db.release(lease); }
  });
});

describe('credential-free generation fault matrix', () => {
  const cases = (['before-send', 'reply', 'candidate', 'source'] as const)
    .flatMap(stage => Array.from({ length: 10 }, (_, index) => ({ stage, index })));

  it.each(cases)('reopens the database after losing the worker at $stage, trial $index', async ({ stage }) => {
    const root = project();
    const key = projectKey(root);
    const filename = path.join(roots[0], 'private.sqlite');
    const runtime = globalThis as typeof globalThis & { forgeStore?: JobStore };
    const previous = runtime.forgeStore;
    const token = crypto.randomUUID();
    const source = 'const result = ' + JSON.stringify(crypto.randomUUID()) + ';';
    const original = readLoopSource(root);
    let db = runtime.forgeStore = new JobStore(filename);
    let stop = false;
    const provider = vi.fn((authorization: string) => {
      expect(authorization).toBe(token);
      return { source, tokens: 433 };
    });
    const driver: LoopDriver = {
      generate: vi.fn(async () => {
        if (stage === 'before-send') {
          stop = true;
          throw new Error('Request interrupted');
        }
        const response = provider(token);
        if (stage === 'reply') stop = true;
        return response;
      }),
      build: vi.fn(), test: vi.fn(),
    };
    try {
      const lease = db.transaction(() => {
        db.enqueue(key, 'develop');
        beginLoop(root, { goal: 'Exercise durable model reservations' });
        return db.claim(key)!;
      });
      const first = await execution.run(lease, () => advanceLoop(root, driver));
      // Refuse all commits after the selected I/O boundary, including error handlers.
      // This simulates losing the process without adding a production fault switch.
      const commit = db.commit.bind(db);
      const remember = db.rememberCandidate.bind(db);
      const rename = fs.renameSync;
      vi.spyOn(db, 'commit').mockImplementation((owner, work) => {
        if (stop) throw new Error('Worker unavailable');
        return commit(owner, work);
      });
      vi.spyOn(db, 'rememberCandidate').mockImplementation((...args) => {
        remember(...args);
        if (stage === 'candidate') stop = true;
      });
      vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
        rename(from, to);
        if (stage === 'source' && to === loopPaths(root).source) {
          stop = true;
          throw new Error('Lost worker after rename');
        }
      });
      await expect(execution.run(lease, () => advanceLoop(root, driver))).rejects.toThrow('Worker unavailable');
      vi.restoreAllMocks();
      db.finish(lease, false);
      db.close();
      db = runtime.forgeStore = new JobStore(filename);
      const successor = db.claim(key)!;
      expect(successor.epoch).toBe(lease.epoch + 1);
      const resumed = await execution.run(successor, () => advanceLoop(root, driver));
      expect(resumed).toMatchObject({ id: first.id, createdAt: first.createdAt, deadlineAt: first.deadlineAt,
        attempt: 1, modelCalls: 1, maxModelCalls: first.maxModelCalls });
      expect(driver.generate).toHaveBeenCalledTimes(1);
      expect(provider).toHaveBeenCalledTimes(stage === 'before-send' ? 0 : 1);
      if (stage === 'candidate' || stage === 'source') {
        expect(resumed.phase).toBe('building');
        expect(resumed.tokensUsed).toBe(433);
        expect(readLoopSource(root)).toBe(source);
      } else {
        expect(resumed.phase).toBe('needs-human');
        expect(resumed.lastFailure).toContain('charge');
        expect(readLoopSource(root)).toBe(original);
      }
      expect(db.candidate(key, resumed)).toBeUndefined();
      for (const relative of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
        const file = path.join(root, relative);
        if (fs.lstatSync(file).isFile()) expect(fs.readFileSync(file).includes(token)).toBe(false);
      }
    } finally {
      vi.restoreAllMocks();
      db.close();
      runtime.forgeStore = previous;
    }
  });
});
