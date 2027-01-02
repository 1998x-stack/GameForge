import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const gamePath = path.join(root, 'workspace/reference-games/garden-defense/game.js');

test('GardenCore steps at a fixed 1/60 tick and restores snapshots deterministically', async () => {
  const { GardenCore } = await import(pathToFileURL(gamePath).href);
  const a = new GardenCore(20260101);
  const b = new GardenCore(20260101);
  const before = a.observe();
  a.step(60); // one simulated second at 1/60
  assert.equal(Math.round(a.observe().time * 100) / 100, 1);
  // Snapshot/restore reproduces the exact state and RNG stream.
  const snap = a.snapshot();
  const restored = new GardenCore(20260101);
  restored.restore(snap);
  assert.equal(JSON.stringify(restored.snapshot()), JSON.stringify(snap));
  a.step(300);
  restored.step(300);
  assert.equal(JSON.stringify(restored.snapshot()), JSON.stringify(a.snapshot()));
  // A fresh instance with the same seed is identical as well.
  b.step(60);
  assert.equal(JSON.stringify(b.snapshot()), JSON.stringify(new GardenCore(20260101).step(60).snapshot()));
  assert.equal(before.time, 0);
});

test('garden-defense golden oracle passes every declared family', () => {
  const run = spawnSync(process.execPath, ['scripts/garden-defense-oracle.mjs'],
    { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const out = JSON.parse(run.stdout);
  assert.equal(out.checks.length, 24);
  assert.ok(out.checks.every((check) => check.status === 'passed'));
});

test('garden-defense mutation gate counts only declared target kills and reports collateral separately', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-mutation-test-'));
  const out = path.join(dir, 'mutation.json');
  try {
    const run = spawnSync(process.execPath, ['scripts/garden-defense-mutation.mjs', out],
      { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(report.total, 37);
    assert.equal(report.killed, 37);
    assert.equal(report.mutationScore, 1);
    assert.deepEqual(report.collateral, []);
    assert.deepEqual(report.survived, []);
    assert.deepEqual(report.criticalMisses, []);
    // A killed mutant is one whose declared target check actually failed.
    const killed = report.rows.filter((row) => row.status === 'killed');
    assert.equal(killed.length, report.killed);
    for (const row of killed) assert.ok(row.failedChecks.includes(row.target));
    const collateral = report.rows.filter((row) => row.status === 'collateral');
    for (const row of collateral) assert.ok(!row.failedChecks.includes(row.target));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('garden-defense replay gate checks fresh reruns and restored instances in lockstep', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-replay-test-'));
  const out = path.join(dir, 'replay.json');
  try {
    const run = spawnSync(process.execPath, ['scripts/garden-defense-replay.mjs', out],
      { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const report = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(report.seeds, 20);
    assert.equal(report.policies, 5);
    assert.equal(report.trajectories, 100);
    assert.ok(report.checkpointsChecked >= 2100);
    assert.equal(report.mismatches, 0);
    assert.ok(report.rows.every((row) => row.mismatch === 0));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
