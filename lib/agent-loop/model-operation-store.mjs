/** Trusted, private model-operation ledger. No provider, candidate I/O or approval capability. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
const MAX_OUTPUT_BYTES = 250000;
const MAX_RUN_MS = 3600000;
const MAX_TOKENS = 1000000;
const MAX_CALLS = 100;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const within = (root, file) => file === root || file.startsWith(root + path.sep);
const requireId = id => { if (typeof id !== 'string' || !UUID.test(id)) throw new Error('Invalid operation identifier'); };
const requireSha = digest => { if (typeof digest !== 'string' || !SHA.test(digest)) throw new Error('Invalid operation digest'); };
const requireInt = (value, min, max) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('Invalid operation numeric bound');
};
const schema = `
CREATE TABLE model_runs (
  run_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, deadline_at INTEGER NOT NULL,
  max_calls INTEGER NOT NULL CHECK(max_calls BETWEEN 1 AND 100),
  token_budget INTEGER NOT NULL CHECK(token_budget BETWEEN 1 AND 1000000)
);
CREATE TABLE model_operations (
  operation_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES model_runs(run_id),
  request_sha TEXT NOT NULL, max_tokens INTEGER NOT NULL CHECK(max_tokens BETWEEN 1 AND 1000000),
  state TEXT NOT NULL CHECK(state IN ('reserved','dispatched','recorded','applied')),
  dispatch_id TEXT UNIQUE, result_sha TEXT, output TEXT, tokens INTEGER,
  application_sha TEXT, reserved_at INTEGER NOT NULL, dispatched_at INTEGER, recorded_at INTEGER, applied_at INTEGER,
  CHECK((state='reserved' AND dispatch_id IS NULL) OR (state!='reserved' AND dispatch_id IS NOT NULL)),
  CHECK((state IN ('recorded','applied') AND result_sha IS NOT NULL AND output IS NOT NULL AND tokens BETWEEN 1 AND max_tokens)
    OR (state IN ('reserved','dispatched') AND result_sha IS NULL AND output IS NULL AND tokens IS NULL)),
  CHECK((state='applied' AND application_sha IS NOT NULL) OR (state!='applied' AND application_sha IS NULL))
);
CREATE INDEX model_run_operations ON model_operations(run_id);
CREATE UNIQUE INDEX one_unresolved_operation ON model_operations(run_id) WHERE state!='applied';
PRAGMA user_version=1;
`;
const runColumns = 'run_id AS runId, project_id AS projectId, deadline_at AS deadlineAt, max_calls AS maxCalls, token_budget AS tokenBudget';
const operationColumns = `operation_id AS operationId, run_id AS runId, request_sha AS requestSha,
 max_tokens AS maxTokens, state, dispatch_id AS dispatchId, result_sha AS resultSha,
 output, tokens, application_sha AS applicationSha, reserved_at AS reservedAt,
 dispatched_at AS dispatchedAt, recorded_at AS recordedAt, applied_at AS appliedAt`;

/**
 * 单机、可信服务进程专用。数据库不存凭据或原始请求，只记录请求摘要和有界候选结果。
 * 调用方必须在发送任何外部请求前持久化 dispatch 标记；该标记不可撤销。
 * 不提供未知结果的自动重试、预算重置或人工授权绕过接口。
 */
export class ModelOperationStore {
  #db;
  #filename;
  constructor(configuredRoot) {
    if (typeof configuredRoot !== 'string' || !path.isAbsolute(configuredRoot)) throw new Error('Private model operation root required');
    const root = path.resolve(configuredRoot), cwd = fs.realpathSync(process.cwd());
    if (within(root, cwd) || within(cwd, root)) throw new Error('Model operation root must be service-private');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(root);
    if (fs.realpathSync(root) !== root || !stat.isDirectory() || (stat.mode & 0o077) ||
        (process.getuid && stat.uid !== process.getuid())) throw new Error('Unsafe model operation root');
    this.#filename = path.join(root, 'model-operations.sqlite');
    try { fs.closeSync(fs.openSync(this.#filename, 'wx', 0o600)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    for (const filename of [this.#filename, this.#filename + '-wal', this.#filename + '-shm']) {
      const file = fs.lstatSync(filename, { throwIfNoEntry: false });
      if (file && (!file.isFile() || file.isSymbolicLink() || (file.mode & 0o077) ||
          (process.getuid && file.uid !== process.getuid()))) throw new Error('Unsafe model operation database');
    }
    const DatabaseSync = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync;
    if (!DatabaseSync) throw new Error('Model operation store requires Node 22.16+');
    this.#db = new DatabaseSync(this.#filename);
    try {
      this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      this.#transaction(() => {
        const version = this.#db.prepare('PRAGMA user_version').get().user_version;
        if (version === 0) this.#db.exec(schema);
        if (version <= 1) this.#db.exec(`CREATE TABLE model_requests(
          operation_id TEXT PRIMARY KEY REFERENCES model_operations(operation_id), body TEXT NOT NULL
        ); PRAGMA user_version=2;`);
        else if (version !== 2) throw new Error('Unsupported model operation schema');
      });
    } catch (error) { this.#db.close(); throw error; }
  }
  get filename() { return this.#filename; }
  close() { this.#db.close(); }
  #transaction(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.#db.exec('COMMIT'); return result; }
    catch (error) { this.#db.exec('ROLLBACK'); throw error; }
  }
  #now() { return this.#db.prepare("SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) AS now").get().now; }
  #run(runId) {
    requireId(runId);
    const run = this.#db.prepare('SELECT ' + runColumns + ' FROM model_runs WHERE run_id=?').get(runId);
    if (!run) throw new Error('Unknown model operation run');
    return { ...run };
  }
  #validateIdentity({ runId, operationId, requestSha, maxTokens }) {
    requireId(runId); requireId(operationId); requireSha(requestSha); requireInt(maxTokens, 1, MAX_TOKENS);
  }
  #lookup(operationId) {
    return this.#db.prepare('SELECT ' + operationColumns + ' FROM model_operations WHERE operation_id=?').get(operationId);
  }
  #identity(operation, row) {
    if (row.runId !== operation.runId || row.requestSha !== operation.requestSha || row.maxTokens !== operation.maxTokens) {
      throw new Error('Model operation identity mismatch');
    }
  }
  #operation(operation) {
    this.#validateIdentity(operation);
    const row = this.#lookup(operation.operationId);
    if (!row) throw new Error('Unknown model operation');
    this.#identity(operation, row);
    return row;
  }
  #public(row) {
    // 仅返回元数据；只有 recover 的已知结果分支可以读取候选内容。
    const { output, dispatchId, ...metadata } = row;
    return { ...metadata };
  }
  #checkResult(row) {
    if (typeof row.output !== 'string' || hash([row.operationId, row.requestSha, row.tokens, row.output]) !== row.resultSha) {
      throw new Error('Model operation result digest mismatch');
    }
  }
  #requireTime(run) {
    if (this.#now() >= run.deadlineAt) throw new Error('Model operation deadline exceeded');
  }
  #usage(runId) {
    const row = this.#db.prepare(`SELECT COUNT(*) AS reservations,
      COALESCE(SUM(CASE WHEN state!='reserved' THEN 1 ELSE 0 END),0) AS calls,
      COALESCE(SUM(CASE WHEN state='reserved' THEN 0 ELSE COALESCE(tokens,max_tokens) END),0) AS chargedTokens,
      COALESCE(SUM(COALESCE(tokens,max_tokens)),0) AS committedTokens
      FROM model_operations WHERE run_id=?`).get(runId);
    return { ...row };
  }
  /** 固定预算和绝对截止时间；同一 run 的创建重放不能修改它们。 */
  createRun({ runId, projectId, deadlineAt, maxCalls, tokenBudget }) {
    requireId(runId); requireId(projectId); requireInt(deadlineAt, 1, Number.MAX_SAFE_INTEGER);
    requireInt(maxCalls, 1, MAX_CALLS); requireInt(tokenBudget, 1, MAX_TOKENS);
    const input = { runId, projectId, deadlineAt, maxCalls, tokenBudget };
    return this.#transaction(() => {
      const row = this.#db.prepare('SELECT ' + runColumns + ' FROM model_runs WHERE run_id=?').get(runId);
      if (row) {
        if (hash(row) !== hash(input)) throw new Error('Model run identity mismatch');
        return { ...row };
      }
      const now = this.#now();
      if (deadlineAt <= now || deadlineAt - now > MAX_RUN_MS) throw new Error('Invalid model operation deadline');
      this.#db.prepare('INSERT INTO model_runs VALUES(?,?,?,?,?)').run(runId, projectId, deadlineAt, maxCalls, tokenBudget);
      return input;
    });
  }
  status(runId) {
    return this.#transaction(() => ({ ...this.#run(runId), ...this.#usage(runId) }));
  }
  /** 预留同时约束调用次数与总 token；未知结果继续占用额度。 */
  savedRequest(runId, operationId) {
    requireId(runId); requireId(operationId);
    const row = this.#db.prepare(`SELECT body FROM model_requests JOIN model_operations USING(operation_id)
      WHERE run_id=? AND operation_id=?`).get(runId, operationId);
    if (!row) throw new Error('Missing saved model request');
    try { return JSON.parse(row.body); }
    catch { throw new Error('Corrupt saved model request'); }
  }
  // Only the trusted executor supplies a screened canonical body. Persist it
  // atomically with the reservation, before a dispatch permit can be issued.
  reserve(operation, body) {
    this.#validateIdentity(operation);
    const { runId, operationId, requestSha, maxTokens } = operation;
    if (body !== undefined && (typeof body !== 'string' || Buffer.byteLength(body)>250000)) {
      throw new Error('Invalid saved request size');
    }
    return this.#transaction(() => {
      const prior = this.#lookup(operationId);
      if (prior) {
        this.#identity(operation, prior);
        if (body !== undefined) {
          const saved = this.#db.prepare('SELECT body FROM model_requests WHERE operation_id=?').get(operationId);
          if (saved && saved.body !== body) throw new Error('Saved request identity mismatch');
          if (!saved) this.#db.prepare('INSERT INTO model_requests VALUES(?,?)').run(operationId, body);
        }
        return this.#public(prior);
      }
      const run = this.#run(runId); this.#requireTime(run);
      if (this.#db.prepare("SELECT 1 FROM model_operations WHERE run_id=? AND state!='applied'").get(runId)) {
        throw new Error('Unresolved model operation; manual reconciliation required');
      }
      const usage = this.#usage(runId);
      if (usage.reservations >= run.maxCalls) throw new Error('Model call budget exhausted');
      if (usage.committedTokens + maxTokens > run.tokenBudget) throw new Error('Model token budget exhausted');
      this.#db.prepare(`INSERT INTO model_operations(operation_id,run_id,request_sha,max_tokens,state,reserved_at)
        VALUES(?,?,?,?,'reserved',?)`).run(operationId, runId, requestSha, maxTokens, this.#now());
      if (body !== undefined) this.#db.prepare('INSERT INTO model_requests VALUES(?,?)').run(operationId, body);
      return this.#public(this.#operation(operation));
    });
  }
  /** 一次性发送许可。即使进程在实际发送前死亡，也不再发第二张许可。 */
  beginDispatch(operation) {
    return this.#transaction(() => {
      const row = this.#operation(operation);
      if (row.state !== 'reserved') throw new Error('Model dispatch already committed; do not resend');
      this.#requireTime(this.#run(row.runId));
      const dispatchId = randomUUID();
      this.#db.prepare("UPDATE model_operations SET state='dispatched',dispatch_id=?,dispatched_at=? WHERE operation_id=?")
        .run(dispatchId, this.#now(), row.operationId);
      return { operationId: row.operationId, dispatchId, requestSha: row.requestSha, maxTokens: row.maxTokens };
    });
  }
  /** 先落盘已知结果，再允许应用；凭据只在调用栈中检查，永不写数据库。 */
  recordResult(receipt, secrets) {
    const { dispatchId, output, tokens } = receipt;
    requireId(dispatchId);
    if (typeof output !== 'string' || !output || Buffer.byteLength(output, 'utf8') > MAX_OUTPUT_BYTES) throw new Error('Invalid model output size');
    if (!Array.isArray(secrets) || secrets.some(secret => typeof secret !== 'string' || !secret)) throw new Error('Invalid ephemeral secret list');
    if (secrets.some(secret => output.includes(secret))) throw new Error('Model output contains a secret');
    return this.#transaction(() => {
      const row = this.#operation(receipt);
      if (row.dispatchId !== dispatchId || row.state === 'reserved') throw new Error('Model dispatch identity mismatch');
      if (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > row.maxTokens) throw new Error('Model usage exceeds reserved budget');
      const resultSha = hash([row.operationId, row.requestSha, tokens, output]);
      if (row.state !== 'dispatched') {
        this.#checkResult(row);
        if (row.resultSha !== resultSha) throw new Error('Model result identity mismatch');
        return this.#public(row);
      }
      // 允许记录迟到的已知费用结果，但截止时间之后仍禁止应用候选。
      this.#db.prepare("UPDATE model_operations SET state='recorded',result_sha=?,output=?,tokens=?,recorded_at=? WHERE operation_id=?")
        .run(resultSha, output, tokens, this.#now(), row.operationId);
      return this.#public(this.#operation(receipt));
    });
  }
  /** 恢复只能返回既定下一步；dispatch 只是建议，必须再通过原子 beginDispatch。 */
  recover(operation) {
    return this.#transaction(() => {
      const row = this.#operation(operation), run = this.#run(row.runId);
      const metadata = this.#public(row);
      if (row.state === 'applied') { this.#checkResult(row); return { action: 'applied', ...metadata }; }
      if (row.state === 'dispatched') return { action: 'needs-human', reason: 'unknown-provider-outcome', ...metadata };
      if (this.#now() >= run.deadlineAt) return { action: 'needs-human', reason: 'deadline-exceeded', ...metadata };
      if (row.state === 'reserved') return { action: 'dispatch', ...metadata };
      this.#checkResult(row);
      return { action: 'reuse', output: row.output, ...metadata };
    });
  }
  /** 仅可信调用方可登记应用回执；这里不执行文件写入或产品审批。 */
  acknowledge(receipt) {
    requireSha(receipt.resultSha); requireSha(receipt.applicationSha);
    return this.#transaction(() => {
      const row = this.#operation(receipt);
      if (!['recorded', 'applied'].includes(row.state) || row.resultSha !== receipt.resultSha) throw new Error('Model result identity mismatch');
      this.#checkResult(row);
      if (row.state === 'applied') {
        if (row.applicationSha !== receipt.applicationSha) throw new Error('Model application identity mismatch');
        return this.#public(row);
      }
      this.#requireTime(this.#run(row.runId));
      this.#db.prepare("UPDATE model_operations SET state='applied',application_sha=?,applied_at=? WHERE operation_id=?")
        .run(receipt.applicationSha, this.#now(), row.operationId);
      return this.#public(this.#operation(receipt));
    });
  }
}
