import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ModelOperationStore } from '../lib/agent-loop/model-operation-store.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const requestSha = sha('synthetic prompt identity');
const proposal = 'synthetic candidate patch';
const secret = 'fixture-secret-never-persist-7e14a8';
function fixture(t, limits = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'forge-model-ops-'));
  const store = new ModelOperationStore(root);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const run = { runId: randomUUID(), projectId: randomUUID(), deadlineAt: Date.now() + 120000,
    maxCalls: 2, tokenBudget: 1000, ...limits };
  store.createRun(run);
  return { root, store, run, operation: { runId: run.runId, operationId: randomUUID(), requestSha, maxTokens: 500 } };
}
function finish(store, operation, dispatchId, tokens = 100, output = proposal) {
  return store.recordResult({ ...operation, dispatchId, tokens, output }, [secret]);
}
test('reservation replay, immutable request identity, one dispatch and exact result reuse', t => {
  const { store, run, operation } = fixture(t);
  const reserved = store.reserve(operation);
  assert.deepEqual(store.reserve(operation), reserved);
  assert.throws(() => store.reserve({ ...operation, requestSha: sha('other') }), /identity/i);
  assert.throws(() => store.reserve({ ...operation, operationId: randomUUID() }), /unresolved/i);
  const dispatch = store.beginDispatch(operation);
  assert.throws(() => store.beginDispatch(operation), /dispatch/i);
  assert.equal(store.recover(operation).action, 'needs-human');
  assert.throws(() => finish(store, operation, randomUUID()), /dispatch/i);
  const saved = finish(store, operation, dispatch.dispatchId);
  assert.equal(store.recover(operation).action, 'reuse');
  assert.equal(store.recover(operation).output, proposal);
  assert.deepEqual(finish(store, operation, dispatch.dispatchId), saved);
  assert.throws(() => finish(store, operation, dispatch.dispatchId, 101), /identity/i);
  assert.throws(() => store.acknowledge({ ...operation, resultSha: sha('wrong'), applicationSha: sha('candidate') }), /result/i);
  const applied = store.acknowledge({ ...operation, resultSha: saved.resultSha, applicationSha: sha('candidate') });
  assert.deepEqual(store.acknowledge({ ...operation, resultSha: saved.resultSha, applicationSha: sha('candidate') }), applied);
  assert.throws(() => store.acknowledge({ ...operation, resultSha: saved.resultSha, applicationSha: sha('different') }), /identity/i);
  assert.equal(store.recover(operation).action, 'applied');
  assert.equal(store.status(run.runId).calls, 1);
  assert.equal(store.status(run.runId).chargedTokens, 100);
});
test('unknown charge retains reservation, rejects additional work and invalid or secret output', t => {
  const { store, run, operation } = fixture(t);
  store.reserve(operation);
  const { dispatchId } = store.beginDispatch(operation);
  assert.throws(() => finish(store, operation, dispatchId, 501), /budget/i);
  assert.throws(() => finish(store, operation, dispatchId, 100, 'leak '+secret), /secret/i);
  assert.throws(() => finish(store, operation, dispatchId, 100, 'x'.repeat(250001)), /output/i);
  assert.throws(() => store.reserve({ ...operation, operationId: randomUUID() }), /unresolved/i);
  assert.equal(store.status(run.runId).chargedTokens, 500);
  assert.equal(store.recover(operation).action, 'needs-human');
  for (const name of fs.readdirSync(path.dirname(store.filename))) {
    assert.ok(!fs.readFileSync(path.join(path.dirname(store.filename), name)).includes(Buffer.from(secret)));
  }
});
test('run caps and original deadline cannot be changed, known tokens reconcile, no budget reset', t => {
  const { store, run, operation } = fixture(t, { maxCalls: 1 });
  assert.throws(() => store.createRun({ ...run, deadlineAt: run.deadlineAt + 1000 }), /identity/i);
  store.reserve(operation); const { dispatchId } = store.beginDispatch(operation);
  const saved = finish(store, operation, dispatchId);
  store.acknowledge({ ...operation, resultSha: saved.resultSha, applicationSha: sha('candidate') });
  assert.throws(() => store.reserve({ ...operation, operationId: randomUUID(), maxTokens: 1 }), /call budget/i);
  assert.throws(() => store.recover({ ...operation, runId: randomUUID() }), /operation/i);
});

test('50 actual SIGKILL process fault trials: unknown never dispatches twice, committed result reused', { timeout: 120000 }, async t => {
  const windows = ['reserved', 'dispatched', 'responded', 'recorded', 'applied'];
  const counts = Object.fromEntries(windows.map(window => [window, 0]));
  let unknown = 0, reused = 0, calls = 0;
  for (const window of windows) {
    for (let trial = 0; trial < 10; trial++) {
      const { root, store, run, operation } = fixture(t);
      const providerLog = path.join(root, 'provider-count');
      const child = fork(new URL('./model-operation-worker.mjs', import.meta.url), [root, window, providerLog, JSON.stringify(operation)], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
      });
      const exited = once(child, 'exit');
      try {
        const [message] = await Promise.race([once(child, 'message'), exited.then(() => { throw new Error('Worker exited before fault barrier'); })]);
        assert.equal(message.window, window);
        child.kill('SIGKILL');
        assert.deepEqual(await exited, [null, 'SIGKILL']);
      } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }
      // 独立连接读取已经真正提交的 SQLite 状态，绝不靠内存或子进程返回结果。
      const reopened = new ModelOperationStore(root);
      try {
        const recovered = reopened.recover(operation);
        const providerCalls = fs.existsSync(providerLog) ? fs.readFileSync(providerLog, 'utf8').split('\n').filter(Boolean).length : 0;
        assert.equal(providerCalls, ['responded', 'recorded', 'applied'].includes(window) ? 1 : 0);
        if (window === 'reserved') {
          assert.equal(recovered.action, 'dispatch');
          const dispatch = reopened.beginDispatch(operation);
          finish(reopened, operation, dispatch.dispatchId);
        } else if (window === 'dispatched' || window === 'responded') {
          assert.equal(recovered.action, 'needs-human'); unknown++;
          assert.throws(() => reopened.beginDispatch(operation), /dispatch/i);
          assert.throws(() => reopened.reserve({ ...operation, operationId: randomUUID() }), /unresolved/i);
          assert.equal(reopened.status(run.runId).chargedTokens, 500);
        } else {
          assert.equal(recovered.action, window === 'recorded' ? 'reuse' : 'applied');
          if (window === 'recorded') { assert.equal(recovered.output, proposal); reused++; }
          assert.throws(() => reopened.beginDispatch(operation), /dispatch/i);
        }
        calls += providerCalls; counts[window]++;
      } finally { reopened.close(); }
    }
  }
  assert.deepEqual(Object.values(counts), [10, 10, 10, 10, 10]);
  assert.equal(unknown, 20); assert.equal(reused, 10); assert.equal(calls, 30);
  console.log(JSON.stringify({ event: 'model-operation-process-faults', trials: 50, windows: counts,
    unknown, reused, fakeProviderCallsBeforeKill: calls, automaticResends: 0, paidCalls: 0 }));
});

test('deadline expiry blocks sending or application without discarding known late usage', async t => {
  const { store, run, operation } = fixture(t, { deadlineAt: Date.now() + 500 });
  store.reserve(operation); const { dispatchId } = store.beginDispatch(operation);
  while (Date.now() <= run.deadlineAt + 10) await new Promise(resolve => setTimeout(resolve, 20));
  const saved = finish(store, operation, dispatchId);
  assert.equal(store.status(run.runId).chargedTokens, 100);
  assert.equal(store.recover(operation).reason, 'deadline-exceeded');
  assert.throws(() => store.acknowledge({ ...operation, resultSha: saved.resultSha, applicationSha: sha('candidate') }), /deadline/i);
  assert.throws(() => store.beginDispatch(operation), /dispatch/i);
});

test('tampered result and unsafe private paths fail closed', t => {
  const { store, operation } = fixture(t);
  store.reserve(operation); const { dispatchId } = store.beginDispatch(operation);
  const saved = finish(store, operation, dispatchId);
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(store.filename);
  try { db.prepare('UPDATE model_operations SET output=? WHERE operation_id=?').run('tampered', operation.operationId); }
  finally { db.close(); }
  assert.throws(() => store.recover(operation), /digest/i);
  assert.throws(() => store.acknowledge({ ...operation, resultSha: saved.resultSha, applicationSha: sha('candidate') }), /digest/i);
  assert.throws(() => new ModelOperationStore(process.cwd()), /private/i);
  const link = path.join(path.dirname(store.filename), 'link'); fs.symlinkSync(path.dirname(store.filename), link);
  assert.throws(() => new ModelOperationStore(link), /unsafe/i);
});

test('ten pairs of independent contenders receive exactly one send permit', { timeout: 30000 }, async t => {
  for (let trial = 0; trial < 10; trial++) {
    const { root, store, operation, run } = fixture(t);
    store.reserve(operation);
    const contenders = [0, 1].map(() => fork(new URL('./model-operation-worker.mjs', import.meta.url), [root, 'race', '-', JSON.stringify(operation)], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [] }));
    const exits = contenders.map(child => once(child, 'exit'));
    try {
      const replies = await Promise.all(contenders.map(child => Promise.race([once(child, 'message').then(([message]) => message), once(child, 'exit').then(() => { throw new Error('Contender exited without receipt'); })])));
      assert.equal(replies.filter(reply => reply.permitted).length, 1);
      assert.equal(replies.filter(reply => reply.denied).length, 1);
      assert.equal(store.status(run.runId).calls, 1);
      assert.equal(store.recover(operation).reason, 'unknown-provider-outcome');
    } finally {
      for (const child of contenders) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await Promise.all(exits);
    }
  }
  console.log(JSON.stringify({ event: 'model-operation-dispatch-races', pairs: 10, duplicatePermits: 0 }));
});

test('v1 migration preserves unknown dispatch and cannot infer an absent request', t=>{
  const {store,operation,root}=fixture(t);
  store.reserve(operation);
  store.beginDispatch(operation);
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(store.filename);
  try { db.exec('DROP TABLE model_requests; PRAGMA user_version=1;'); }
  finally { db.close(); }
  const migrated=new ModelOperationStore(root);
  t.after(()=>migrated.close());
  assert.throws(()=>migrated.savedRequest(operation.runId,operation.operationId),/missing/i);
  assert.equal(migrated.recover(operation).action,'needs-human');
  assert.throws(()=>migrated.beginDispatch(operation),/do not resend/i);
});
