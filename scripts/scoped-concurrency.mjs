/** Linux only. Exercise the real production Docker adapter with multiple fresh processes. */
import './forge-worker-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fork, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ScopedCandidateStore } from '../lib/agent-loop/scoped-candidate.mjs';
import { frozenMission } from '../lib/game-environment/mission-001.mjs';
import { CONFIG } from '../lib/config.ts';
const [root, childRun, childProject] = process.argv.slice(2);
assert.ok(process.platform === 'linux' && path.isAbsolute(root));
const dispatch = path.join(root, 'dispatch');
process.env.AI_GAME_DURABLE_ROOT = dispatch;
if (!childRun) fs.mkdirSync(root, { mode: 0o700 });
const store = new ScopedCandidateStore(path.join(root, 'store'));
try {
  if (childRun) {
    const lease = store.claim(childRun, childProject, randomUUID(), 30000);
    const beat = setInterval(() => store.renew(lease, 30000), 5000);
    try {
      await store.verify(lease);
    } finally {
      clearInterval(beat);
    }
  } else {
    const threads = CONFIG.sandbox.maxConcurrent * 2;
    const startedAt = Date.now(),
      rows = [];
    let peak = 0,
      queued = 0,
      db;
    const sample = () => {
      const file = path.join(dispatch, 'sandbox-dispatch.sqlite');
      if (!fs.existsSync(file)) return;
      db ??= new DatabaseSync(file, { readOnly: true });
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='slots'").get()) return;
      const slots = db.prepare('SELECT count(*) AS n FROM slots').get().n;
      peak = Math.max(peak, slots);
      queued = Math.max(queued, db.prepare('SELECT count(*) AS n FROM waiters').get().n);
    };
    const watch = setInterval(sample, 50);
    try {
      for (let round = 0; round < 3; round++) {
        const cohort = Array.from({ length: threads }, () => {
          const runId = randomUUID(),
            projectId = randomUUID();
          const { files, writePaths } = frozenMission();
          files[1].text += '\n// isolated fixture ' + projectId;
          store.createRun({ runId, projectId, files, writePaths, deadlineAt: Date.now() + 100000 });
          return { round, runId, projectId };
        });
        await Promise.all(
          cohort.map(async (row) => {
            const start = Date.now();
            const child = fork(process.argv[1], [root, row.runId, row.projectId], {
              timeout: 90000,
              killSignal: 'SIGKILL',
              env: {
                PATH: process.env.PATH,
                HOME: process.env.HOME,
                AI_GAME_RELEASE_SHA: process.env.AI_GAME_RELEASE_SHA,
                AI_GAME_SANDBOX_IMAGE: process.env.AI_GAME_SANDBOX_IMAGE,
                AI_GAME_SANDBOX_MODE: 'required',
              },
            });
            const exit = await new Promise((resolve) =>
              child.once('exit', (code, signal) => resolve({ code, signal })),
            );
            const attempts = store.verifications(row.runId, row.projectId);
            let ok = false;
            if (attempts.length === 1 && attempts[0].evidenceSha) {
              const { attemptId, evidenceSha } = attempts[0];
              const { build, report } = store.inspectEvidence(
                row.runId,
                row.projectId,
                attemptId,
                evidenceSha,
              );
              ok =
                report.status === 'passed' &&
                build.files.some((file) => file.text.endsWith('// isolated fixture ' + row.projectId));
              assert.throws(
                () =>
                  store.inspectEvidence(
                    row.runId,
                    cohort.find((r) => r !== row).projectId,
                    attemptId,
                    evidenceSha,
                  ),
                /project/,
              );
            }
            store.cancel(row.runId, row.projectId, 0);
            const record = { ...row, exit, attempts, ok: ok && exit.code === 0, elapsed: Date.now() - start };
            fs.appendFileSync(path.join(root, 'runs.jsonl'), JSON.stringify(record) + '\n', { mode: 0o600 });
            rows.push(record);
          }),
        );
      }
      sample();
      const remaining = db
        .prepare('SELECT (SELECT COUNT(*) FROM slots)+(SELECT COUNT(*) FROM waiters) AS n')
        .get().n;
      let containers = 0;
      for (let slot = 1; slot <= CONFIG.sandbox.maxConcurrent; slot++) {
        const name =
          'ai-game-' +
          createHash('sha256')
            .update(dispatch + ':' + slot)
            .digest('hex')
            .slice(0, 32);
        const ids = execFileSync('docker', ['ps', '-aq', '--filter', 'label=ai.gameforge.slot=' + name], {
          timeout: 5000,
          encoding: 'utf8',
        });
        if (ids.trim()) containers++;
      }
      const ms = rows.map((r) => r.elapsed).sort((a, b) => a - b);
      const summary = {
        startedAt,
        endedAt: Date.now(),
        release: process.env.AI_GAME_RELEASE_SHA,
        image: process.env.AI_GAME_SANDBOX_IMAGE,
        node: process.version,
        projects: rows.length,
        failures: rows.filter((r) => !r.ok).length,
        peak,
        queued,
        remaining,
        containers,
        p50: ms[Math.ceil(ms.length * 0.5) - 1],
        p95: ms[Math.ceil(ms.length * 0.95) - 1],
      };
      fs.writeFileSync(path.join(root, 'summary.json'), JSON.stringify(summary), { flag: 'wx', mode: 0o600 });
      console.log(JSON.stringify(summary));
      assert.equal(summary.failures, 0);
      assert.equal(remaining + containers, 0);
      assert.equal(peak, CONFIG.sandbox.maxConcurrent);
      assert.ok(queued > 0);
    } finally {
      clearInterval(watch);
      db?.close();
    }
  }
} finally {
  store.close();
}
