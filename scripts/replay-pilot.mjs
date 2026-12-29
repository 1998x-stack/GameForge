/** Offline integrity check of a locally trusted pilot directory. No model dispatch or candidate imports. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import protocol from '../sandbox/scoped-protocol.cjs';
import { createScopedBuild } from '../lib/agent-loop/scoped-build.mjs';
import { frozenMission } from '../lib/game-environment/mission-001.mjs';
import { inputs, assess } from '../verifier/mission-001.mjs';

import { scopedRequestSha } from '../lib/agent-loop/scoped-model-executor.mjs';

function replay() {
  const { hash, bytesHash, validateReport } = protocol;
  const root = process.argv[2];
  assert.ok(
    path.isAbsolute(root) && fs.realpathSync(root) === root && (fs.statSync(root).mode & 0o077) === 0,
  );
  function file(name) {
    const target = path.join(root, name),
      stat = fs.lstatSync(target);
    assert.ok(
      stat.isFile() && stat.size <= 3000000 && stat.nlink === 1 && fs.realpathSync(target) === target,
    );
    return target;
  }
  const read = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'));
  const run = read('run.json'),
    end = read('outcome.json');
  const ledger = new DatabaseSync(file('model-operations.sqlite'), { readOnly: true });
  const candidates = new DatabaseSync(file('scoped-candidates.sqlite'), { readOnly: true });
  try {
    for (const [key, value] of Object.entries(run)) assert.deepEqual(end[key], value);
    const operations = ledger
      .prepare('SELECT * FROM model_operations WHERE run_id=? ORDER BY rowid')
      .all(run.runId);
    assert.ok(operations.length > 0 && operations.length <= run.maxCalls);
    assert.equal(operations[0].operation_id, run.operationId);
    const version = candidates.prepare('SELECT * FROM candidate_versions WHERE run_id=? AND revision=?');
    let files = JSON.parse(version.get(run.runId, 0).files);
    const mission = frozenMission();
    if (run.task === 'movement-regression')
      mission.files[0].text = mission.files[0].text.replace('keys.add(event.code)', 'void event.code');
    if (run.parent) {
      assert.equal(run.task, 'mission-001');
      assert.equal(hash(files), run.parent.sourceSha);
      assert.deepEqual(
        files.map((f) => f.path),
        mission.files.map((f) => f.path),
      );
      assert.deepEqual(files[2], mission.files[2]);
      assert.ok(Number.isInteger(run.parent.depth) && run.parent.depth >= 1 && run.parent.depth <= 3);
    } else assert.deepEqual(files, mission.files);
    assert.equal(hash(files), run.sourceSha);
    if (run.task === 'mission-001') assert.equal(run.contractSha, mission.contractSha);
    let revision = 0;
    const receipts = [];
    for (const op of operations) {
      const req = JSON.parse(
        ledger.prepare('SELECT body FROM model_requests WHERE operation_id=?').get(op.operation_id).body,
      );
      const legacy = run.commit === '228c8fefebcd8549bdea33a8bc6921f1511536b0';
      assert.equal(scopedRequestSha(req, legacy), op.request_sha);
      assert.equal(req.runId, run.runId);
      assert.equal(req.projectId, run.projectId);
      assert.equal(req.model, run.model);
      assert.equal(req.baseRevision, revision);
      assert.equal(req.baseSha, hash(files));
      assert.deepEqual(req.files, files);
      receipts.push({
        operation: op.operation_id,
        state: op.state,
        tokens: op.tokens,
        requestSha: op.request_sha,
        resultSha: op.result_sha,
      });
      if (op.state === 'dispatched' || op.state === 'reserved') continue;
      assert.equal(hash([op.operation_id, op.request_sha, op.tokens, op.output]), op.result_sha);
      if (op.state !== 'applied') continue;
      const row = candidates
        .prepare('SELECT * FROM candidate_commands WHERE run_id=? AND command_id=?')
        .get(run.runId, op.operation_id);
      const receipt = JSON.parse(row.receipt);
      assert.equal(hash(receipt), op.application_sha);
      assert.equal(receipt.resultSha, op.result_sha);
      assert.equal(receipt.baseSha, hash(files));
      const response = JSON.parse(op.output);
      if (req.lineTarget) {
        const target = files.find((f) => f.path === req.lineTarget);
        const lines = target.text.split('\n');
        for (const edit of response.replacements.slice().reverse())
          lines.splice(edit.from - 1, edit.to - edit.from + 1, edit.text);
        target.text = lines.join('\n');
      } else {
        for (const edit of response.edits) {
          assert.ok(req.writePaths.includes(edit.path));
          const target = files.find((f) => f.path === edit.path);
          assert.equal(bytesHash(target.text), edit.beforeSha);
          target.text = edit.text;
        }
      }
      const saved = version.get(run.runId, ++revision);
      assert.equal(saved.sha, hash(files));
      assert.equal(saved.sha, receipt.sha);
      assert.deepEqual(files, JSON.parse(saved.files));
    }
    const checks = [];
    if (end.result.state === 'applied') {
      const snapshot = read('candidate.json');
      assert.deepEqual(snapshot.files, files);
      assert.equal(snapshot.revision, revision);
      assert.equal(snapshot.sha, hash(files));
      for (const dir of fs.readdirSync(root).filter((name) => /^verification-[a-f0-9-]{36}$/.test(name))) {
        const evidence = read(dir + '/evidence.json'),
          summary = read(dir + '/summary.json');
        const { build, report } = evidence;
        const expected = createScopedBuild(snapshot, {
          runId: run.runId,
          projectId: run.projectId,
          image: summary.image,
          releaseSha: summary.releaseSha,
        });
        assert.deepEqual(expected, build);
        assert.equal(expected.buildSha, summary.buildSha);
        validateReport(report, build, dir.slice(13));
        assert.equal(hash(report), summary.reportSha);
        for (const shot of report.screenshots)
          assert.equal(bytesHash(fs.readFileSync(file(dir + '/' + shot.id + '.png'))), shot.sha);
        if (run.task === 'mission-001') {
          assert.equal(summary.traceSha, hash([report.attemptId, build.buildSha, inputs(), evidence.traces]));
          if (summary.checks) assert.deepEqual(assess(evidence.traces), summary.checks);
          else assert.throws(() => assess(evidence.traces));
        }
        checks.push({
          attempt: report.attemptId,
          reportSha: summary.reportSha,
          smoke: report.status,
          buildSha: build.buildSha,
        });
      }
    }
    console.log(
      JSON.stringify({
        run: run.runId,
        task: run.task,
        sourceSha: run.sourceSha,
        revision,
        sha: hash(files),
        receipts,
        checks,
        networkCalls: 0,
      }),
    );
  } finally {
    ledger.close();
    candidates.close();
  }
}
try {
  replay();
} catch {
  console.error('Pilot replay rejected. Check trusted ledger, source and evidence identities.');
  process.exitCode = 1;
}
