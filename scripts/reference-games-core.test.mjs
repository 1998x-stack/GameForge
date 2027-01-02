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

test('moon-miner core: fixed 1/60 tick, seeded objects, crystal pickup and replay', async () => {
  const { MoonMinerCore } = await load('moon-miner');
  const game = new MoonMinerCore(20260202);
  const initial = game.observe();
  assert.equal(initial.phase, 'menu');
  assert.equal(initial.score, 0);
  assert.equal(initial.crystals, 0);
  assert.equal(initial.oxygen, 100);
  assert.equal(initial.playerX, 10);
  assert.equal(initial.playerY, 10);
  assert.equal(initial.rocks, 14);
  assert.equal(initial.gameOver, false);
  game.step(60);
  assert.equal(Math.round(game.observe().time * 100) / 100, 1);

  const seeded = new MoonMinerCore(20260202);
  const sameSeed = new MoonMinerCore(20260202);
  const otherSeed = new MoonMinerCore(20260203);
  assert.deepEqual(seeded.crystalList, sameSeed.crystalList);
  assert.deepEqual(seeded.rocks, sameSeed.rocks);
  assert.notDeepEqual(seeded.crystalList, otherSeed.crystalList);

  // One queued direction moves exactly one tile after the 9-tick interval and drains oxygen.
  game.startGame();
  game.queueDirection('up');
  game.step(8);
  assert.equal(game.observe().playerY, 10, 'move waits for the fixed grid interval');
  game.step(1);
  assert.equal(game.observe().playerY, 9);
  assert.equal(game.observe().oxygen, 99);
  game.step(30);
  assert.equal(game.observe().playerY, 9, 'a single queued direction moves once');

  // Five upward moves reach the seeded crystal at (10,5): +10 score, +8 oxygen capped at 100.
  const collector = new MoonMinerCore(20260202);
  collector.startGame();
  for (let i = 0; i < 5; i += 1) { collector.queueDirection('up'); collector.step(9); }
  const picked = collector.observe();
  assert.equal(picked.playerY, 5);
  assert.equal(picked.score, 10);
  assert.equal(picked.crystals, 1);
  assert.equal(picked.oxygen, 100);

  // Snapshot/restore and same-input replay reproduce the exact state.
  const snap = JSON.parse(JSON.stringify(collector.snapshot()));
  const restored = new MoonMinerCore(1);
  restored.restore(snap);
  assert.equal(digest(restored), digest(collector));
  const left = new MoonMinerCore(20260202);
  left.startGame();
  for (let i = 0; i < 5; i += 1) { left.queueDirection('up'); left.step(9); }
  assert.equal(digest(left), digest(collector), 'same seed and inputs replay identically');
});

test('moon-miner core: rock collision ends the game and restart resets seeded state', async () => {
  const { MoonMinerCore } = await load('moon-miner');
  const game = new MoonMinerCore(20260202);
  game.startGame();
  for (const dir of ['up', 'up', 'up', 'left']) { game.queueDirection(dir); game.step(9); }
  const dead = game.observe();
  assert.equal(dead.phase, 'gameover');
  assert.equal(dead.gameOver, true);
  assert.equal(dead.playerX, 10);
  assert.equal(dead.playerY, 7);
  assert.equal(dead.score, 0);
  assert.equal(dead.crystals, 0);
  // Gameplay fields are frozen after the terminal state.
  const before = game.observe();
  game.queueDirection('up');
  game.step(30);
  const after = game.observe();
  assert.deepEqual({ ...after, time: 0 }, { ...before, time: 0 });
  // Restart (browser Enter calls startGame) restores counters and the seeded layout.
  game.startGame();
  const restarted = game.observe();
  assert.equal(restarted.phase, 'playing');
  assert.equal(restarted.playerX, 10);
  assert.equal(restarted.playerY, 10);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.crystals, 0);
  assert.equal(restarted.oxygen, 100);
  assert.equal(restarted.rocks, 14);
  assert.equal(restarted.gameOver, false);
});

test('orbital-stack core: fixed tick, seeded 7-bag, hard drop, line clear and replay', async () => {
  const { OrbitalStackCore } = await load('orbital-stack');
  const game = new OrbitalStackCore(20260203);
  const initial = game.observe();
  assert.equal(initial.phase, 'menu');
  assert.equal(initial.score, 0);
  assert.equal(initial.lines, 0);
  assert.equal(initial.level, 1);
  assert.equal(initial.lockedCells, 0);
  assert.equal(initial.gameOver, false);
  game.start();
  const started = game.observe();
  assert.equal(started.phase, 'playing');
  assert.equal(started.activePiece, 'O');
  assert.equal(started.activeX, 4);
  assert.equal(started.activeY, 0);
  // Fixed 1/60 gravity: 1 second crossing the 0.8 s interval drops one row.
  game.step(60);
  assert.equal(game.observe().activeY, 1);
  assert.equal(Math.round(game.observe().time * 100) / 100, 1);

  // Seeded 7-bag: first seven spawns are all seven tetromino types, replayable.
  const bagOf = (seed) => {
    const c = new OrbitalStackCore(seed);
    c.start();
    const types = [];
    for (let i = 0; i < 7; i += 1) { types.push(c.observe().activePiece); c.hardDrop(); }
    return types;
  };
  const bag = bagOf(20260203);
  assert.equal(new Set(bag).size, 7);
  assert.deepEqual(bag, bagOf(20260203));
  assert.notDeepEqual(bag, bagOf(20260204));

  // Hard drop locks the O piece at the bottom and scores 2 per moved row.
  const dropper = new OrbitalStackCore(20260203);
  dropper.start();
  dropper.hardDrop();
  const dropped = dropper.observe();
  assert.equal(dropped.lockedCells, 4);
  assert.equal(dropped.score, 36);
  assert.equal(dropped.activePiece, 'T');
  assert.equal(dropped.lines, 0);

  // Complete rows clear, add 100 * level per row and level up each 10 lines.
  const clearer = new OrbitalStackCore(20260203);
  clearer.start();
  clearer.grid[19] = Array(10).fill('J');
  clearer._clearLines();
  assert.equal(clearer.observe().lines, 1);
  assert.equal(clearer.observe().score, 100);
  assert.equal(clearer.observe().lockedCells, 0);
  const leveller = new OrbitalStackCore(20260203);
  leveller.start();
  for (let r = 10; r < 20; r += 1) leveller.grid[r] = Array(10).fill('J');
  leveller._clearLines();
  assert.equal(leveller.observe().lines, 10);
  assert.equal(leveller.observe().score, 1000);
  assert.equal(leveller.observe().level, 2);
  assert.ok(leveller._gravityInterval() < 0.8, 'level up speeds up gravity');

  // Same seed and drop sequence replay identically; seed changes the bag.
  const replay = (seed) => {
    const c = new OrbitalStackCore(seed);
    c.start();
    for (let i = 0; i < 11 && !c.observe().gameOver; i += 1) c.hardDrop();
    return digest(c);
  };
  assert.equal(replay(20260203), replay(20260203));
  assert.notEqual(replay(20260203), replay(20260204));

  // Snapshot/restore reproduces state and immediate fixed-step evolution.
  const base = new OrbitalStackCore(20260203);
  base.start();
  base.hardDrop();
  base.hardDrop();
  const snap = JSON.parse(JSON.stringify(base.snapshot()));
  const restored = new OrbitalStackCore(99);
  restored.restore(snap);
  assert.equal(digest(restored), digest(base));
  base.step(10);
  restored.step(10);
  assert.equal(digest(restored), digest(base));
});

test('orbital-stack core: spawn collision freezes gameplay and restart resets state', async () => {
  const { OrbitalStackCore } = await load('orbital-stack');
  const game = new OrbitalStackCore(20260203);
  game.start();
  let drops = 0;
  while (!game.observe().gameOver && drops < 20) { game.hardDrop(); drops += 1; }
  assert.equal(drops, 11);
  const dead = game.observe();
  assert.equal(dead.phase, 'gameover');
  assert.equal(dead.gameOver, true);
  assert.equal(dead.activePiece, '');
  assert.equal(dead.lockedCells, 44);
  assert.equal(dead.score, 194);
  // Gameplay fields are frozen after game over; only time/ticks advance.
  const frozen = { ...game.observe(), time: 0 };
  game.step(30);
  assert.deepEqual({ ...game.observe(), time: 0 }, frozen);
  // Browser Enter calls restart(); counters reset with the same seeded bag.
  game.restart();
  const restarted = game.observe();
  assert.equal(restarted.phase, 'playing');
  assert.equal(restarted.activePiece, 'O');
  assert.equal(restarted.activeX, 4);
  assert.equal(restarted.activeY, 0);
  assert.equal(restarted.lockedCells, 0);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.lines, 0);
  assert.equal(restarted.level, 1);
  assert.equal(restarted.gameOver, false);
});
