import fs from 'fs';
import crypto from 'crypto';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildGame } from '@/lib/build/packager';
import { latestAttempt, trackBuild } from '@/lib/build/attempts';
import { readBuildDownload, readLatestBuild } from '@/lib/build/artifacts';
import { beginLoop, advanceLoop, finishLoop, type LoopDriver } from '@/lib/agent-loop/engine';
import { loadLoopState, loopPaths, sha256 } from '@/lib/agent-loop/state';
import { evidenceIdentity } from '@/lib/runtime/evidence-identity';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-evidence-'));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'assets'));
  fs.copyFileSync('workspace/templates/snake/design.json', path.join(root, 'game.design.json'));
  fs.writeFileSync(loopPaths(root).source, 'const start = 1;');
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(root, { recursive: true, force: true });
});

it('records build starts and failures without overwriting the prior archive', () => {
  const good = buildGame(root);
  expect(latestAttempt(root)).toMatchObject({ status: 'built', buildId: good.buildId });
  fs.writeFileSync(loopPaths(root).source, 'let =');
  expect(buildGame(root).success).toBe(false);
  expect(latestAttempt(root)?.status).toBe('failed');
  expect(readLatestBuild(root)?.buildId).toBe(good.buildId);
  expect(readBuildDownload(root, good.buildId!, 'html').content.toString()).toBe(good.html);
  expect(() => trackBuild(root, () => {
    expect(latestAttempt(root)?.status).toBe('building');
    throw new Error('injected failure');
  })).toThrow('injected failure');
  expect(latestAttempt(root)?.status).toBe('failed');
});

function driver(): LoopDriver {
  return {
    async generate() { return { source: 'const start = 2;', tokens: 20 }; },
    async build() {
      const result = buildGame(root);
      return { ...result, success: !!result.success };
    },
    async test(html, contract, context) {
      const report = {
        runId: crypto.randomUUID(), status: 'passed' as const,
        gameSha256: sha256(html), contractSha256: sha256(JSON.stringify(contract)),
        identity: evidenceIdentity({
          taskId: context?.taskId, attempt: context?.attempt, sourceSha: context?.sourceSha,
          html, seed: contract.seed, isolated: false,
        }),
      };
      const reportPath = 'output/playtests/' + report.runId + '.json';
      fs.mkdirSync(path.join(root, 'output/playtests'), { recursive: true });
      fs.writeFileSync(path.join(root, reportPath), JSON.stringify(report));
      return { report, reportPath, summary: 'Passed' };
    },
  };
}

it.each(['source', 'support', 'asset', 'preview', 'archive', 'zip', 'report', 'design', 'contract', 'rebuilt', 'unchanged'])(
  'binds approval to the exact saved run after %s', async kind => {
    beginLoop(root, { goal: 'Validate candidate build' });
    const d = driver();
    const build = vi.spyOn(d, 'build');
    for (let step = 0; step < 5; step++) await advanceLoop(root, d);
    const s = loadLoopState(root)!;
    expect(s.phase).toBe('awaiting-approval');
    expect(build).toHaveBeenCalledTimes(1);
    expect(s.buildId).toBe(latestAttempt(root)?.buildId);
    const files: Record<string, string> = {
      source: 'scripts/game.js', support: 'scripts/other.js', asset: 'assets/extra.png', preview: 'output/index.html',
      archive: 'output/builds/' + s.buildId + '/index.html', zip: 'output/builds/' + s.buildId + '/game.zip',
      report: s.reportPath!,
    };
    if (files[kind]) fs.appendFileSync(path.join(root, files[kind]), ' ');
    if (kind === 'contract' || kind === 'design') {
      const filename = path.join(root, 'game.design.json');
      const design = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (kind === 'contract') design.acceptance[0].actions[0].ms += 100;
      else design.title = 'Different design';
      fs.writeFileSync(filename, JSON.stringify(design));
    }
    if (kind === 'rebuilt') buildGame(root);
    expect(finishLoop(root, 'approve').phase).toBe(kind === 'unchanged' ? 'accepted' : 'needs-human');
  },
);

it('preserves external edits during a model call', async () => {
  beginLoop(root, { goal: 'Validate generated candidate' });
  const d = driver();
  await advanceLoop(root, d);
  const generate = d.generate;
  d.generate = input => {
    fs.writeFileSync(loopPaths(root).source, 'const external = 1;');
    return generate(input);
  };
  expect((await advanceLoop(root, d)).phase).toBe('needs-human');
  expect(fs.readFileSync(loopPaths(root).source, 'utf8')).toContain('external');
});

it('rejects late evidence even after a passing test', async () => {
  vi.useFakeTimers();
  beginLoop(root, { goal: 'Validate deadline enforcement' });
  const d = driver();
  const test = d.test;
  d.test = (...args) => {
    vi.advanceTimersByTime(600_000);
    return test(...args);
  };
  for (let step = 0; step < 4; step++) await advanceLoop(root, d);
  expect(loadLoopState(root)?.phase).toBe('needs-human');
});

it.each([{ maxAttempts: 5 }, { tokenBudget: 30000 }, { maxModelCalls: 9 }, { deadlineAt: 'invalid' }])(
  'rejects modified budgets %o', fields => {
    const state = beginLoop(root, { goal: 'Verify checkpoint limits' });
    fs.writeFileSync(loopPaths(root).state, JSON.stringify({ ...state, ...fields }));
    expect(() => loadLoopState(root)).toThrow('Malformed loop checkpoint');
  },
);

it('adopts a file-only review, replays the original decision, and keeps the accepted build readable without SQLite', async () => {
  const { executeCommand } = await import('@/lib/agent-loop/commands');
  const { JobStore } = await import('@/lib/agent-loop/job-store');
  const runtime = globalThis as typeof globalThis & { forgeStore?: InstanceType<typeof JobStore> };
  const prior = runtime.forgeStore;
  const store = new JobStore(path.join(root, 'test.sqlite'));
  runtime.forgeStore = store;
  try {
    beginLoop(root, { goal: 'Read an old project' });
    const d = driver();
    for (let step = 0; step < 5; step++) await advanceLoop(root, d);
    const state = loadLoopState(root)!;
    const legacy = { ...state };
    for (const key of ['revision', 'takeovers', 'runner', 'initialInputsSha', 'previousBuildId', 'staged'] as const) {
      delete legacy[key];
    }
    fs.writeFileSync(loopPaths(root).state, JSON.stringify(legacy));
    const id = state.buildId!;
    const html = readBuildDownload(root, id, 'html').content;
    const command = { action: 'approve', commandId: crypto.randomUUID(), runId: state.id,
      expectedRevision: 0, buildId: id, reviewed: true };
    const first = executeCommand(root, command);
    expect(first).toMatchObject({ status: 200, body: { phase: 'accepted', buildId: id } });
    expect(executeCommand(root, command)).toEqual(first);
    expect(loadLoopState(root)?.revision).toBe(1);
    // A stale file projection cannot override the new database authority.
    const projection = fs.readFileSync(loopPaths(root).state);
    fs.writeFileSync(loopPaths(root).state, JSON.stringify(legacy));
    expect(loadLoopState(root)?.phase).toBe('accepted');
    fs.writeFileSync(loopPaths(root).state, projection);
    runtime.forgeStore = undefined;
    expect(loadLoopState(root)).toMatchObject({ phase: 'accepted', acceptedBuildId: id });
    expect(readBuildDownload(root, id, 'html').content.equals(html)).toBe(true);
  } finally {
    runtime.forgeStore = prior;
    store.close();
  }
});
