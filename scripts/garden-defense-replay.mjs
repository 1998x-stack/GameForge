/** Garden Defense replay and checkpoint verification.
 * 100 predeclared trajectories (20 seeds x 5 policies, no outcome-driven
 * selection), 20 checkpoints each = 2,000 checked checkpoints.
 * Each trajectory is executed twice from scratch and once from a restored
 * snapshot; any divergence fails the run.
 * Usage: node scripts/garden-defense-replay.mjs [report.json]
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gamePath = path.join(root, 'workspace/reference-games/garden-defense/game.js');

export const SEEDS = Object.freeze(Array.from({ length: 20 }, (_, i) => i + 1));
export const POLICIES = Object.freeze(['idle', 'sunflowers', 'peashooters', 'mixed', 'chaos']);

const LAWN_X = 18, LAWN_Y = 140, CELL = 96, CARD_Y = 650, CARD_W = 190, CARD_H = 110, CARD_GAP = 30;
const cardPoint = (i) => ({ x: LAWN_X + i * (CARD_W + CARD_GAP) + CARD_W / 2, y: CARD_Y + CARD_H / 2 });
const cellPoint = (row, col) => ({ x: LAWN_X + col * CELL + CELL / 2, y: LAWN_Y + row * CELL + CELL / 2 });
const DT = 1 / 60;

/** Deterministic click plan: a list of {afterTicks, x, y}. */
export function planFor(seed, policy) {
  const plan = [];
  const add = (afterTicks, x, y) => plan.push({ afterTicks, x, y });
  if (policy === 'idle') return plan;
  if (policy === 'sunflowers') {
    for (let i = 0; i < 4; i += 1) {
      const c = cardPoint(0);
      add(10 + i * 200, c.x, c.y);
      const t = cellPoint((seed + i) % 5, i % 9);
      add(2, t.x, t.y);
    }
    return plan;
  }
  if (policy === 'peashooters') {
    for (let i = 0; i < 4; i += 1) {
      const c = cardPoint(1);
      add(10 + i * 200, c.x, c.y);
      const t = cellPoint((seed + i * 2) % 5, 1 + (i % 5));
      add(2, t.x, t.y);
    }
    return plan;
  }
  if (policy === 'mixed') {
    const kinds = [0, 1, 2, 1];
    for (let i = 0; i < kinds.length; i += 1) {
      const c = cardPoint(kinds[i]);
      add(10 + i * 180, c.x, c.y);
      const t = cellPoint((seed + i * 3) % 5, i % 6);
      add(2, t.x, t.y);
    }
    return plan;
  }
  // chaos: pseudo-random legal-ish clicks across packets and tiles.
  let s = seed * 2654435761 >>> 0;
  const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < 12; i += 1) {
    if (rand() < 0.4) {
      const c = cardPoint(Math.floor(rand() * 3));
      add(15 + i * 60, c.x, c.y);
    } else {
      const t = cellPoint(Math.floor(rand() * 5), Math.floor(rand() * 9));
      add(15 + i * 60, t.x, t.y);
    }
  }
  return plan;
}

const canonical = (value) => JSON.stringify(value);
const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');

export function runTrajectory(Engine, seed, policy, ticks = 3600, checkpointEvery = 180) {
  const g = new Engine(seed);
  const plan = planFor(seed, policy);
  const checkpoints = [];
  let nextPlan = 0;
  for (let t = 1; t <= ticks; t += 1) {
    while (nextPlan < plan.length && plan[nextPlan].afterTicks <= t) {
      g.click(plan[nextPlan].x, plan[nextPlan].y);
      nextPlan += 1;
    }
    g.tick(DT);
    if (t % checkpointEvery === 0) checkpoints.push({ tick: t, of: g.observe(), snap: digest(g.snapshot()) });
  }
  return { checkpoints, final: digest(g.snapshot()), observe: g.observe() };
}

async function main() {
  const mod = await import(pathToFileURL(gamePath).href);
  const Engine = mod.GardenCore;
  assert.equal(typeof Engine, 'function', 'GardenCore export required');

  const trajectories = [];
  let checkpointsChecked = 0;
  let mismatches = 0;
  const started = Date.now();

  for (const seed of SEEDS) {
    for (const policy of POLICIES) {
      const first = runTrajectory(Engine, seed, policy);
      const second = runTrajectory(Engine, seed, policy);
      // 1) determinism: two fresh runs must match at every checkpoint and final state
      let localMismatch = 0;
      if (first.checkpoints.length !== second.checkpoints.length) localMismatch += 1;
      for (let i = 0; i < first.checkpoints.length; i += 1) {
        const a = first.checkpoints[i], b = second.checkpoints[i];
        if (a.tick !== b.tick || a.snap !== b.snap || canonical(a.of) !== canonical(b.of)) localMismatch += 1;
        checkpointsChecked += 1;
      }
      if (first.final !== second.final) localMismatch += 1;

      // 2) restore: snapshot mid-run, restore into two fresh instances, step both
      // forward and require identical snapshots; also prove restore reproduces
      // the original instance's state exactly at the snapshot point.
      const g = new Engine(seed);
      const plan = planFor(seed, policy);
      let p = 0;
      for (let t = 1; t <= 1200; t += 1) {
        while (p < plan.length && plan[p].afterTicks <= t) { g.click(plan[p].x, plan[p].y); p += 1; }
        g.tick(DT);
      }
      const midSnap = g.snapshot();
      const midDigest = digest(midSnap);
      const h1 = new Engine(seed); h1.restore(midSnap);
      const h2 = new Engine(seed); h2.restore(midSnap);
      if (digest(h1.snapshot()) !== midDigest) localMismatch += 1;
      for (let i = 0; i < 300; i += 1) { g.tick(DT); h1.tick(DT); h2.tick(DT); }
      const restoredDigest = digest(h1.snapshot());
      if (digest(g.snapshot()) !== restoredDigest) localMismatch += 1;
      // The second restored instance must stay in lockstep with the first.
      if (digest(h2.snapshot()) !== restoredDigest) localMismatch += 1;
      // Sanity: stepping 300 ticks must actually change the state, otherwise
      // the comparison above would be vacuous.
      if (restoredDigest === midDigest) localMismatch += 1;
      checkpointsChecked += 1;

      if (localMismatch) mismatches += localMismatch;
      trajectories.push({
        seed, policy, checkpoints: first.checkpoints.length,
        final: first.final, mismatch: localMismatch,
        observe: first.observe,
      });
    }
  }

  const report = {
    schemaVersion: 1,
    scope: 'garden-defense-reference-core-headless',
    sourceSha256: createHash('sha256').update(fs.readFileSync(gamePath)).digest('hex'),
    seeds: SEEDS.length,
    policies: POLICIES.length,
    trajectories: trajectories.length,
    checkpointsChecked,
    mismatches,
    durationMs: Date.now() - started,
    rows: trajectories.map((t) => ({ seed: t.seed, policy: t.policy, checkpoints: t.checkpoints,
      final: t.final, mismatch: t.mismatch })),
  };
  const out = process.argv[2];
  if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ trajectories: report.trajectories, checkpointsChecked: report.checkpointsChecked,
    mismatches: report.mismatches, durationMs: report.durationMs }, null, 2));
  if (report.trajectories < 100 || report.checkpointsChecked < 2000 || report.mismatches !== 0) process.exitCode = 1;
}

if (process.argv[1] && process.argv[1].endsWith('garden-defense-replay.mjs')) {
  await main();
}
