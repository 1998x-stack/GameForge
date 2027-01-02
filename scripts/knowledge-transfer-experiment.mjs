#!/usr/bin/env node
/**
 * Controlled A/B/C knowledge-transfer experiment machinery (GF-023 / WP10).
 *
 * It implements:
 *   - preregistration validation (distinct arms, task list, paired seeds,
 *     model id, budget caps, minimum trials, statistics and anti-fabrication)
 *   - deterministic paired trial planning
 *   - summary statistics: success rate + Wilson 95% CI over started trials,
 *     token/cost median and p95, failure category counts, paired sign tests
 *   - an offline deterministic stub runner (clearly labeled, NOT a real result)
 *   - an explicit BLOCKED live path when budget/authorization is absent; it
 *     never invents trials or model usage
 *   - result validation that recomputes the summary/plan and rejects missing
 *     fields, duplicate/missing trials or fabricated sample counts
 *
 * Usage:
 *   node scripts/knowledge-transfer-experiment.mjs --dry-run [--output FILE]
 *   node scripts/knowledge-transfer-experiment.mjs --live [--budget-approved]
 *        [--authorize-live] [--output FILE]
 *   node scripts/knowledge-transfer-experiment.mjs --verify FILE
 * Exit codes: 0 ok, 1 invalid, 2 usage error, 3 explicit BLOCKED live run.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const STATUSES = Object.freeze([
  'PASS', 'FAIL', 'TIMEOUT', 'BLOCKED', 'INFRASTRUCTURE', 'PROVIDER', 'BUDGET', 'AUTHORIZATION', 'UNKNOWN',
]);
const MODES = new Set(['dry-run-stub', 'live-blocked', 'live']);
const DEFAULT_PREREG = 'experiments/knowledge-transfer/preregistration.json';
const Z_95 = 1.959963984540054;

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** Stable JSON representation with recursively sorted object keys. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function loadPreregistration(filePath = DEFAULT_PREREG) {
  const resolved = path.resolve(filePath);
  const raw = fs.readFileSync(resolved);
  return { path: resolved, sha256: sha256(raw), data: JSON.parse(raw.toString('utf8')) };
}

function isTracked(root, relative) {
  try {
    execFileSync('git', ['-C', root, 'ls-files', '--error-unmatch', '--', relative], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return true;
  } catch {
    return false;
  }
}

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value + 'T00:00:00Z'));
}

/** Validate the preregistration contract. Returns { ok, errors }. */
export function validatePreregistration(prereg, { root = process.cwd() } = {}) {
  const errors = [];
  if (!prereg || typeof prereg !== 'object' || Array.isArray(prereg)) {
    return { ok: false, errors: ['preregistration must be a JSON object'] };
  }
  const required = [
    'schemaVersion', 'experimentId', 'title', 'registeredAt', 'hypothesis', 'arms', 'tasks',
    'seeds', 'model', 'provider', 'temperature', 'minTrialsPerArm', 'budgets',
    'randomization', 'statistics', 'antiFabrication',
  ];
  for (const field of required) {
    if (!(field in prereg)) errors.push(`missing required field "${field}"`);
  }
  if (prereg.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (typeof prereg.experimentId !== 'string' || prereg.experimentId.length < 4) {
    errors.push('experimentId must be a non-empty string');
  }
  if (typeof prereg.title !== 'string' || prereg.title.length < 8) errors.push('title is required');
  if (!validDate(prereg.registeredAt)) errors.push('registeredAt must be YYYY-MM-DD');
  if (typeof prereg.hypothesis !== 'string' || prereg.hypothesis.length < 20) {
    errors.push('hypothesis must describe the comparison');
  }
  if (typeof prereg.model !== 'string' || prereg.model.length < 3) errors.push('model id is required');
  if (!['iagent', 'deepseek'].includes(prereg.provider)) errors.push('provider must be iagent or deepseek');
  if (prereg.provider === 'iagent' && !String(prereg.model).includes('/')) {
    errors.push('iAgent model ids must contain a slash');
  }
  if (typeof prereg.temperature !== 'number' || !Number.isFinite(prereg.temperature) ||
      prereg.temperature < 0 || prereg.temperature > 2) {
    errors.push('temperature must be a finite number in [0, 2]');
  }

  // Arms: exactly A/B/C and every arm must carry a distinct configuration.
  if (!Array.isArray(prereg.arms) || prereg.arms.length !== 3) {
    errors.push('arms must define exactly three configurations (A/B/C)');
  } else {
    const ids = prereg.arms.map((arm) => arm?.id).sort();
    if (ids.join(',') !== 'A,B,C') errors.push('arm ids must be A, B and C');
    const seen = new Map();
    for (const [i, arm] of prereg.arms.entries()) {
      const where = `arms[${i}]${arm?.id ? `(${arm.id})` : ''}`;
      if (!arm || typeof arm !== 'object' || Array.isArray(arm)) {
        errors.push(`${where}: must be an object`);
        continue;
      }
      for (const field of ['id', 'name', 'description', 'knowledgeMode', 'configuration']) {
        if (!(field in arm)) errors.push(`${where}: missing "${field}"`);
      }
      if (typeof arm.name !== 'string' || !arm.name.trim()) errors.push(`${where}: name is required`);
      if (typeof arm.description !== 'string' || arm.description.length < 20) {
        errors.push(`${where}: description must explain the arm`);
      }
      const conf = arm.configuration;
      if (!conf || typeof conf !== 'object' || Array.isArray(conf)) {
        errors.push(`${where}: configuration must be an object`);
        continue;
      }
      if (!Array.isArray(conf.externalDocs)) errors.push(`${where}: externalDocs must be an array`);
      if (typeof conf.knowledgeIndex !== 'boolean') errors.push(`${where}: knowledgeIndex must be boolean`);
      if (typeof conf.linkedTests !== 'boolean') errors.push(`${where}: linkedTests must be boolean`);
      if (conf.indexPath !== null && typeof conf.indexPath !== 'string') {
        errors.push(`${where}: indexPath must be string or null`);
      }
      for (const doc of Array.isArray(conf.externalDocs) ? conf.externalDocs : []) {
        const relative = typeof doc === 'string' ? doc : '';
        if (!relative || relative.startsWith('/') || relative.includes('..')) {
          errors.push(`${where}: externalDocs entry must be a repository-relative path`);
        } else if (!fs.existsSync(path.resolve(root, relative))) {
          errors.push(`${where}: externalDocs file "${relative}" does not exist`);
        } else if (!isTracked(root, relative)) {
          errors.push(`${where}: externalDocs file "${relative}" is not tracked`);
        }
      }
      if (conf.knowledgeIndex) {
        if (typeof conf.indexPath !== 'string' || !fs.existsSync(path.resolve(root, conf.indexPath))) {
          errors.push(`${where}: knowledgeIndex requires an existing indexPath`);
        } else if (!isTracked(root, conf.indexPath)) {
          errors.push(`${where}: index "${conf.indexPath}" is not tracked`);
        }
        if (conf.linkedTests !== true) errors.push(`${where}: arm C must inject linked regression tests`);
      }
      const fingerprint = canonicalJson(conf);
      if (seen.has(fingerprint)) {
        errors.push(`${where}: arm ${arm.id} has the same configuration as arm ${seen.get(fingerprint)}; arms must be distinct and comparable`);
      } else {
        seen.set(fingerprint, arm.id);
      }
    }
    const byId = new Map((prereg.arms ?? []).map((arm) => [arm?.id, arm]));
    const a = byId.get('A'), b = byId.get('B'), c = byId.get('C');
    if (a && (a.configuration?.knowledgeIndex || (a.configuration?.externalDocs?.length ?? 0) > 0)) {
      errors.push('arm A must be the no-knowledge baseline');
    }
    if (b && (b.configuration?.knowledgeIndex || (b.configuration?.externalDocs?.length ?? 0) === 0)) {
      errors.push('arm B must provide generic docs without the knowledge index');
    }
    if (c && !c.configuration?.knowledgeIndex) errors.push('arm C must use the knowledge index');
  }

  // Tasks: concrete prompts with existing, tracked verifier files.
  if (!Array.isArray(prereg.tasks) || prereg.tasks.length < 1) {
    errors.push('tasks must contain at least one task');
  } else {
    const taskIds = new Set();
    for (const [i, task] of prereg.tasks.entries()) {
      const where = `tasks[${i}]${task?.id ? `(${task.id})` : ''}`;
      if (!task || typeof task !== 'object' || Array.isArray(task)) {
        errors.push(`${where}: must be an object`);
        continue;
      }
      if (typeof task.id !== 'string' || !/^[a-z0-9][a-z0-9-]{2,79}$/.test(task.id)) {
        errors.push(`${where}: id must be lowercase kebab-case`);
      } else if (taskIds.has(task.id)) {
        errors.push(`${where}: duplicate task id`);
      } else {
        taskIds.add(task.id);
      }
      if (typeof task.title !== 'string' || task.title.length < 5) errors.push(`${where}: title is required`);
      if (typeof task.prompt !== 'string' || task.prompt.length < 30) {
        errors.push(`${where}: prompt must be a concrete task statement`);
      }
      if (typeof task.successCriteria !== 'string' || task.successCriteria.length < 10) {
        errors.push(`${where}: successCriteria is required`);
      }
      if (typeof task.verifier !== 'string' || !task.verifier) {
        errors.push(`${where}: verifier path is required`);
      } else if (!fs.existsSync(path.resolve(root, task.verifier))) {
        errors.push(`${where}: verifier "${task.verifier}" does not exist`);
      } else if (!isTracked(root, task.verifier)) {
        errors.push(`${where}: verifier "${task.verifier}" is not tracked`);
      }
    }
  }

  // Seeds and minimum samples.
  if (!Array.isArray(prereg.seeds) || prereg.seeds.length < 1) {
    errors.push('seeds must be a non-empty array');
  } else {
    const seeds = new Set();
    for (const seed of prereg.seeds) {
      if (!Number.isSafeInteger(seed) || seed < 0) errors.push(`seed ${JSON.stringify(seed)} must be a non-negative integer`);
      if (seeds.has(seed)) errors.push(`duplicate seed ${seed}`);
      seeds.add(seed);
    }
  }
  if (!Number.isSafeInteger(prereg.minTrialsPerArm) || prereg.minTrialsPerArm < 1) {
    errors.push('minTrialsPerArm must be a positive integer');
  } else if (Array.isArray(prereg.tasks) && Array.isArray(prereg.seeds) &&
      prereg.tasks.length * prereg.seeds.length < prereg.minTrialsPerArm) {
    errors.push('task × seed pairs cannot satisfy minTrialsPerArm');
  }

  // Budgets.
  const budgets = prereg.budgets;
  if (!budgets || typeof budgets !== 'object' || Array.isArray(budgets)) {
    errors.push('budgets must be an object');
  } else {
    for (const field of ['maxModelCallsPerTrial', 'maxTokensPerTrial', 'maxTotalTokens']) {
      if (!Number.isSafeInteger(budgets[field]) || budgets[field] < 1) {
        errors.push(`budgets.${field} must be a positive integer`);
      }
    }
    if (budgets.budgetApprovalRequired !== true) {
      errors.push('budgets.budgetApprovalRequired must be true for a real experiment');
    }
    if (Array.isArray(prereg.arms) && Array.isArray(prereg.tasks) && Array.isArray(prereg.seeds) &&
        Number.isSafeInteger(budgets.maxTokensPerTrial) && Number.isSafeInteger(budgets.maxTotalTokens)) {
      const planned = prereg.arms.length * prereg.tasks.length * prereg.seeds.length;
      if (budgets.maxTotalTokens < planned * budgets.maxTokensPerTrial) {
        errors.push('budgets.maxTotalTokens cannot cover every planned trial');
      }
    }
  }

  if (!prereg.randomization || prereg.randomization.pairedBySeed !== true) {
    errors.push('randomization.pairedBySeed must be true');
  } else if (typeof prereg.randomization.order !== 'string' || !prereg.randomization.order) {
    errors.push('randomization.order must describe deterministic ordering');
  }
  const stats = prereg.statistics;
  if (!stats || stats.successInterval !== 'wilson' || stats.confidence !== 0.95) {
    errors.push('statistics must declare Wilson 95% intervals');
  }
  if (!Array.isArray(stats?.quantiles) || !stats.quantiles.includes('median') || !stats.quantiles.includes('p95')) {
    errors.push('statistics.quantiles must include median and p95');
  }
  if (!stats?.pairedTest || !stats?.multipleComparisons) {
    errors.push('statistics must declare paired test and multiple comparison policy');
  }
  const anti = prereg.antiFabrication;
  if (!anti || typeof anti.blockedPolicy !== 'string' || anti.blockedPolicy.length < 20 ||
      typeof anti.stubPolicy !== 'string' || anti.stubPolicy.length < 20 ||
      typeof anti.denominator !== 'string' || anti.denominator.length < 20) {
    errors.push('antiFabrication must document blocked, stub and denominator policies');
  }
  return { ok: errors.length === 0, errors };
}

/** Deterministic paired plan: every task x seed x arm exactly once. */
export function planTrials(prereg) {
  const rows = [];
  for (const task of prereg.tasks) {
    for (const seed of prereg.seeds) {
      for (const arm of prereg.arms) {
        const order = sha256(`${prereg.experimentId}|${task.id}|${seed}|${arm.id}`);
        rows.push({
          id: sha256(`trial|${prereg.experimentId}|${task.id}|${seed}|${arm.id}`),
          arm: arm.id,
          task: task.id,
          seed,
          order,
          budget: {
            maxModelCalls: prereg.budgets.maxModelCallsPerTrial,
            maxTokens: prereg.budgets.maxTokensPerTrial,
          },
        });
      }
    }
  }
  return rows.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
}

/** Wilson score interval for a binomial proportion; null for an empty sample. */
export function wilsonInterval(successes, n, z = Z_95) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('Wilson n must be a non-negative integer');
  if (!Number.isSafeInteger(successes) || successes < 0 || successes > n) {
    throw new Error('Wilson successes must be an integer in [0, n]');
  }
  if (n === 0) return null;
  const p = successes / n;
  const den = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

function median(sorted) {
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function p95(sorted) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)];
}

function metricSummary(values, total) {
  const measured = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  measured.sort((a, b) => a - b);
  return {
    measured: measured.length,
    missing: total - measured.length,
    median: median(measured),
    p95: p95(measured),
  };
}

function exactPairedP(wins, losses) {
  const n = wins + losses;
  if (n === 0) return null;
  const k = Math.min(wins, losses);
  let term = 2 ** -n;
  let tail = term;
  for (let i = 1; i <= k; i += 1) {
    term *= (n - i + 1) / i;
    tail += term;
  }
  return Math.min(1, 2 * tail);
}

function pairedSummary(prereg, rowsByKey) {
  const pairs = [];
  const ids = prereg.arms.map((arm) => arm.id);
  const combinations = [[0, 1], [0, 2], [1, 2]];
  for (const [fromIndex, toIndex] of combinations) {
    const from = ids[fromIndex], to = ids[toIndex];
    let compared = 0, wins = 0, losses = 0, ties = 0, excluded = 0;
    for (const byArm of rowsByKey.values()) {
      const left = byArm.get(from), right = byArm.get(to);
      if (!left || !right) continue;
      if (left.status === 'BLOCKED' || right.status === 'BLOCKED') { excluded += 1; continue; }
      compared += 1;
      const leftPass = left.status === 'PASS', rightPass = right.status === 'PASS';
      if (rightPass && !leftPass) wins += 1;
      else if (leftPass && !rightPass) losses += 1;
      else ties += 1;
    }
    const p = exactPairedP(wins, losses);
    pairs.push({
      from, to, pairs: compared, wins, losses, ties, excluded,
      effect: compared ? (wins - losses) / compared : null,
      p,
      bonferroni: p === null ? null : Math.min(1, 3 * p),
    });
  }
  return pairs;
}

/** Summarise trials; all started trials remain in the success denominator. */
export function summarize(prereg, rows) {
  const arms = new Map();
  for (const arm of prereg.arms) {
    const counts = {};
    for (const status of STATUSES) counts[status] = 0;
    arms.set(arm.id, {
      n: 0, started: 0, blocked: 0, successes: 0, successRate: null, wilson95: null,
      counts, tokens: [], costs: [], modelCalls: 0,
    });
  }
  const rowsByKey = new Map();
  for (const row of rows) {
    if (!arms.has(row.arm)) throw new Error(`unknown arm ${row.arm}`);
    if (!STATUSES.includes(row.status)) throw new Error(`unknown status ${row.status}`);
    const target = arms.get(row.arm);
    target.n += 1;
    target.counts[row.status] += 1;
    if (row.status === 'BLOCKED') target.blocked += 1;
    else target.started += 1;
    if (row.status === 'PASS') target.successes += 1;
    if (Number.isSafeInteger(row.modelCalls) && row.modelCalls >= 0) target.modelCalls += row.modelCalls;
    if (typeof row.tokens === 'number' && Number.isFinite(row.tokens)) target.tokens.push(row.tokens);
    if (typeof row.cost === 'number' && Number.isFinite(row.cost)) target.costs.push(row.cost);
    const key = `${row.task}/${row.seed}`;
    if (!rowsByKey.has(key)) rowsByKey.set(key, new Map());
    rowsByKey.get(key).set(row.arm, row);
  }
  const byArm = {};
  for (const [id, arm] of arms) {
    const interval = arm.started > 0 ? wilsonInterval(arm.successes, arm.started) : null;
    byArm[id] = {
      n: arm.n,
      started: arm.started,
      blocked: arm.blocked,
      successes: arm.successes,
      successRate: arm.started > 0 ? arm.successes / arm.started : null,
      wilson95: interval,
      counts: arm.counts,
      tokens: metricSummary(arm.tokens, arm.n),
      cost: metricSummary(arm.costs, arm.n),
      modelCalls: arm.modelCalls,
    };
  }
  const totalRows = rows.length;
  return {
    total: totalRows,
    started: rows.filter((row) => row.status !== 'BLOCKED').length,
    blocked: rows.filter((row) => row.status === 'BLOCKED').length,
    byArm,
    paired: pairedSummary(prereg, rowsByKey),
  };
}

function stubOutcome(trial) {
  const bytes = Buffer.from(sha256('stub|' + trial.id), 'hex');
  const roll = bytes[0] % 5;
  const status = roll <= 1 ? 'PASS' : roll === 2 ? 'FAIL' : roll === 3 ? 'TIMEOUT' : 'PROVIDER';
  return {
    status,
    tokens: 3000 + bytes.readUInt16BE(1) % 9000,
    elapsedMs: 500 + (bytes[3] % 4500),
  };
}

/** Deterministic offline stub. Never a real model result. */
export function runDryRun(prereg, preregistrationSha256) {
  const plan = planTrials(prereg);
  const trials = plan.map((trial) => {
    const outcome = stubOutcome(trial);
    return {
      id: trial.id, arm: trial.arm, task: trial.task, seed: trial.seed,
      status: outcome.status,
      modelCalls: 0,
      tokens: outcome.tokens,
      cost: null,
      elapsedMs: outcome.elapsedMs,
      stub: true,
      synthetic: true,
    };
  });
  return {
    schemaVersion: 1,
    experimentId: prereg.experimentId,
    preregistrationSha256,
    mode: 'dry-run-stub',
    stub: true,
    syntheticMetrics: true,
    classification: 'deterministic offline stub; synthetic outcomes and token counts; NOT real model results',
    generatedAt: prereg.registeredAt,
    modelCalls: 0,
    plan,
    trials,
    summary: summarize(prereg, trials),
  };
}

function blockedReasonFor({ budgetApproved, authorized }) {
  if (!authorized && !budgetApproved) return 'authorization-and-budget-not-approved';
  if (!authorized) return 'authorization-not-approved';
  if (!budgetApproved) return 'budget-not-approved';
  return 'live-executor-not-configured';
}

/**
 * Explicit live BLOCKED result. Every planned trial is recorded as BLOCKED
 * with zero calls and unknown usage; nothing is fabricated.
 */
export function runLiveBlocked(prereg, preregistrationSha256, options = {}) {
  const budgetApproved = options.budgetApproved === true;
  const authorized = options.authorized === true;
  const reason = blockedReasonFor({ budgetApproved, authorized });
  const plan = planTrials(prereg);
  const trials = plan.map((trial) => ({
    id: trial.id, arm: trial.arm, task: trial.task, seed: trial.seed,
    status: 'BLOCKED',
    modelCalls: 0,
    tokens: null,
    cost: null,
    elapsedMs: 0,
    stub: false,
    blockedReason: reason,
  }));
  return {
    schemaVersion: 1,
    experimentId: prereg.experimentId,
    preregistrationSha256,
    mode: 'live-blocked',
    stub: false,
    classification: 'no real trials executed; all planned trials BLOCKED because budget/authorization was not approved',
    generatedAt: prereg.registeredAt,
    blockedReason: reason,
    modelCalls: 0,
    plan,
    trials,
    summary: summarize(prereg, trials),
  };
}

/** Verify a result file against its preregistration and recomputed summary. */
export function validateResult(result, prereg, preregistrationSha256) {
  const errors = [];
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { ok: false, errors: ['result must be a JSON object'] };
  }
  const required = [
    'schemaVersion', 'experimentId', 'preregistrationSha256', 'mode', 'stub',
    'classification', 'modelCalls', 'plan', 'trials', 'summary',
  ];
  for (const field of required) {
    if (!(field in result)) errors.push(`result: missing required field "${field}"`);
  }
  if (result.schemaVersion !== 1) errors.push('result.schemaVersion must be 1');
  if (result.experimentId !== prereg.experimentId) errors.push('result.experimentId does not match preregistration');
  if (typeof result.preregistrationSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(result.preregistrationSha256)) {
    errors.push('result.preregistrationSha256 must be a 64-character SHA');
  } else if (preregistrationSha256 && result.preregistrationSha256 !== preregistrationSha256) {
    errors.push('result.preregistrationSha256 does not match the preregistration file');
  }
  if (!MODES.has(result.mode)) errors.push(`result.mode must be one of ${[...MODES].join(', ')}`);
  if (typeof result.stub !== 'boolean') errors.push('result.stub must be boolean');
  if (result.mode === 'dry-run-stub' && result.stub !== true) errors.push('dry-run-stub results must set stub=true');
  if (result.mode !== 'dry-run-stub' && result.stub !== false) errors.push('live results must set stub=false');
  if (typeof result.classification !== 'string' || result.classification.length < 10) {
    errors.push('result.classification must describe the run');
  } else if (result.mode === 'dry-run-stub' &&
      (!/stub/i.test(result.classification) || !/NOT real/i.test(result.classification))) {
    errors.push('dry-run classification must say stub and NOT real');
  } else if (result.mode === 'live-blocked' && !/BLOCKED/i.test(result.classification)) {
    errors.push('live-blocked classification must say BLOCKED');
  }
  if (!Number.isSafeInteger(result.modelCalls) || result.modelCalls < 0) {
    errors.push('result.modelCalls must be a non-negative integer');
  }

  const expectedPlan = planTrials(prereg);
  if (canonicalJson(result.plan) !== canonicalJson(expectedPlan)) {
    errors.push('result.plan does not match the deterministic preregistered plan');
  }
  const planById = new Map(expectedPlan.map((trial) => [trial.id, trial]));

  if (!Array.isArray(result.trials)) {
    errors.push('result.trials must be an array');
  } else {
    if (result.trials.length !== expectedPlan.length) {
      errors.push(`result.trials count ${result.trials.length} does not match planned ${expectedPlan.length}`);
    }
    const seen = new Set();
    let modelCalls = 0;
    for (const [index, trial] of result.trials.entries()) {
      const where = `result.trials[${index}]`;
      if (!trial || typeof trial !== 'object' || Array.isArray(trial)) {
        errors.push(`${where}: must be an object`);
        continue;
      }
      for (const field of ['id', 'arm', 'task', 'seed', 'status', 'modelCalls', 'tokens', 'cost', 'elapsedMs', 'stub']) {
        if (!(field in trial)) errors.push(`${where}: missing required field "${field}"`);
      }
      const expected = planById.get(trial.id);
      if (!expected) {
        errors.push(`${where}: trial id is not in the preregistered plan`);
      } else {
        if (trial.arm !== expected.arm || trial.task !== expected.task || trial.seed !== expected.seed) {
          errors.push(`${where}: arm/task/seed do not match the preregistered trial ${trial.id.slice(0, 12)}`);
        }
      }
      if (seen.has(trial.id)) errors.push(`${where}: duplicate trial id`);
      seen.add(trial.id);
      if (!STATUSES.includes(trial.status)) errors.push(`${where}: unknown status ${JSON.stringify(trial.status)}`);
      if (!Number.isSafeInteger(trial.modelCalls) || trial.modelCalls < 0) {
        errors.push(`${where}.modelCalls must be a non-negative integer`);
      } else {
        modelCalls += trial.modelCalls;
        if (trial.modelCalls > prereg.budgets.maxModelCallsPerTrial) {
          errors.push(`${where}.modelCalls exceeds maxModelCallsPerTrial`);
        }
      }
      if (trial.tokens !== null && (!Number.isSafeInteger(trial.tokens) || trial.tokens < 0)) {
        errors.push(`${where}.tokens must be a non-negative integer or null`);
      }
      if (trial.tokens !== null && trial.tokens > prereg.budgets.maxTokensPerTrial) {
        errors.push(`${where}.tokens exceeds maxTokensPerTrial`);
      }
      if (trial.cost !== null && (typeof trial.cost !== 'number' || !Number.isFinite(trial.cost) || trial.cost < 0)) {
        errors.push(`${where}.cost must be a non-negative finite number or null`);
      }
      if (!Number.isSafeInteger(trial.elapsedMs) || trial.elapsedMs < 0) {
        errors.push(`${where}.elapsedMs must be a non-negative integer`);
      }
      if (typeof trial.stub !== 'boolean' || trial.stub !== result.stub) {
        errors.push(`${where}.stub must match result.stub`);
      }
      if (trial.status === 'BLOCKED') {
        if (typeof trial.blockedReason !== 'string' || trial.blockedReason.length < 3) {
          errors.push(`${where}: BLOCKED trial must record blockedReason`);
        }
        if (trial.modelCalls !== 0) errors.push(`${where}: BLOCKED trial must have modelCalls=0`);
        if (trial.tokens !== null || trial.cost !== null) {
          errors.push(`${where}: BLOCKED trial must not report tokens or cost`);
        }
        if (trial.elapsedMs !== 0) errors.push(`${where}: BLOCKED trial must have elapsedMs=0`);
      }
      if (result.mode === 'live-blocked' && trial.status !== 'BLOCKED') {
        errors.push(`${where}: live-blocked results may only contain BLOCKED trials`);
      }
      if (result.mode === 'dry-run-stub' && (trial.tokens === null || trial.tokens === undefined)) {
        errors.push(`${where}: dry-run stub trials must carry synthetic token counts`);
      }
    }
    if (Array.isArray(result.trials) && typeof result.modelCalls === 'number' &&
        result.modelCalls !== modelCalls) {
      errors.push('result.modelCalls does not equal the sum of trial model calls');
    }
    // Every planned trial must be present exactly once.
    for (const expected of expectedPlan) {
      if (!seen.has(expected.id)) {
        errors.push(`result.trials missing planned trial ${expected.id.slice(0, 12)}`);
      }
    }
  }

  if (!result.summary || typeof result.summary !== 'object' || Array.isArray(result.summary)) {
    errors.push('result.summary must be an object');
  } else if (Array.isArray(result.trials)) {
    try {
      const recomputed = summarize(prereg, result.trials);
      if (canonicalJson(result.summary) !== canonicalJson(recomputed)) {
        errors.push('result.summary does not match the summary recomputed from trials');
        if (result.summary.total !== recomputed.total) errors.push('result.summary.total does not match trial count');
        if (result.summary.started !== recomputed.started) errors.push('result.summary.started does not match started trials');
        if (result.summary.blocked !== recomputed.blocked) errors.push('result.summary.blocked does not match blocked trials');
        for (const arm of prereg.arms) {
          const claimed = result.summary.byArm?.[arm.id];
          const actual = recomputed.byArm[arm.id];
          if (claimed && actual && claimed.n !== actual.n) {
            errors.push(`result.summary.byArm.${arm.id}.n does not match trial count`);
          }
          if (claimed && actual && claimed.started !== actual.started) {
            errors.push(`result.summary.byArm.${arm.id}.started does not match trial count`);
          }
        }
      }
    } catch (error) {
      errors.push('result.summary cannot be recomputed: ' + error.message);
    }
  }
  return { ok: errors.length === 0, errors };
}

function parseArgs(argv) {
  const options = { action: null, output: null, file: null, prereg: DEFAULT_PREREG, budgetApproved: false, authorized: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') options.action = 'dry-run';
    else if (arg === '--live') options.action = 'live';
    else if (arg === '--verify') { options.action = 'verify'; options.file = argv[++i]; }
    else if (arg === '--output') options.output = argv[++i];
    else if (arg === '--prereg') options.prereg = argv[++i];
    else if (arg === '--budget-approved') options.budgetApproved = true;
    else if (arg === '--authorize-live') options.authorized = true;
    else if (arg === '--help' || arg === '-h') options.action = 'help';
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (options.action === 'verify' && !options.file) throw new Error('--verify requires a result file');
  if (options.action === null) throw new Error('choose --dry-run, --live or --verify FILE');
  return options;
}

function writeOrPrint(value, output) {
  const text = JSON.stringify(value, null, 2) + '\n';
  if (output) fs.writeFileSync(path.resolve(output), text);
  else process.stdout.write(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('knowledge-transfer-experiment: ' + error.message);
    process.exit(2);
  }
  if (options.action === 'help') {
    console.log('Usage: node scripts/knowledge-transfer-experiment.mjs --dry-run|--live|--verify FILE [--output FILE] [--prereg FILE]');
    process.exit(0);
  }
  let loaded;
  try {
    loaded = loadPreregistration(options.prereg);
  } catch (error) {
    console.error('knowledge-transfer-experiment: cannot read preregistration: ' + error.message);
    process.exit(2);
  }
  const preregValidation = validatePreregistration(loaded.data);
  if (!preregValidation.ok) {
    for (const error of preregValidation.errors) console.error('ERROR: ' + error);
    process.exit(1);
  }
  if (options.action === 'dry-run') {
    const result = runDryRun(loaded.data, loaded.sha256);
    const check = validateResult(result, loaded.data, loaded.sha256);
    if (!check.ok) {
      for (const error of check.errors) console.error('ERROR: ' + error);
      process.exit(1);
    }
    writeOrPrint(result, options.output);
  } else if (options.action === 'live') {
    const result = runLiveBlocked(loaded.data, loaded.sha256, {
      budgetApproved: options.budgetApproved, authorized: options.authorized,
    });
    const check = validateResult(result, loaded.data, loaded.sha256);
    if (!check.ok) {
      for (const error of check.errors) console.error('ERROR: ' + error);
      process.exit(1);
    }
    writeOrPrint(result, options.output);
    console.error('BLOCKED: real trials were not executed (' + result.blockedReason + ')');
    process.exitCode = 3;
  } else if (options.action === 'verify') {
    let result;
    try {
      result = JSON.parse(fs.readFileSync(path.resolve(options.file), 'utf8'));
    } catch (error) {
      console.error('knowledge-transfer-experiment: cannot read result: ' + error.message);
      process.exit(1);
    }
    const check = validateResult(result, loaded.data, loaded.sha256);
    for (const error of check.errors) console.error('ERROR: ' + error);
    console.log(JSON.stringify({ ok: check.ok, errors: check.errors.length, mode: result?.mode ?? null }));
    process.exitCode = check.ok ? 0 : 1;
  }
}
