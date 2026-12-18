/** Offline preregistration and analysis. Does not send model requests. */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { frozenMission } from '../lib/game-environment/mission-001.mjs';

const digest = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const levels = new Map([
  ['read', 1],
  ['search', 1],
  ['patch', 1],
  ['build', 1],
  ['skills', 2],
  ['simulate', 3],
  ['replay', 3],
  ['public-report', 4],
  ['repair', 5],
]);
export function allow({ arm }, tool, prior) {
  if (
    !Number.isInteger(arm) ||
    arm < 0 ||
    arm > 5 ||
    !Number.isInteger(prior) ||
    prior < 0 ||
    !levels.has(tool)
  )
    return false;
  const limit = ['public-report', 'repair', 'skills'].includes(tool) ? 1 : 8;
  return arm >= levels.get(tool) && prior < limit;
}
export function design(randomization) {
  assert.ok(Number.isSafeInteger(randomization) && randomization > 0);
  const { files, contractSha } = frozenMission();
  const verifierSha = digest(
    [
      '../verifier/mission-001.mjs',
      '../sandbox/scoped-browser.cjs',
      '../sandbox/scoped-protocol.cjs',
      './verify-pilot.mjs',
    ].map((name) => fs.readFileSync(new URL(name, import.meta.url), 'utf8')),
  );
  const common = {
    phase: 'pilot',
    task: 'mission-001',
    randomization,
    contractSha,
    sourceSha: digest(files),
    verifierSha,
    model: 'iagent/standard',
    temperature: 0.2,
    maxCalls: 2,
    maxTokens: 120000,
    deadlineMs: 600000,
  };
  return [1, 2, 3].flatMap((seed) =>
    [0, 1, 2, 3, 4, 5]
      .map((arm) => {
        const trial = { ...common, seed, arm };
        return { ...trial, id: digest(trial) };
      })
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
  );
}
function wilson(k, n) {
  const z = 1.959963984540054,
    p = k / n,
    den = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / den,
    half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}
function paired(a, b) {
  let wins = 0,
    losses = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Number(b[i].status === 'PASS') - Number(a[i].status === 'PASS');
    if (d === 1) wins++;
    if (d === -1) losses++;
  }
  const n = wins + losses;
  let term = 2 ** -n,
    tail = term;
  for (let i = 1; i <= Math.min(wins, losses); i++) {
    term *= (n - i + 1) / i;
    tail += term;
  }
  const p = Math.min(1, 2 * tail);
  return { wins, losses, effect: (wins - losses) / a.length, p, bonferroni: Math.min(1, 5 * p) };
}
export function report(plan, results) {
  assert.deepEqual(plan, design(plan[0].randomization));
  const byId = new Map(results.map((r) => [r.id, r]));
  assert.equal(results.length, plan.length);
  assert.equal(byId.size, plan.length);
  const arms = Array.from({ length: 6 }, () => []);
  for (const t of plan) {
    const row = byId.get(t.id);
    assert.equal(row?.verifierSha, t.verifierSha);
    assert.ok(
      [
        'PASS',
        'FAIL',
        'TIMEOUT',
        'CANCELLED',
        'INFRASTRUCTURE',
        'PROVIDER',
        'BUDGET',
        'AUTHORIZATION',
        'UNKNOWN',
      ].includes(row.status),
    );
    assert.ok(Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= 0);
    assert.ok(row.tokens === null || (Number.isSafeInteger(row.tokens) && row.tokens >= 0));
    assert.ok(row.cost === null || (Number.isFinite(row.cost) && row.cost >= 0));
    if (row.status === 'PASS')
      assert.ok(row.elapsedMs <= t.deadlineMs && row.tokens !== null && row.tokens <= t.maxTokens);
    arms[t.arm].push(row);
  }
  const groups = arms.map((rows, arm) => {
    const n = rows.length,
      counts = {};
    for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
    const successes = counts.PASS ?? 0;
    const perSuccess = (k) =>
      successes && rows.every((r) => r[k] !== null)
        ? rows.reduce((sum, r) => sum + r[k], 0) / successes
        : null;
    const times = rows
      .filter((r) => r.status === 'PASS')
      .map((r) => r.elapsedMs)
      .sort((a, b) => a - b);
    return {
      arm,
      n,
      counts,
      rate: successes / n,
      interval: wilson(successes, n),
      tokensPerSuccess: perSuccess('tokens'),
      costPerSuccess: perSuccess('cost'),
      censored: n - successes,
      successfulMs: [0.25, 0.5, 0.75, 0.95].map((q) => times[Math.ceil(q * successes) - 1] ?? null),
    };
  });
  return { groups, paired: arms.slice(1).map((arm, i) => ({ from: i, to: i + 1, ...paired(arms[i], arm) })) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const plan = design(20261218);
  console.log(
    JSON.stringify(
      process.argv[2] ? report(plan, JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))) : plan,
      null,
      2,
    ),
  );
}
