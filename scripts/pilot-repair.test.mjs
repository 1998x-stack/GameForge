import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ScopedCandidateStore } from '../lib/agent-loop/scoped-candidate.mjs';
import { ModelOperationStore } from '../lib/agent-loop/model-operation-store.mjs';
import {
  executeScopedPatch,
  prepareScopedPatchRequest,
  PI_MODEL,
} from '../lib/agent-loop/scoped-model-executor.mjs';
import { frozenMission } from '../lib/game-environment/mission-001.mjs';
import { repairInput } from '../lib/agent-loop/pilot-repair.mjs';

test('offline pilot replay checks the full original request and never prints source on rejection', async (t) => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pilot-replay-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ScopedCandidateStore(root),
    ledger = new ModelOperationStore(root);
  const { files, writePaths, contractSha } = frozenMission();
  const runId = randomUUID(),
    projectId = randomUUID(),
    operationId = randomUUID(),
    deadlineAt = Date.now() + 100000;
  const input = { runId, projectId, deadlineAt };
  store.createRun({ ...input, files, writePaths });
  ledger.createRun({ ...input, maxCalls: 1, tokenBudget: 1000 });
  const lease = store.claim(runId, projectId, randomUUID(), 30000);
  const request = prepareScopedPatchRequest(store, lease, {
    goal: 'Synthetic replay control',
    model: PI_MODEL,
    maxTokens: 1000,
    maxOutputTokens: 500,
    lineTarget: 'core.mjs',
  });
  const text = files[1].text.split('\n')[0] + ' // test';
  const result = await executeScopedPatch({
    store,
    ledger,
    lease,
    operationId,
    request,
    secrets: [],
    authorized: true,
    transport: async () => ({
      output: JSON.stringify({ replacements: [{ from: 1, to: 1, text }] }),
      tokens: 100,
    }),
  });
  assert.equal(result.state, 'applied');
  const run = {
    ...input,
    operationId,
    contractSha,
    task: 'mission-001',
    model: PI_MODEL,
    sourceSha: request.baseSha,
    maxCalls: 1,
  };
  const write = (name, obj) => fs.writeFileSync(path.join(root, name), JSON.stringify(obj));
  write('run.json', run);
  write('outcome.json', { ...run, result });
  const snapshot = store.read(lease);
  write('candidate.json', snapshot);
  ledger.close();
  store.close();
  const replay = () =>
    spawnSync(process.execPath, ['scripts/replay-pilot.mjs', root], {
      encoding: 'utf8',
      timeout: 10000,
      env: {},
    });
  assert.equal(replay().status, 0);
  assert.throws(() => repairInput(root, '0'.repeat(64), contractSha), /failed behavioral evidence/i);
  const sentinel = 'private-never-print';
  const corrupt = structuredClone(snapshot);
  corrupt.files[0].text += sentinel;
  write('candidate.json', corrupt);
  const rejected = replay();
  assert.equal(rejected.status, 1);
  assert.ok(!(rejected.stdout + rejected.stderr).includes(sentinel));
  write('candidate.json', snapshot);
  const db = new DatabaseSync(path.join(root, 'model-operations.sqlite'));
  db.prepare('UPDATE model_requests SET body=?').run(
    JSON.stringify({ ...request, goal: 'Unauthorized goal' }),
  );
  db.close();
  assert.equal(replay().status, 1);
});
