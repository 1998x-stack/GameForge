import assert from 'node:assert/strict';
import { test } from 'node:test';
import { design, report, allow } from './benchmark-pilot.mjs';

test('matched pilot randomizes six arms per block with one final verifier', () => {
  const plan = design(73);
  assert.deepEqual(plan, design(73));
  assert.notDeepEqual(
    plan.map((t) => t.arm),
    design(74).map((t) => t.arm),
  );
  assert.equal(plan.length, 18);
  assert.equal(new Set(plan.map((t) => t.id)).size, 18);
  assert.equal(new Set(plan.map((t) => t.verifierSha)).size, 1);
  for (const seed of [1, 2, 3])
    assert.deepEqual(
      plan
        .filter((t) => t.seed === seed)
        .map((t) => t.arm)
        .sort(),
      [0, 1, 2, 3, 4, 5],
    );
  for (const t of plan) {
    assert.equal(allow(t, 'build', 0), t.arm >= 1);
    assert.equal(allow(t, 'replay', 0), t.arm >= 3);
    assert.equal(allow(t, 'public-report', 0), t.arm >= 4);
    assert.equal(allow(t, 'repair', 0), t.arm === 5);
    for (const name of ['approve', 'hidden', 'shell', 'network', 'publish'])
      assert.equal(allow(t, name, 0), false);
    assert.equal(allow(t, 'public-report', 1), false);
  }
});
test('retain failures, reject duplicates and missing attempts, paired analysis counts all starts', () => {
  const plan = design(73);
  const results = plan.map((t) => ({
    id: t.id,
    verifierSha: t.verifierSha,
    status: t.arm === 5 ? 'PASS' : 'TIMEOUT',
    tokens: t.arm === 5 ? 100 : null,
    cost: null,
    elapsedMs: 1,
  }));
  const output = report(plan, results);
  assert.equal(output.groups[0].counts.TIMEOUT, 3);
  assert.equal(output.groups[5].rate, 1);
  assert.ok(output.groups[5].interval[0] < 1);
  assert.equal(output.groups[5].costPerSuccess, null);
  assert.equal(output.paired[4].effect, 1);
  assert.equal(output.paired[4].p, 0.25);
  assert.throws(() => report(plan, results.slice(1)));
  assert.throws(() => report(plan, [...results.slice(1), results[1]]));
  assert.throws(() =>
    report(
      plan,
      results.map((r) => ({ ...r, verifierSha: 'incorrect' })),
    ),
  );
});
