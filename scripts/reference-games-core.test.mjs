import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { batchScenarios } from './reference-game-verify.mjs';

const root = process.cwd();
const load = (game) => import(pathToFileURL(
  path.join(root, 'workspace/reference-games', game, 'game.js'),
).href);

function digest(core) {
  return JSON.stringify(core.snapshot());
}

test('reference-game verifier batches long contracts without dropping or reordering scenarios', () => {
  const scenarios = [
    { id: 'a', actions: [{ type: 'wait', ms: 250 }] },
    { id: 'b', actions: [{ type: 'wait', ms: 9000 }] },
    { id: 'c', actions: [{ type: 'wait', ms: 9000 }] },
    { id: 'd', actions: [{ type: 'key', key: 'Space' }] },
  ];
  const batches = batchScenarios(scenarios, 10000);
  assert.deepEqual(batches.flat().map((scenario) => scenario.id), ['a', 'b', 'c', 'd']);
  assert.ok(batches.length >= 2);
  for (const batch of batches) {
    const wait = batch.reduce((sum, scenario) => sum + scenario.actions
      .reduce((inner, action) => inner + (action.type === 'wait' ? action.ms : 80), 0), 0);
    assert.ok(wait <= 10000 || batch.length === 1, 'batch wait budget exceeded');
  }
});

test('neon-breaker core: fixed 1/60 tick, seeded bricks, snapshot/restore and replay', async () => {
  const { NeonBreakerCore } = await load('neon-breaker');
  const game = new NeonBreakerCore(20260201);
  const initial = game.observe();
  assert.equal(initial.phase, 'menu');
  assert.equal(initial.score, 0);
  assert.equal(initial.lives, 3);
  assert.equal(initial.level, 1);
  assert.equal(initial.bricks, 50);
  assert.equal(initial.gameOver, false);
  game.step(60);
  assert.equal(Math.round(game.observe().time * 100) / 100, 0); // menu is frozen
  game.step(1, { start: true });
  assert.equal(game.observe().phase, 'playing');
  game.step(60, {});
  assert.equal(Math.round(game.observe().time * 100) / 100, 1);
  game.step(1, { launch: true });
  assert.equal(game.ballStuck, false);
  game.step(30, {});
  assert.ok(game.observe().ballY < 698, 'ball moves upward after launch');

  // Same seed + same input trace replays exactly.
  const runTrace = (seed) => {
    const c = new NeonBreakerCore(seed);
    c.step(1, { start: true });
    c.step(1, { launch: true });
    for (let i = 0; i < 360; i += 1) c.step(1, { right: i < 35, left: false });
    return c;
  };
  const a = runTrace(20260201);
  const b = runTrace(20260201);
  assert.equal(digest(a), digest(b), 'same seed and inputs must replay identically');
  const other = runTrace(20260202);
  assert.notEqual(digest(a), digest(other), 'seed must change brick hp layout');
  // A 35-tick right paddle hold catches the ball and kills one brick.
  assert.equal(a.observe().score, 10);
  assert.equal(a.observe().bricks, 49);
  assert.equal(a.observe().lives, 3);

  // Snapshot/restore reproduces state and both instances stay in lockstep.
  const snap = JSON.parse(JSON.stringify(a.snapshot()));
  const restored = new NeonBreakerCore(1).restore(snap);
  assert.equal(digest(restored), digest(a));
  a.step(180, {});
  restored.step(180, {});
  assert.equal(digest(restored), digest(a), 'restored instance evolves identically');
});

test('neon-breaker core: missed balls cost lives, game over freezes and Enter restarts', async () => {
  const { NeonBreakerCore } = await load('neon-breaker');
  const game = new NeonBreakerCore(20260201);
  const relaunchTicks = new Set([0, 18, 252, 504]);
  for (let i = 0; i < 60 * 20 && !game.observe().gameOver; i += 1) {
    game.step(1, relaunchTicks.has(i) ? { start: true, launch: true } : {});
  }
  const frozen = game.observe();
  assert.equal(frozen.gameOver, true);
  assert.equal(frozen.phase, 'gameover');
  assert.equal(frozen.lives, 0);
  // Terminal state is frozen.
  const before = digest(game);
  game.step(120, {});
  assert.equal(digest(game), before);
  // A fresh start keeps the seeded brick field and resets counters.
  game.step(1, { restart: true });
  const restarted = game.observe();
  assert.equal(restarted.phase, 'playing');
  assert.equal(restarted.lives, 3);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.level, 1);
  assert.equal(restarted.bricks, 50);
  assert.equal(restarted.gameOver, false);
});
