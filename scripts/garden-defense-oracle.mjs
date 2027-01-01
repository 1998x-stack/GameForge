/**
 * Trusted Garden Defense behavior oracle.
 * Expected values are independent constants derived from the frozen design
 * (900x800 lawn 5x9, 96 px cells, 3 plants, 2 zombie types), not from the
 * candidate's own config exports. Each check throws an AssertionError on a
 * semantic failure; non-assertion errors mark the run invalid.
 */
import assert from 'node:assert/strict';

const LAWN_X = 18;
const LAWN_Y = 140;
const CELL = 96;
const COLS = 9;
const ROWS = 5;
const CARD_Y = 650;
const CARD_W = 190;
const CARD_H = 110;
const CARD_GAP = 30;
const RIGHT_EDGE = LAWN_X + COLS * CELL + 34; // 916
const LEAK_X = LAWN_X - 18; // 0
const SUNFLOWER_COST = 50;
const PEASHOOTER_COST = 100;
const WALLNUT_COST = 50;
const START_SUN = 150;
const DT = 1 / 60;

function tickSeconds(game, seconds) {
  const ticks = Math.round(seconds / DT);
  for (let i = 0; i < ticks; i += 1) game.tick(DT);
  return game;
}

function cardPoint(index) {
  return { x: LAWN_X + index * (CARD_W + CARD_GAP) + CARD_W / 2, y: CARD_Y + CARD_H / 2 };
}

function cellPoint(row, col) {
  return { x: LAWN_X + col * CELL + CELL / 2, y: LAWN_Y + row * CELL + CELL / 2 };
}

function place(game, typeIndex, row, col) {
  const card = cardPoint(typeIndex);
  assert.equal(game.click(card.x, card.y), true, 'card click must select');
  const cell = cellPoint(row, col);
  assert.equal(game.click(cell.x, cell.y), true, 'tile click must place');
}

const CHECKS = {
  // ── Golden families ───────────────────────────────────────
  initial(Engine) {
    const g = new Engine(20260101);
    const s = g.observe();
    assert.equal(s.level, 1);
    assert.equal(s.sun, START_SUN);
    assert.equal(s.score, 0);
    assert.equal(s.phase, 'playing');
    assert.equal(s.plants, 0);
    assert.equal(s.enemies, 0);
    assert.equal(s.plantsPlaced, 0);
    assert.equal(s.gameOver, false);
  },

  cardSelect(Engine) {
    const g = new Engine(1);
    const card1 = cardPoint(1);
    assert.equal(g.click(card1.x, card1.y), true);
    assert.equal(g.observe().selected, 1, 'clicking packet 1 selects it');
    assert.equal(g.click(card1.x, CARD_Y + CARD_H + 5), false, 'below packet is not a card');
    assert.equal(g.observe().selected, 1);
  },

  placement(Engine) {
    const g = new Engine(1);
    place(g, 0, 0, 0); // sunflower
    let s = g.observe();
    assert.equal(s.plants, 1);
    assert.equal(s.plantsPlaced, 1);
    assert.equal(s.sun, START_SUN - SUNFLOWER_COST);
    assert.equal(s.score, 5);
    // Same tile is rejected and costs nothing.
    const tile = cellPoint(0, 0);
    assert.equal(g.click(tile.x, tile.y), false);
    s = g.observe();
    assert.equal(s.plants, 1);
    assert.equal(s.sun, START_SUN - SUNFLOWER_COST);
    assert.equal(s.score, 5);
  },

  insuffientSun(Engine) {
    const g = new Engine(1);
    g.sun = 40;
    const tile = cellPoint(1, 1);
    assert.equal(g.click(tile.x, tile.y), false, 'sunflower costs 50');
    const s = g.observe();
    assert.equal(s.plants, 0);
    assert.equal(s.sun, 40);
  },

  sunflowerYield(Engine) {
    const g = new Engine(1);
    place(g, 0, 4, 8);
    g.sun = START_SUN; // isolate yield from cost
    tickSeconds(g, 4.9);
    assert.equal(g.observe().sun, 150, 'first yield is at 5 s');
    tickSeconds(g, 0.2);
    assert.equal(g.observe().sun, 175, 'first yield adds 25');
  },

  skySun(Engine) {
    const g = new Engine(1);
    tickSeconds(g, 5.9);
    assert.equal(g.observe().sun, START_SUN);
    tickSeconds(g, 0.2);
    assert.equal(g.observe().sun, START_SUN + 25, 'sky sun at 6 s');
  },

  spawnTiming(Engine) {
    const g = new Engine(1);
    tickSeconds(g, 7.9);
    assert.equal(g.observe().enemies, 0, 'no zombie before 8 s');
    // Step tick by tick to catch the spawn instant (it moves after spawning).
    let spawnedAt = -1;
    for (let i = 0; i < 30; i += 1) {
      g.tick(DT);
      if (g.enemies.length > 0) { spawnedAt = g.time; break; }
    }
    assert.ok(spawnedAt > 0 && spawnedAt < 8.15, 'first zombie spawns at ~8 s');
    const e = g.enemies[0];
    assert.ok(Math.abs(e.x - RIGHT_EDGE) < 0.01, 'spawns at right edge');
    assert.ok(e.row >= 0 && e.row < ROWS);
    assert.ok(e.type === 'walker' || e.type === 'cone');
  },

  seedDeterminism(Engine) {
    const a = new Engine(42);
    const b = new Engine(42);
    const c = new Engine(43);
    for (const g of [a, b, c]) tickSeconds(g, 30);
    assert.deepEqual(a.enemies.map(e => [e.row, e.type]), b.enemies.map(e => [e.row, e.type]));
    assert.notDeepEqual(a.enemies.map(e => [e.row, e.type]), c.enemies.map(e => [e.row, e.type]),
      'different seeds diverge');
  },

  enemyMovement(Engine) {
    const g = new Engine(1);
    tickSeconds(g, 8.05);
    const before = g.enemies[0];
    const x0 = before.x;
    tickSeconds(g, 1);
    assert.ok(Math.abs((x0 - before.x) - (before.type === 'cone' ? 12 : 15)) < 0.5,
      'walker 15 px/s, cone 12 px/s');
    // Move a cone and a walker directly to pin both speeds.
    const g2 = new Engine(1);
    const walker = { type: 'walker', row: 0, x: 500, hp: 80, maxHp: 80, eating: false, flash: 0 };
    const cone = { type: 'cone', row: 1, x: 500, hp: 150, maxHp: 150, eating: false, flash: 0 };
    g2.enemies.push(walker, cone);
    tickSeconds(g2, 0.5);
    assert.ok(Math.abs((500 - walker.x) - 7.5) < 0.1, 'walker moves 15 px/s');
    assert.ok(Math.abs((500 - cone.x) - 6) < 0.1, 'cone moves 12 px/s');
  },

  spawnRowsVary(Engine) {
    const rows = new Set();
    const types = new Set();
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const g = new Engine(seed);
      tickSeconds(g, 30);
      for (const e of g.enemies) { rows.add(e.row); types.add(e.type); }
    }
    assert.ok(rows.size >= 2, 'spawns spread across rows');
    assert.ok(types.has('walker'), 'walker zombies spawn');
  },

  zombieStats(Engine) {
    const g = new Engine(1);
    tickSeconds(g, 20);
    for (const e of g.enemies) {
      assert.equal(e.maxHp, e.type === 'cone' ? 150 : 80);
      assert.equal(e.hp, e.maxHp);
    }
  },

  blockingAndEating(Engine) {
    const g = new Engine(1);
    place(g, 2, 0, 0); // wall-nut at first cell, blocks at 46 px
    const cx = cellPoint(0, 0).x;
    g.enemies.push({ type: 'walker', row: 0, x: cx, hp: 80, maxHp: 80, eating: false, flash: 0 });
    tickSeconds(g, 1);
    const plant = g.plants.find(p => p.row === 0 && p.col === 0);
    assert.ok(Math.abs(plant.hp - (420 - 22)) < 0.6, 'walker eats 22 dps');
    assert.ok(g.enemies[0].eating === true);
    assert.equal(g.enemies[0].x, cx, 'blocked zombie does not advance');
  },

  peashooterFire(Engine) {
    const g = new Engine(1);
    place(g, 1, 0, 0); // peashooter, cost 100
    const px = cellPoint(0, 0).x;
    // With no enemy on the lawn, a peashooter must not fire. Check right after
    // placement (a pea fired at t=0 would still be on screen here).
    tickSeconds(g, 0.05);
    assert.equal(g.peas.length, 0, 'no target, no pea');
    // An enemy on another row is not a target.
    g.enemies.push({ type: 'walker', row: 1, x: px + 100, hp: 80, maxHp: 80, eating: false, flash: 0 });
    tickSeconds(g, 0.1);
    assert.equal(g.peas.length, 0, 'no pea for an enemy on another row');
    // An enemy behind the peashooter (still on the lawn, so it does not leak)
    // is not a target either.
    g.enemies.push({ type: 'walker', row: 0, x: px - 60, hp: 80, maxHp: 80, eating: false, flash: 0 });
    tickSeconds(g, 0.1);
    assert.equal(g.peas.length, 0, 'no pea for an enemy behind the shooter');
    assert.equal(g.observe().gameOver, false, 'test setup must not end the game');
    // A same-row enemy ahead is a valid target.
    g.enemies.push({ type: 'walker', row: 0, x: px + 300, hp: 80, maxHp: 80, eating: false, flash: 0 });
    for (let i = 0; i < 120 && g.peas.length === 0; i += 1) g.tick(DT);
    assert.equal(g.peas.length, 1, 'fires when a same-row enemy is ahead');
    const pea = g.peas[0];
    assert.equal(pea.damage, 20);
    assert.ok(Math.abs(pea.x - (px + 26)) < 8, 'pea spawns 26 px ahead');
  },

  peaTravel(Engine) {
    const g = new Engine(1);
    place(g, 1, 0, 0);
    const px = cellPoint(0, 0).x;
    const walker = { type: 'walker', row: 0, x: px + 200, hp: 80, maxHp: 80, eating: false, flash: 0 };
    g.enemies.push(walker);
    // One firing tick and then 0.1 s of travel (peas move 340 px/s).
    for (let i = 0; i < 120 && g.peas.length === 0; i += 1) g.tick(DT);
    assert.equal(g.peas.length, 1, 'a pea was fired');
    const x0 = g.peas[0].x;
    for (let i = 0; i < 6; i += 1) g.tick(DT);
    if (g.peas.length) {
      assert.ok(Math.abs((g.peas[0].x - x0) - 340 * 0.1) < 1, 'pea travels at 340 px/s');
    } else {
      // It may have hit the approaching walker already; then damage proves travel.
      assert.ok(walker.hp <= 60, 'pea reached the walker');
    }
  },

  peaCollisionDamage(Engine) {
    const g = new Engine(1);
    place(g, 1, 0, 0);
    const px = cellPoint(0, 0).x;
    const enemy = { type: 'walker', row: 0, x: px + 60, hp: 80, maxHp: 80, eating: false, flash: 0 };
    g.enemies.push(enemy);
    // Advance until a pea has hit (enemy hp drops by 20).
    for (let i = 0; i < 600 && enemy.hp === 80; i += 1) g.tick(DT);
    assert.equal(enemy.hp, 60, 'one pea removes 20 hp');
  },

  peaRowIsolation(Engine) {
    const g = new Engine(1);
    place(g, 1, 0, 0);
    const px = cellPoint(0, 0).x;
    const other = { type: 'walker', row: 1, x: px + 40, hp: 80, maxHp: 80, eating: false, flash: 0 };
    const target = { type: 'walker', row: 0, x: px + 40, hp: 80, maxHp: 80, eating: false, flash: 0 };
    g.enemies.push(other, target);
    for (let i = 0; i < 600; i += 1) g.tick(DT);
    assert.equal(other.hp, 80, 'peas do not hit another row');
    assert.ok(target.hp < 80, 'same-row target takes damage');
  },

  killScoring(Engine) {
    const g = new Engine(1);
    g.enemies.push({ type: 'walker', row: 0, x: 200, hp: 0, maxHp: 80, eating: false, flash: 0 });
    g.tick(DT);
    const s = g.observe();
    assert.equal(s.enemies, 0);
    assert.equal(s.kills, 1);
    assert.equal(s.score, 20);
  },

  waveAndLevel(Engine) {
    const g = new Engine(1);
    for (let i = 0; i < 5; i += 1) {
      g.enemies.push({ type: 'walker', row: 0, x: 200, hp: 0, maxHp: 80, eating: false, flash: 0 });
    }
    g.tick(DT);
    let s = g.observe();
    assert.equal(s.kills, 5);
    assert.equal(s.wave, 1, 'wave = floor(kills/4)');
    assert.equal(s.level, 2, 'level up at 5 kills');
  },

  leakGameOver(Engine) {
    const g = new Engine(1);
    g.enemies.push({ type: 'walker', row: 0, x: 1, hp: 80, maxHp: 80, eating: false, flash: 0 });
    tickSeconds(g, 0.2);
    let s = g.observe();
    assert.equal(s.gameOver, true);
    assert.equal(s.phase, 'gameover');
    assert.ok(g.enemies[0].x < LEAK_X, 'leaks past the left edge');
    // Terminal state is frozen: defense actions are rejected and gameplay fields
    // do not drift while the wall clock still advances.
    const gameplay = () => {
      const o = g.observe();
      return JSON.stringify({ ...o, time: 0 });
    };
    const frozen = gameplay();
    assert.equal(g.click(cellPoint(0, 0).x, cellPoint(0, 0).y), false);
    const card0 = cardPoint(0);
    assert.equal(g.click(card0.x, card0.y), false, 'no selection after game over');
    tickSeconds(g, 1);
    assert.equal(gameplay(), frozen);
  },

  restart(Engine) {
    const g = new Engine(7);
    place(g, 0, 0, 0);
    // Consume RNG by letting spawns happen, then force a game over.
    tickSeconds(g, 10);
    assert.ok(g.enemies.length > 0, 'spawns occurred before restart');
    // Make sun differ from the start value so reset must restore it.
    g.sun = 999;
    g.enemies.push({ type: 'walker', row: 0, x: 1, hp: 80, maxHp: 80, eating: false, flash: 0 });
    tickSeconds(g, 0.2);
    assert.equal(g.observe().gameOver, true);
    g.reset(7);
    const s = g.observe();
    assert.equal(s.sun, START_SUN);
    assert.equal(s.score, 0);
    assert.equal(s.level, 1);
    assert.equal(s.plants, 0);
    assert.equal(s.gameOver, false);
    // Reset restores the RNG stream: same spawns as a fresh instance.
    const fresh = new Engine(7);
    tickSeconds(g, 20);
    tickSeconds(fresh, 20);
    assert.deepEqual(g.enemies.map(e => [e.row, e.type]), fresh.enemies.map(e => [e.row, e.type]));
  },

  snapshotRestore(Engine) {
    const g = new Engine(11);
    tickSeconds(g, 12);
    const snap = g.snapshot();
    const digestBefore = JSON.stringify(g.snapshot());
    const h = new Engine(11);
    h.restore(snap);
    assert.equal(JSON.stringify(h.snapshot()), digestBefore, 'restore reproduces state');
    const a = new Engine(11);
    a.restore(snap);
    tickSeconds(g, 5);
    tickSeconds(h, 5);
    assert.deepEqual(g.observe(), h.observe(), 'restored instance evolves identically');
    assert.deepEqual(g.enemies.map(e => [e.x, e.hp]), h.enemies.map(e => [e.x, e.hp]));
  },

  plantLifecycle(Engine) {
    const g = new Engine(1);
    place(g, 2, 0, 0); // wall-nut hp 420 at row 0 cell 0
    const cx = cellPoint(0, 0).x;
    const walker = { type: 'walker', row: 0, x: cx, hp: 80, maxHp: 80, eating: false, flash: 0 };
    g.enemies.push(walker);
    // 420 hp / 22 dps ~= 19.1 s; the plant must be removed once eaten.
    tickSeconds(g, 20);
    const plant = g.plants.find(p => p.row === 0 && p.col === 0);
    for (const enemy of g.enemies.slice()) {
      if (enemy.row === 0 && enemy.type === 'walker') enemy.x = 500; // keep it alive
    }
    assert.equal(plant, undefined, 'eaten plant is removed from the lawn');
  },

  blockingRowIsolation(Engine) {
    const g = new Engine(1);
    place(g, 2, 0, 0); // wall-nut on row 0
    const cx = cellPoint(0, 0).x;
    const walker = { type: 'walker', row: 1, x: cx, hp: 80, maxHp: 80, eating: false, flash: 0 };
    g.enemies.push(walker);
    tickSeconds(g, 0.5);
    assert.ok(walker.x < cx - 7, 'a plant only blocks its own row');
    const nut = g.plants.find(p => p.row === 0 && p.col === 0);
    assert.equal(nut.hp, 420, 'plant on another row is untouched');
  },

  multiRowDefense(Engine) {
    const g = new Engine(1);
    place(g, 2, 2, 0); // wall-nut row 2
    place(g, 1, 2, 1); // peashooter row 2
    g.enemies.push({ type: 'walker', row: 2, x: 400, hp: 80, maxHp: 80, eating: false, flash: 0 });
    for (let i = 0; i < 900 && g.observe().kills === 0; i += 1) g.tick(DT);
    assert.equal(g.observe().kills, 1, 'peashooter in lane kills an approaching walker');
    assert.ok(g.observe().score >= 20);
  },
};

/** Run every check against a GardenCore-compatible class. */
export function verifyGarden(Engine) {
  return Object.entries(CHECKS).map(([id, fn]) => {
    try {
      fn(Engine);
      return { id, status: 'passed' };
    } catch (error) {
      return {
        id,
        status: error && error.code === 'ERR_ASSERTION' ? 'behavior-failed' : 'invalid',
        reason: String(error && error.message || error).slice(0, 200),
      };
    }
  });
}

export const CHECK_IDS = Object.freeze(Object.keys(CHECKS));

if (process.argv[1] && process.argv[1].endsWith('garden-defense-oracle.mjs')) {
  // CLI: node scripts/garden-defense-oracle.mjs [module-or-class-file]
  const { pathToFileURL } = await import('node:url');
  const { default: path } = await import('node:path');
  const target = process.argv[2]
    || path.resolve(path.dirname(new URL(import.meta.url).pathname), '../workspace/reference-games/garden-defense/game.js');
  const mod = await import(pathToFileURL(path.resolve(target)).href);
  const Engine = mod.GardenCore;
  if (typeof Engine !== 'function') { console.error('no GardenCore export'); process.exit(2); }
  const rows = verifyGarden(Engine);
  console.log(JSON.stringify({ checks: rows }));
  if (rows.some((r) => r.status !== 'passed')) process.exitCode = 1;
}
