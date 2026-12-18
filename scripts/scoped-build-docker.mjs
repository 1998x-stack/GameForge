/** Real isolated smoke; only tracked V0 and explicitly synthetic negative fixtures. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ModelOperationStore } from '../lib/agent-loop/model-operation-store.mjs';
import { repairScopedAttempt } from '../lib/agent-loop/scoped-repair.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import './forge-worker-loader.mjs';
import { ScopedCandidateStore } from '../lib/agent-loop/scoped-candidate.mjs';
import { observeScopedBuild, runScopedVerification } from '../lib/agent-loop/scoped-build.mjs';
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'forge-scoped-real-'));
process.env.AI_GAME_DURABLE_ROOT = path.join(root, 'dispatch');
const store = new ScopedCandidateStore(path.join(root, 'candidates'));
const artifacts = process.argv[2];
if (artifacts) fs.mkdirSync(artifacts, { recursive: true });
try {
  for (const kind of ['baseline', 'no-movement', 'external-script', 'page-error']) {
    const files = ['browser.mjs', 'core.mjs', 'index.html'].map((name) => ({
      path: name,
      text: fs.readFileSync(
        new URL('../workspace/reference-games/roguelite/' + name, import.meta.url),
        'utf8',
      ),
    }));
    const original = structuredClone(files);
    if (kind === 'no-movement') {
      const file = files.find((f) => f.path === 'browser.mjs');
      const original = file.text;
      file.text = file.text.replace('keys.add(event.code)', 'void event.code');
      assert.notEqual(file.text, original);
    }
    if (kind === 'page-error')
      files.find((f) => f.path === 'browser.mjs').text +=
        '\nqueueMicrotask(()=>{throw new Error("synthetic candidate failure")});';
    if (kind === 'external-script')
      files.find((f) => f.path === 'index.html').text +=
        '<script src="https://example.invalid/blocked.js"></script>';
    const runId = randomUUID(),
      projectId = randomUUID();
    store.createRun({
      runId,
      projectId,
      deadlineAt: Date.now() + 120000,
      files: kind === 'no-movement' ? original : files,
      writePaths: ['browser.mjs', 'core.mjs'],
    });
    const lease = store.claim(runId, projectId, randomUUID(), 30000),
      heartbeat = setInterval(() => store.renew(lease, 30000), 5000);
    try {
      const patch = (base, target) => ({
        baseRevision: base.revision,
        baseSha: base.sha,
        edits: target
          .slice(0, 2)
          .map(({ path, text }, i) => ({
            path,
            text,
            beforeSha: createHash('sha256').update(base.files[i].text).digest('hex'),
          })),
      });
      if (kind === 'no-movement') {
        files[1].text += '\n// synthetic regression fixture';
        store.applyPatch(lease, randomUUID(), patch(store.read(lease), files));
      }
      if(kind==='baseline'){
        // Known V0 control exercises the probe transport and per-tick restore.
        const probes=[{seed:31,x:80,y:60,px:200,py:60,ticks:12,attackAt:0,moveDown:false,referenceChaser:true}];
        const control=await observeScopedBuild(store.read(lease),{runId,projectId},randomUUID(),probes);
        assert.equal(control.report.status,'passed');
        assert.deepEqual(control.traces,[Array.from({length:12},(_,i)=>[81+i,60,0,100,0,0])]);
        if(artifacts)fs.writeFileSync(path.join(artifacts,'observation-control.json'),JSON.stringify(control));
      }
      const result = await runScopedVerification(store, lease);
      const { report } = result;
      console.log(
        JSON.stringify({
          event: 'scoped-real-docker',
          kind,
          buildSha: result.build.buildSha,
          reportSha: result.reportSha,
          status: report.status,
          checks: report.checks,
          blockedRequests: report.blockedRequests,
          pageErrors: report.pageErrors,
          screenshots: report.screenshots.map((s) => ({ id: s.id, sha: s.sha })),
        }),
      );
      if (artifacts) {
        fs.writeFileSync(path.join(artifacts, kind + '.json'), JSON.stringify(result));
        for (const screenshot of report.screenshots)
          fs.writeFileSync(
            path.join(artifacts, kind + '-' + screenshot.id + '.png'),
            Buffer.from(screenshot.png, 'base64'),
          );
      }
      if (kind === 'baseline') {
        assert.equal(report.status, 'passed');
        assert.equal(report.screenshots.length, 2);
      } else if (kind === 'no-movement') {
        assert.equal(report.status, 'failed');
        assert.equal(report.checks.find((c) => c.id === 'startup').passed, true);
        assert.equal(report.checks.find((c) => c.id === 'movement').passed, false);
        assert.equal(report.screenshots.length, 1);
      } else if (kind === 'page-error') {
        assert.equal(report.status, 'failed');
        assert.ok(report.checks.every((check) => check.passed));
        assert.equal(report.pageErrors, 1);
        assert.ok(!JSON.stringify(report).includes('synthetic candidate failure'));
      } else {
        assert.equal(report.status, 'failed');
        assert.ok(report.blockedRequests + report.pageErrors > 0);
      }
      if (kind === 'no-movement') {
        const ledger = new ModelOperationStore(path.join(root, 'ledger'));
        try {
          ledger.createRun({
            runId,
            projectId,
            deadlineAt: store.read(lease).deadlineAt,
            maxCalls: 1,
            tokenBudget: 12000,
          });
          let sends = 0;
          const repaired = await repairScopedAttempt({
            store,
            lease,
            ledger,
            attemptId: report.attemptId,
            evidenceSha: result.evidenceSha,
            model: 'synthetic-fixture',
            maxTokens: 12000,
            maxOutputTokens: 4500,
            authorized: true,
            secrets: [],
            transport: async (request) => {
              sends++;
              assert.match(request.goal, /"check":"movement"/);
              return { output: JSON.stringify(patch(store.read(lease), original)), tokens: 100 };
            },
          });
          assert.equal(sends, 1);
          assert.equal(repaired.state, 'reverified');
          assert.equal(repaired.verification.report.status, 'passed');
          assert.equal(repaired.verification.build.revision, 2);
          assert.deepEqual(store.read(lease).files, original);
          if (artifacts)
            fs.writeFileSync(path.join(artifacts, 'synthetic-repair.json'), JSON.stringify(repaired));
        } finally {
          ledger.close();
        }
      }
      store.cancel(runId, projectId, store.read(lease).revision);
      const reopened = new ScopedCandidateStore(path.join(root, 'candidates'));
      try {
        const attempts = reopened.verifications(runId, projectId);
        assert.equal(attempts.length, kind === 'no-movement' ? 2 : 1);
        assert.deepEqual(
          reopened.inspectEvidence(runId, projectId, report.attemptId, result.evidenceSha),
          result,
        );
        assert.throws(
          () => reopened.inspectEvidence(runId, projectId, report.attemptId, '0'.repeat(64)),
          /digest/,
        );
        assert.throws(
          () => reopened.inspectEvidence(runId, randomUUID(), report.attemptId, result.evidenceSha),
          /project/,
        );
        const db = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(
          path.join(root, 'candidates', 'scoped-candidates.sqlite'),
        );
        try {
          db.prepare("UPDATE candidate_verifications SET evidence='{}' WHERE attempt_id=?").run(
            report.attemptId,
          );
        } finally {
          db.close();
        }
        assert.throws(
          () => reopened.inspectEvidence(runId, projectId, report.attemptId, result.evidenceSha),
          /digest/,
        );
      } finally {
        reopened.close();
      }
    } finally {
      clearInterval(heartbeat);
    }
  }
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite'),
    db = new DatabaseSync(path.join(process.env.AI_GAME_DURABLE_ROOT, 'sandbox-dispatch.sqlite'), {
      readOnly: true,
    });
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM slots').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM waiters').get().n, 0);
  } finally {
    db.close();
  }
  const active = execFileSync('docker', ['ps', '-aq', '--filter', 'label=ai.gameforge.slot'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(active.trim(), '');
} finally {
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
}
