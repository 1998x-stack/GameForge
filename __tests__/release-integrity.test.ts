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
    async test(html, contract) {
      const report = {
        runId: crypto.randomUUID(), status: 'passed' as const,
        gameSha256: sha256(html), contractSha256: sha256(JSON.stringify(contract)),
      };
      const reportPath = 'output/playtests/' + report.runId + '.json';
      fs.mkdirSync(path.join(root, 'output/playtests'), { recursive: true });
      fs.writeFileSync(path.join(root, reportPath), JSON.stringify(report));
      return { report, reportPath, summary: 'Passed' };
    },
  };
}

it.each(['source', 'asset', 'preview', 'archive', 'report', 'rebuilt', 'unchanged'])(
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
      source: 'scripts/other.js', asset: 'assets/extra.png', preview: 'output/index.html',
      archive: 'output/builds/' + s.buildId + '/index.html', report: s.reportPath!,
    };
    if (files[kind]) fs.appendFileSync(path.join(root, files[kind]), ' ');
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
