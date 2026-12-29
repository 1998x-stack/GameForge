/** Independent re-verification. Read inert data, execute only via pinned Docker. */
import './forge-worker-loader.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { observeScopedBuild } from '../lib/agent-loop/scoped-build.mjs';
import { frozenMission } from '../lib/game-environment/mission-001.mjs';
import { inputs, assess } from '../verifier/mission-001.mjs';

async function verify() {
  const [root, expectedSha] = process.argv.slice(2);
  assert.ok(
    path.isAbsolute(root) && fs.realpathSync(root) === root && (fs.statSync(root).mode & 0o077) === 0,
  );
  function read(name) {
    const file = path.join(root, name),
      stat = fs.lstatSync(file);
    assert.ok(stat.isFile() && stat.size < 1500000);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  const outcome = read('outcome.json'),
    snapshot = read('candidate.json');
  const { runId, projectId, task } = outcome;
  assert.equal(snapshot.sha, expectedSha);
  assert.equal(snapshot.sha, outcome.result.receipt.sha);
  assert.equal(snapshot.revision, outcome.result.receipt.revision);
  assert.equal(runId, outcome.result.receipt.runId);
  assert.equal(projectId, outcome.result.receipt.projectId);
  const mission = frozenMission();
  const isMission = task === 'mission-001';
  assert.ok(isMission || task === 'movement-regression' || task === 'resume-input');
  assert.deepEqual(
    snapshot.files.map((f) => f.path),
    mission.files.map((f) => f.path),
  );
  for (const [i, file] of mission.files.entries()) {
    if (!(isMission ? mission.writePaths : ['browser.mjs']).includes(file.path))
      assert.deepEqual(snapshot.files[i], file);
  }
  if (isMission) assert.equal(outcome.contractSha, mission.contractSha);
  const attemptId = randomUUID();
  const target = path.join(root, 'verification-' + attemptId);
  fs.mkdirSync(target, { mode: 0o700 });
  const startedAt = Date.now();
  const result = await observeScopedBuild(
    snapshot,
    { runId, projectId },
    attemptId,
    isMission ? inputs() : undefined,
  );
  fs.writeFileSync(path.join(target, 'evidence.json'), JSON.stringify(result), { flag: 'wx', mode: 0o600 });
  for (const shot of result.report.screenshots)
    fs.writeFileSync(path.join(target, shot.id + '.png'), Buffer.from(shot.png, 'base64'), {
      flag: 'wx',
      mode: 0o600,
    });
  const summary = {
    task,
    attemptId,
    startedAt,
    endedAt: Date.now(),
    sourceSha: snapshot.sha,
    buildSha: result.build.buildSha,
    releaseSha: result.build.releaseSha,
    image: result.build.image,
    reportSha: result.reportSha,
    smoke: result.report.status,
    traceSha: result.traceSha,
    contractSha: outcome.contractSha,
    verifierSha: createHash('sha256')
      .update(fs.readFileSync(new URL('../verifier/mission-001.mjs', import.meta.url)))
      .digest('hex'),
  };
  if (isMission) {
    try {
      summary.checks = assess(result.traces);
    } catch {
      summary.behavior = 'failed';
      summary.failure = result.traces.find(t=>typeof t==='string')??'assertion';
      process.exitCode = 1;
    }
  }
  if (result.report.status !== 'passed') process.exitCode = 1;
  if (task === 'movement-regression') assert.deepEqual(snapshot.files, mission.files);
  fs.writeFileSync(path.join(target, 'summary.json'), JSON.stringify(summary), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(summary));
}
try {
  await verify();
} catch {
  console.error('Pilot verification did not complete. No acceptance evidence issued.');
  process.exitCode = 1;
}
