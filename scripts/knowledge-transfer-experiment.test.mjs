import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  canonicalJson,
  loadPreregistration,
  planTrials,
  runDryRun,
  runLiveBlocked,
  summarize,
  validatePreregistration,
  validateResult,
  wilsonInterval,
} from './knowledge-transfer-experiment.mjs';

const root = process.cwd();
const preregPath = path.join(root, 'experiments/knowledge-transfer/preregistration.json');
const { data: prereg, sha256: preregSha } = loadPreregistration(preregPath);

test('preregistration is complete and arms A/B/C have distinct configurations', () => {
  assert.equal(validatePreregistration(prereg, { root }).ok, true);
  assert.deepEqual(prereg.arms.map((arm) => arm.id).sort(), ['A', 'B', 'C']);
  const configurations = prereg.arms.map((arm) => canonicalJson(arm.configuration));
  assert.equal(new Set(configurations).size, 3, 'arm configurations must be distinct');
  assert.equal(prereg.model, 'iagent/standard');
  assert.equal(prereg.provider, 'iagent');
  assert.ok(Array.isArray(prereg.tasks) && prereg.tasks.length >= 3);
  assert.ok(Array.isArray(prereg.seeds) && prereg.seeds.length >= 3);
  assert.ok(prereg.minTrialsPerArm >= 1);
  assert.ok(prereg.budgets.maxTokensPerTrial > 0);
  assert.ok(prereg.budgets.maxTotalTokens > 0);
  assert.equal(prereg.budgets.budgetApprovalRequired, true);
  assert.equal(prereg.antiFabrication.blockedPolicy.length > 20, true);

  const duplicated = structuredClone(prereg);
  duplicated.arms[1].configuration = structuredClone(duplicated.arms[2].configuration);
  const duplicateResult = validatePreregistration(duplicated, { root });
  assert.equal(duplicateResult.ok, false);
  assert.match(duplicateResult.errors.join('\n'), /same configuration|distinct/i);

  const missing = structuredClone(prereg);
  delete missing.seeds;
  assert.equal(validatePreregistration(missing, { root }).ok, false);

  const duplicateSeed = structuredClone(prereg);
  duplicateSeed.seeds = [1, 1, 2];
  assert.equal(validatePreregistration(duplicateSeed, { root }).ok, false);

  const missingVerifier = structuredClone(prereg);
  missingVerifier.tasks[0].verifier = 'scripts/does-not-exist.mjs';
  assert.equal(validatePreregistration(missingVerifier, { root }).ok, false);
});

test('paired plan covers every task, seed and arm exactly once deterministically', () => {
  const plan = planTrials(prereg);
  assert.equal(plan.length, prereg.tasks.length * prereg.seeds.length * prereg.arms.length);
  assert.deepEqual(plan, planTrials(prereg));
  assert.equal(new Set(plan.map((trial) => trial.id)).size, plan.length);
  for (const task of prereg.tasks) {
    for (const seed of prereg.seeds) {
      for (const arm of prereg.arms) {
        const matches = plan.filter(
          (trial) => trial.task === task.id && trial.seed === seed && trial.arm === arm.id,
        );
        assert.equal(matches.length, 1, `missing ${task.id}/${seed}/${arm.id}`);
      }
    }
  }
  for (const arm of prereg.arms) {
    assert.ok(plan.filter((trial) => trial.arm === arm.id).length >= prereg.minTrialsPerArm);
  }
  const counts = new Map();
  for (const trial of plan) {
    const key = `${trial.task}/${trial.seed}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  assert.ok([...counts.values()].every((count) => count === prereg.arms.length));
  // Ordering is deterministic from preregistered hash, not insertion order.
  const hashes = plan.map((trial) => trial.order);
  assert.deepEqual(hashes, [...hashes].sort());
  // Budgets are attached to every trial.
  for (const trial of plan) {
    assert.equal(trial.budget.maxModelCalls, prereg.budgets.maxModelCallsPerTrial);
    assert.equal(trial.budget.maxTokens, prereg.budgets.maxTokensPerTrial);
  }
});

test('Wilson 95% intervals match known values and reject bad inputs', () => {
  assert.equal(wilsonInterval(0, 0), null);
  const [z0Low, z0High] = wilsonInterval(0, 10);
  assert.equal(z0Low, 0);
  assert.ok(Math.abs(z0High - 0.2775) < 0.001, `0/10 high=${z0High}`);
  const [z10Low, z10High] = wilsonInterval(10, 10);
  assert.ok(Math.abs(z10Low - 0.7225) < 0.001, `10/10 low=${z10Low}`);
  assert.ok(Math.abs(z10High - 1) < 1e-9, `10/10 high=${z10High}`);
  const [midLow, midHigh] = wilsonInterval(5, 10);
  assert.ok(Math.abs(midLow - 0.2366) < 0.001, `5/10 low=${midLow}`);
  assert.ok(Math.abs(midHigh - 0.7634) < 0.001, `5/10 high=${midHigh}`);
  assert.throws(() => wilsonInterval(-1, 10));
  assert.throws(() => wilsonInterval(11, 10));
  assert.throws(() => wilsonInterval(1, 0));
  assert.throws(() => wilsonInterval(1.5, 10));
});

test('summary keeps failures in the denominator, reports quantiles and handles zero samples', () => {
  const rows = [
    { arm: 'A', status: 'PASS', tokens: 100, cost: 0.5, modelCalls: 1 },
    { arm: 'A', status: 'FAIL', tokens: 200, cost: 1.0, modelCalls: 1 },
    { arm: 'A', status: 'TIMEOUT', tokens: null, cost: null, modelCalls: 1 },
    { arm: 'A', status: 'BLOCKED', tokens: null, cost: null, modelCalls: 0, blockedReason: 'budget-not-approved' },
    { arm: 'C', status: 'BLOCKED', tokens: null, cost: null, modelCalls: 0, blockedReason: 'budget-not-approved' },
  ];
  const summary = summarize(prereg, rows);
  const a = summary.byArm.A;
  assert.equal(a.n, 4);
  assert.equal(a.started, 3);
  assert.equal(a.blocked, 1);
  assert.equal(a.successes, 1);
  assert.ok(Math.abs(a.successRate - 1 / 3) < 1e-12);
  assert.deepEqual(a.counts, {
    PASS: 1, FAIL: 1, TIMEOUT: 1, BLOCKED: 1, INFRASTRUCTURE: 0, PROVIDER: 0, BUDGET: 0, AUTHORIZATION: 0, UNKNOWN: 0,
  });
  assert.ok(a.wilson95[0] < a.successRate && a.wilson95[1] > a.successRate);
  assert.equal(a.tokens.measured, 2);
  assert.equal(a.tokens.missing, 2);
  assert.equal(a.tokens.median, 150);
  assert.equal(a.tokens.p95, 200);
  assert.equal(a.cost.measured, 2);
  assert.equal(a.cost.median, 0.75);
  assert.equal(a.cost.p95, 1);
  assert.equal(a.modelCalls, 3);

  const b = summary.byArm.B; // zero trials assigned
  assert.equal(b.n, 0);
  assert.equal(b.started, 0);
  assert.equal(b.successRate, null);
  assert.equal(b.wilson95, null);
  assert.equal(b.tokens.median, null);
  assert.equal(b.tokens.p95, null);
  assert.equal(b.cost.median, null);
  assert.equal(b.cost.p95, null);
  assert.deepEqual(b.counts, {
    PASS: 0, FAIL: 0, TIMEOUT: 0, BLOCKED: 0, INFRASTRUCTURE: 0, PROVIDER: 0, BUDGET: 0, AUTHORIZATION: 0, UNKNOWN: 0,
  });

  const c = summary.byArm.C;
  assert.equal(c.n, 1);
  assert.equal(c.started, 0);
  assert.equal(c.blocked, 1);
  assert.equal(c.successRate, null);
  assert.equal(c.wilson95, null);

  // Cost missing in every trial is reported explicitly, not zero-filled.
  const noCost = summarize(prereg, [
    { arm: 'A', status: 'PASS', tokens: 50, cost: null, modelCalls: 1 },
  ]);
  assert.equal(noCost.byArm.A.cost.measured, 0);
  assert.equal(noCost.byArm.A.cost.missing, 1);
  assert.equal(noCost.byArm.A.cost.median, null);
  assert.equal(noCost.byArm.A.tokens.median, 50);
});

test('dry-run runner produces a deterministic labeled stub result that validates', () => {
  const first = runDryRun(prereg, preregSha);
  const second = runDryRun(prereg, preregSha);
  assert.equal(canonicalJson(first), canonicalJson(second));
  assert.equal(first.schemaVersion, 1);
  assert.equal(first.experimentId, prereg.experimentId);
  assert.equal(first.preregistrationSha256, preregSha);
  assert.equal(first.mode, 'dry-run-stub');
  assert.equal(first.stub, true);
  assert.match(first.classification, /stub/i);
  assert.match(first.classification, /NOT real/i);
  assert.equal(first.modelCalls, 0);
  assert.equal(first.trials.length, planTrials(prereg).length);
  assert.ok(first.trials.every((trial) => trial.stub === true));
  assert.ok(first.trials.some((trial) => trial.status === 'PASS'));
  assert.ok(first.trials.some((trial) => trial.status !== 'PASS'));
  const validation = validateResult(first, prereg, preregSha);
  assert.equal(validation.ok, true, validation.errors.join('\n'));
});

test('live runner records explicit BLOCKED trials instead of fabricating results', () => {
  const blocked = runLiveBlocked(prereg, preregSha);
  assert.equal(blocked.mode, 'live-blocked');
  assert.equal(blocked.stub, false);
  assert.equal(blocked.classification.includes('no real trials executed'), true);
  assert.equal(blocked.trials.length, planTrials(prereg).length);
  assert.ok(blocked.trials.every((trial) => trial.status === 'BLOCKED'));
  assert.ok(blocked.trials.every((trial) => trial.modelCalls === 0));
  assert.ok(blocked.trials.every((trial) => trial.tokens === null && trial.cost === null));
  assert.ok(blocked.trials.every((trial) => typeof trial.blockedReason === 'string' && trial.blockedReason.length > 0));
  assert.equal(blocked.summary.byArm.A.started, 0);
  assert.equal(blocked.summary.byArm.A.successRate, null);
  assert.equal(blocked.summary.byArm.A.blocked, blocked.summary.byArm.A.n);
  assert.equal(blocked.summary.byArm.A.modelCalls, 0);
  assert.equal(validateResult(blocked, prereg, preregSha).ok, true);

  const noAuth = runLiveBlocked(prereg, preregSha, { budgetApproved: true, authorized: false });
  assert.equal(noAuth.trials[0].blockedReason, 'authorization-not-approved');
  const noBudget = runLiveBlocked(prereg, preregSha, { budgetApproved: false, authorized: true });
  assert.equal(noBudget.trials[0].blockedReason, 'budget-not-approved');
  const noExecutor = runLiveBlocked(prereg, preregSha, { budgetApproved: true, authorized: true });
  assert.equal(noExecutor.trials[0].blockedReason, 'live-executor-not-configured');
  assert.equal(validateResult(noExecutor, prereg, preregSha).ok, true);
});

test('result validation rejects missing fields, fabricated counts and tampered summaries', () => {
  const valid = runDryRun(prereg, preregSha);
  const expectInvalid = (mutate, pattern) => {
    const copy = structuredClone(valid);
    mutate(copy);
    const result = validateResult(copy, prereg, preregSha);
    assert.equal(result.ok, false, 'expected invalid result');
    if (pattern) assert.match(result.errors.join('\n'), pattern);
  };

  expectInvalid((copy) => { delete copy.trials[0].status; }, /status/);
  expectInvalid((copy) => { delete copy.summary; }, /summary/);
  expectInvalid((copy) => { delete copy.trials; }, /trials/);
  expectInvalid((copy) => { copy.trials[1].id = copy.trials[0].id; }, /duplicate|plan/i);
  expectInvalid((copy) => { copy.trials.pop(); }, /plan|missing|count/i);
  expectInvalid((copy) => { copy.trials.push(structuredClone(copy.trials[0])); }, /plan|duplicate|count/i);
  expectInvalid((copy) => { copy.summary.total += 1; }, /summary|total/i);
  expectInvalid((copy) => { copy.summary.byArm.A.n += 5; }, /summary|byArm|\.n/i);
  expectInvalid((copy) => { copy.trials[0].status = copy.trials[0].status === 'PASS' ? 'FAIL' : 'PASS'; }, /summary|counts|success/i);
  expectInvalid((copy) => { copy.mode = 'live'; }, /mode|stub/i);
  expectInvalid((copy) => { copy.stub = false; }, /stub/i);
  expectInvalid((copy) => { copy.preregistrationSha256 = '0'.repeat(64); }, /preregistrationSha256/);
  expectInvalid((copy) => { copy.modelCalls = 1; }, /modelCalls/);
  expectInvalid((copy) => { copy.trials[0].tokens = -5; }, /tokens/);
  expectInvalid((copy) => { copy.trials[0].arm = 'Z'; }, /arm|plan/);

  const blocked = runLiveBlocked(prereg, preregSha);
  const fakePass = structuredClone(blocked);
  fakePass.trials[0].status = 'PASS';
  fakePass.trials[0].modelCalls = 1;
  fakePass.trials[0].tokens = 1200;
  assert.equal(validateResult(fakePass, prereg, preregSha).ok, false);
  const missingReason = structuredClone(blocked);
  delete missingReason.trials[0].blockedReason;
  assert.equal(validateResult(missingReason, prereg, preregSha).ok, false);
});

test('CLI dry-run, verify and explicit BLOCKED live entrypoints behave as documented', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-cli-'));
  try {
    const out = path.join(dir, 'dry.json');
    const dry = spawnSync(process.execPath,
      ['scripts/knowledge-transfer-experiment.mjs', '--dry-run', '--output', out],
      { cwd: root, encoding: 'utf8' });
    assert.equal(dry.status, 0, dry.stderr || dry.stdout);
    const generated = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(generated.mode, 'dry-run-stub');
    assert.equal(validateResult(generated, prereg, preregSha).ok, true);

    const verify = spawnSync(process.execPath,
      ['scripts/knowledge-transfer-experiment.mjs', '--verify', out],
      { cwd: root, encoding: 'utf8' });
    assert.equal(verify.status, 0, verify.stderr || verify.stdout);

    const tampered = path.join(dir, 'tampered.json');
    generated.summary.byArm.A.n += 1;
    fs.writeFileSync(tampered, JSON.stringify(generated));
    const bad = spawnSync(process.execPath,
      ['scripts/knowledge-transfer-experiment.mjs', '--verify', tampered],
      { cwd: root, encoding: 'utf8' });
    assert.notEqual(bad.status, 0);

    const blockedOut = path.join(dir, 'blocked.json');
    const live = spawnSync(process.execPath,
      ['scripts/knowledge-transfer-experiment.mjs', '--live', '--output', blockedOut],
      { cwd: root, encoding: 'utf8' });
    assert.equal(live.status, 3);
    const blocked = JSON.parse(fs.readFileSync(blockedOut, 'utf8'));
    assert.equal(blocked.mode, 'live-blocked');
    assert.ok(blocked.trials.every((trial) => trial.status === 'BLOCKED'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
