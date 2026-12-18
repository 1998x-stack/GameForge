/** Trusted mutation runner. Mutants are inert text until submitted to isolated Chromium. */
import './forge-worker-loader.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createScopedBuild, observeScopedBuild } from '../lib/agent-loop/scoped-build.mjs';
import { inputs, assess } from '../verifier/mission-001.mjs';
import { mutations, subject } from '../verifier/mission-001-mutants.mjs';
import protocol from '../sandbox/scoped-protocol.cjs';
const [root, sha] = process.argv.slice(2);
assert.ok(
  sha === subject &&
    path.isAbsolute(root) &&
    fs.realpathSync(root) === root &&
    (fs.statSync(root).mode & 63) === 0,
);
const read = (name) => {
  const file = path.join(root, name),
    stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink === 1 && stat.size < 1500000);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};
const snapshot = read('candidate.json'),
  { runId, projectId } = read('outcome.json');
assert.ok(snapshot.sha === subject && protocol.hash(snapshot.files) === sha);
const identity = {
  runId,
  projectId,
  image: process.env.AI_GAME_SANDBOX_IMAGE,
  releaseSha: process.env.AI_GAME_RELEASE_SHA,
};
const out = path.join(root, 'mutations-' + randomUUID());
fs.mkdirSync(out, { mode: 0o700 });
const write = (name, obj) =>
  fs.writeFileSync(path.join(out, name), JSON.stringify(obj), { flag: 'wx', mode: 0o600 });
const startedAt = Date.now();
const baseline = await observeScopedBuild(snapshot, identity, randomUUID(), inputs());
assert.equal(baseline.report.status, 'passed');
const names = assess(baseline.traces);
write('baseline.json', baseline);
const rows = [];
for (const { id, probe, critical, original, replacement } of mutations) {
  const row = { id, probe, critical, startedAt: Date.now(), status: 'invalid' };
  try {
    const fork = structuredClone(snapshot),
      core = fork.files.find((f) => f.path === 'core.mjs');
    assert.equal(core.text.split(original).length, 2);
    core.text = core.text.replace(original, () => replacement);
    fork.sha = protocol.hash(fork.files);
    assert.notEqual(fork.sha, sha);
    row.sourceSha = fork.sha;
    row.buildSha = createScopedBuild(fork, identity).buildSha;
    row.status = 'infrastructure';
    const observed = await observeScopedBuild(fork, identity, randomUUID(), inputs());
    write(id + '.json', observed);
    row.reportSha = observed.reportSha;
    row.traceSha = observed.traceSha;
    if (observed.report.status !== 'passed' || !observed.traces.every(Array.isArray)) {
      row.status = 'invalid';
      continue;
    }
    const index = names.indexOf(probe);
    assert.ok(index >= 0);
    const isolated = baseline.traces.slice();
    isolated[index] = observed.traces[index];
    row.status = 'survived';
    try {
      assess(isolated);
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) row.status = 'invalid';
      else row.status = 'killed';
    }
  } catch {
    /* No compile, protocol, or container failure is a behavioral kill. */
  } finally {
    row.endedAt = Date.now();
    rows.push(row);
    fs.appendFileSync(path.join(out, 'rows.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 });
    console.log(id, row.status);
  }
}
const valid = rows.filter((r) => ['killed', 'survived'].includes(r.status));
const killed = valid.filter((r) => r.status === 'killed').length;
const criticalMisses = rows.filter((r) => r.critical && r.status !== 'killed').map((r) => r.id);
const passed =
  valid.length >= 10 &&
  valid.length === rows.length &&
  killed / valid.length >= 0.9 &&
  !criticalMisses.length;
write('summary.json', {
  startedAt,
  endedAt: Date.now(),
  ...identity,
  sha,
  rows,
  valid: valid.length,
  killed,
  criticalMisses,
  passed,
});
if (!passed) process.exitCode = 1;
