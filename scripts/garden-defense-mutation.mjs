/** Trusted Garden Defense mutation gate.
 * Predeclared semantic defects are applied to a temporary copy of the
 * reference game.js (never to a user workspace) and judged only by the
 * independent oracle in scripts/garden-defense-oracle.mjs.
 * Usage: node scripts/garden-defense-mutation.mjs [report.json]
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reference = path.join(root, 'workspace/reference-games/garden-defense/game.js');
const oracle = path.join(root, 'scripts/garden-defense-oracle.mjs');
const hash = (s) => createHash('sha256').update(s).digest('hex');

// [id, targetCheck, critical, original, replacement]
// Every anchor must appear exactly once in the reference source.
const mutants = [
  // ── Placement, economy and card selection ────────────────
  ['place-cost-omitted', 'placement', true,
    'this.sun -= plant.cost;', 'this.sun -= 0;'],
  ['duplicate-tile-allowed', 'placement', true,
    'if (this.plants.some((item) => item.row === row && item.col === col)) return false;', ''],
  ['insufficient-sun-allowed', 'insuffientSun', true,
    'if (this.sun < plant.cost) return false;', 'if (false) return false;'],
  ['card-select-noop', 'cardSelect', true,
    'this.selected = index;', 'this.selected = this.selected;'],
  ['place-score-omitted', 'placement', false,
    'this.score += RULES.PLACE_SCORE;', 'this.score += 0;'],
  ['plants-placed-not-counted', 'placement', false,
    'this.plantsPlaced += 1;', ''],
  ['sunflower-no-yield', 'sunflowerYield', true,
    'this.sun += RULES.SUNFLOWER_YIELD;\n          p.flash = 0.3;', 'p.flash = 0.3;'],
  ['sunflower-first-timer-zero', 'sunflowerYield', false,
    "timer: plant.id === 'sunflower' ? RULES.SUNFLOWER_FIRST : 0", 'timer: 0'],
  ['sky-sun-omitted', 'skySun', true,
    'this.skyTimer = RULES.SKY_TIMER;\n      this.sun += RULES.SUNFLOWER_YIELD;', 'this.skyTimer = RULES.SKY_TIMER;'],
  // ── Spawning, navigation and determinism ─────────────────
  ['spawn-timer-immediate', 'spawnTiming', false,
    'this.spawnTimer = RULES.SPAWN_FIRST;', 'this.spawnTimer = 0;'],
  ['spawn-x-wrong', 'spawnTiming', false,
    'x: GARDEN.LAWN_X + GARDEN.LAWN_W + RULES.SPAWN_RIGHT_OFFSET,', 'x: GARDEN.LAWN_X + GARDEN.LAWN_W,'],
  ['seed-ignored', 'seedDeterminism', true,
    'this.rng.seed = seed;\n    this.rng.reset();', 'this.rng.seed = GARDEN.SEED;\n    this.rng.reset();'],
  ['spawn-row-fixed', 'spawnRowsVary', false,
    'const row = this.rng.range(0, GARDEN.ROWS - 1);', 'const row = this.rng.range(0, 0);'],
  ['zombie-hp-wrong', 'zombieStats', false,
    'hp: stats.hp, maxHp: stats.hp,', 'hp: 999, maxHp: 999,'],
  ['enemy-speed-zero', 'enemyMovement', true,
    'enemy.x -= ZOMBIES[enemy.type].speed * dt;', 'enemy.x -= 0;'],
  ['enemy-speed-double', 'enemyMovement', false,
    'enemy.x -= ZOMBIES[enemy.type].speed * dt;', 'enemy.x -= ZOMBIES[enemy.type].speed * 2 * dt;'],
  // ── Blocking and damage ordering ─────────────────────────
  ['blocking-disabled', 'blockingAndEating', true,
    'if (blocker) {', 'if (false) {'],
  ['eating-dps-zero', 'blockingAndEating', true,
    'blocker.hp -= ZOMBIES[enemy.type].dps * dt;', 'blocker.hp -= 0;'],
  ['block-row-isolation-broken', 'blockingRowIsolation', false,
    'if (p.row !== enemy.row) continue;', ''],
  ['plant-not-removed', 'plantLifecycle', false,
    'this.plants = this.plants.filter((p) => p.hp > 0);', ''],
  // ── Projectile combat ────────────────────────────────────
  ['pea-damage-zero', 'peaCollisionDamage', true,
    'hit.hp -= pea.damage;', 'hit.hp -= 0;'],
  ['pea-row-isolation-broken', 'peaRowIsolation', true,
    'if (enemy.row !== pea.row || enemy.hp <= 0) continue;', 'if (enemy.hp <= 0) continue;'],
  ['pea-speed-double', 'peaTravel', false,
    'pea.x += RULES.PEA_SPEED * dt;', 'pea.x += RULES.PEA_SPEED * 2 * dt;'],
  ['peashooter-always-fire', 'peashooterFire', false,
    '(e) => e.row === p.row && e.hp > 0 && e.x > center.x - RULES.PEA_TARGET_BEHIND,', '(e) => true,'],
  // ── Scoring, progression and terminal state ──────────────
  ['kill-score-zero', 'killScoring', true,
    'this.score += RULES.KILL_SCORE;', 'this.score += 0;'],
  ['kills-not-counted', 'killScoring', true,
    'this.kills += 1;', ''],
  ['wave-frozen', 'waveAndLevel', false,
    'this.wave = Math.floor(this.kills / RULES.WAVE_SIZE);', 'this.wave = 0;'],
  ['level-never-up', 'waveAndLevel', true,
    'if (this.kills >= threshold) {', 'if (false) {'],
  ['leak-no-gameover', 'leakGameOver', true,
    'if (enemy.x < GARDEN.LAWN_X + RULES.ENEMY_LEAK_X) {', 'if (false) {'],
  ['gameover-state-lie', 'leakGameOver', false,
    "this.state = 'gameover';", "this.state = 'playing';"],
  ['click-after-gameover', 'leakGameOver', false,
    'click(x, y) {\n    if (this.gameOver) return false;', 'click(x, y) {\n    if (false) return false;'],
  // ── Restart and snapshot integrity ───────────────────────
  ['restart-sun-not-restored', 'restart', true,
    'this.sun = GARDEN.START_SUN;', 'this.sun = this.sun ?? GARDEN.START_SUN;'],
  ['restart-rng-not-reset', 'restart', false,
    'this.rng.reset();', ''],
  ['snapshot-rng-not-restored', 'snapshotRestore', true,
    'this.rng.state = s.rngState;', ''],
  ['snapshot-sun-ignored', 'snapshotRestore', false,
    'this.sun = s.sun;', 'this.sun = GARDEN.START_SUN;'],
  // ── Deceptive instrumentation ────────────────────────────
  ['observe-sun-constant', 'skySun', false,
    '      sun: this.sun,\n      score: this.score,', '      sun: 150,\n      score: this.score,'],
  ['observe-gameover-hidden', 'leakGameOver', false,
    '      level: this.level,\n      gameOver: this.gameOver,', '      level: this.level,\n      gameOver: false,'],
];

function run(file) {
  const compile = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', timeout: 5000, maxBuffer: 1024 * 1024 });
  if (compile.status !== 0 || compile.error) return { status: 'invalid', reason: 'compile-or-timeout' };
  const result = spawnSync(process.execPath, [oracle, file], { encoding: 'utf8', timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
  if (result.status !== 0 || result.error) {
    // The oracle CLI exits 1 when checks fail; a JSON envelope is still valid.
    if (!result.stdout) return { status: 'invalid', reason: 'oracle-process-error' };
  }
  try {
    const { checks } = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.ok(Array.isArray(checks) && checks.length >= 20);
    if (checks.some((c) => c.status === 'invalid')) return { status: 'invalid', reason: 'unexpected-runtime-error' };
    return { status: 'executed', checks };
  } catch {
    return { status: 'invalid', reason: 'invalid-oracle-envelope' };
  }
}

const source = fs.readFileSync(reference, 'utf8');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'garden-defense-mutants-'));

try {
  const baseline = run(reference);
  assert.equal(baseline.status, 'executed', 'baseline must run');
  assert.ok(baseline.checks.every((c) => c.status === 'passed'), 'baseline oracle failed');

  const rows = [];
  for (const [id, target, critical, from, to] of mutants) {
    const occurrences = source.split(from).length - 1;
    assert.equal(occurrences, 1, 'Mutation anchor must be unique: ' + id);
    const changed = source.replace(from, () => to);
    if (changed === source) { rows.push({ id, target, critical, status: 'invalid', reason: 'no-op' }); continue; }
    const file = path.join(directory, id + '.js');
    fs.writeFileSync(file, changed, { flag: 'wx' });
    const result = run(file);
    const targeted = result.checks?.find((c) => c.id === target);
    const failedChecks = result.checks?.filter((c) => c.status === 'behavior-failed').map((c) => c.id) ?? [];
    let status;
    if (result.status === 'invalid') status = 'invalid';
    else if (targeted?.status === 'behavior-failed') status = 'killed';
    // A mutant whose declared target check still passes only breaks something
    // else: record it as collateral so a target miss can never be counted as a
    // kill (critical misses must stay visible).
    else if (failedChecks.length > 0) status = 'collateral';
    else status = 'survived';
    rows.push({
      id, target, critical, sha256: hash(changed), status, failedChecks,
      ...(result.reason ? { reason: result.reason } : {}),
    });
  }

  const valid = rows.filter((r) => r.status !== 'invalid');
  const killed = rows.filter((r) => r.status === 'killed');
  const criticalMisses = rows.filter((r) => r.critical && r.status !== 'killed').map((r) => r.id);
  const score = valid.length ? killed.length / valid.length : 0;
  const report = {
    schemaVersion: 1,
    scope: 'garden-defense-reference-core',
    sourceSha256: hash(source),
    oracleSha256: hash(fs.readFileSync(oracle, 'utf8')),
    baselineChecks: baseline.checks.length,
    total: rows.length,
    valid: valid.length,
    invalid: rows.filter((r) => r.status === 'invalid').map((r) => r.id),
    killed: killed.length,
    survived: rows.filter((r) => r.status === 'survived').map((r) => r.id),
    collateral: rows.filter((r) => r.status === 'collateral').map((r) => r.id),
    mutationScore: score,
    criticalMisses,
    rows,
  };
  const output = process.argv[2];
  if (output) fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({
    total: report.total, valid: report.valid, killed: report.killed,
    survived: report.survived, collateral: report.collateral, invalid: report.invalid,
    mutationScore: report.mutationScore, criticalMisses: report.criticalMisses,
  }, null, 2));
  if (valid.length < 25 || score < 0.9 || criticalMisses.length) process.exitCode = 1;
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
