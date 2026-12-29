/** Verify-only durable scheduling primitives. No model, approval or artifact I/O. */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const ownerPattern = /^[a-zA-Z0-9_.:-]{1,128}$/;
const steps = new Set(['planning','building','testing','reviewing']);
const executingPhases = "'planning','building','testing','reviewing'";
const activePhases = "'planning','building','testing','reviewing','awaiting-approval'";
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const requireUuid = value => { if (typeof value !== 'string' || !uuid.test(value)) throw new Error('Invalid identifier'); };
const requireDigest = value => { if (typeof value !== 'string' || !digest.test(value)) throw new Error('Invalid evidence digest'); };
const requireInt = (value, min, max) => { if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('Invalid numeric bound'); };
const requireOwner = owner => { if (typeof owner !== 'string' || !ownerPattern.test(owner)) throw new Error('Invalid worker owner'); };
const asObject = row => row ? {...row} : null;

const schema = `
CREATE TABLE queue_settings (id INTEGER PRIMARY KEY CHECK(id=1), max_concurrent INTEGER NOT NULL CHECK(max_concurrent BETWEEN 1 AND 128), max_pending INTEGER NOT NULL CHECK(max_pending BETWEEN max_concurrent AND 1128), paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)));
CREATE TABLE runs (
  run_id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode='verify'),
  phase TEXT NOT NULL CHECK(phase IN ('planning','building','testing','reviewing','awaiting-approval','needs-human','cancelled','accepted')),
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
  created_at INTEGER NOT NULL, deadline_at INTEGER NOT NULL CHECK(deadline_at>created_at),
  input_sha TEXT NOT NULL, contract_sha TEXT, build_id TEXT, html_sha TEXT, artifact_sha TEXT,
  report_id TEXT, report_sha TEXT, report_status TEXT CHECK(report_status IN ('passed','failed','incomplete')),
  model_calls INTEGER NOT NULL DEFAULT 0 CHECK(model_calls=0)
);
CREATE UNIQUE INDEX one_active_run ON runs(project_id) WHERE phase IN (${activePhases});
CREATE TABLE jobs (
  job_id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(run_id),
  step TEXT NOT NULL CHECK(step IN ('planning','building','testing','reviewing')),
  status TEXT NOT NULL CHECK(status IN ('queued','leased','done','cancelled')),
  owner TEXT, epoch INTEGER NOT NULL DEFAULT 0 CHECK(epoch>=0),
  attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt>=0),
  available_at INTEGER NOT NULL, lease_until INTEGER,
  UNIQUE(run_id,step), CHECK(status!='leased' OR (owner IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX job_dispatch ON jobs(status,available_at,lease_until);
CREATE TABLE events (
  run_id TEXT NOT NULL REFERENCES runs(run_id), seq INTEGER NOT NULL,
  kind TEXT NOT NULL, at INTEGER NOT NULL, detail TEXT NOT NULL,
  PRIMARY KEY(run_id,seq)
);
CREATE TABLE commands (
  project_id TEXT NOT NULL, command_id TEXT NOT NULL, payload_sha TEXT NOT NULL,
  result TEXT NOT NULL, PRIMARY KEY(project_id,command_id)
);
`;
const approvalSchema = `
CREATE TABLE accepted_runs (project_id TEXT PRIMARY KEY, run_id TEXT NOT NULL UNIQUE REFERENCES runs(run_id), build_id TEXT NOT NULL);
CREATE INDEX project_runs ON runs(project_id,created_at);
CREATE UNIQUE INDEX unique_build ON runs(build_id) WHERE build_id IS NOT NULL;
CREATE UNIQUE INDEX unique_report ON runs(report_id) WHERE report_id IS NOT NULL;
`;
const runColumns = `run_id AS runId, project_id AS projectId, mode, phase, revision,
 created_at AS createdAt, deadline_at AS deadlineAt, input_sha AS inputSha,
 contract_sha AS contractSha, build_id AS buildId, html_sha AS htmlSha, artifact_sha AS artifactSha,
 report_id AS reportId, report_sha AS reportSha, report_status AS reportStatus, model_calls AS modelCalls`;
const leaseColumns = `j.job_id AS jobId, j.run_id AS runId, j.step, j.owner, j.epoch, j.attempt,
 j.lease_until AS leaseUntil, r.project_id AS projectId, r.revision, r.deadline_at AS deadlineAt,
 r.input_sha AS inputSha, r.contract_sha AS contractSha, r.build_id AS buildId,
 r.html_sha AS htmlSha, r.artifact_sha AS artifactSha, r.report_id AS reportId, r.report_sha AS reportSha, r.report_status AS reportStatus`;

export class VerifyJobStore {
  #db;
  #maxConcurrent;
  #maxPending;

  /** Open a database in a caller-owned service-private directory. */
  constructor(filename, {maxConcurrent=3,maxPending=maxConcurrent+12} = {}) {
    requireInt(maxConcurrent, 1, 128);
    requireInt(maxPending,maxConcurrent,1128);
    if (!path.isAbsolute(filename)) throw new Error('Database path must be absolute');
    const parent = path.dirname(filename);
    fs.mkdirSync(parent, {recursive:true, mode:0o700});
    if (fs.realpathSync(parent) !== parent) throw new Error('Database directory must not traverse symlinks');
    try { fs.closeSync(fs.openSync(filename, 'wx', 0o600)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error('Unsafe database file permissions');
    this.#maxConcurrent = maxConcurrent;
    this.#maxPending = maxPending;
    const DatabaseSync = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync;
    if (!DatabaseSync) throw new Error('Durable Verify requires Node 22.16+ with node:sqlite');
    this.#db = new DatabaseSync(filename);
    try {
      this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      this.#transaction(() => {
        const version = this.#db.prepare('PRAGMA user_version').get().user_version;
        if (version === 0) {
          this.#db.exec(schema + approvalSchema + 'PRAGMA user_version=4;');
          this.#db.prepare('INSERT INTO queue_settings(id,max_concurrent,max_pending) VALUES(1,?,?)').run(maxConcurrent,maxPending);
        } else if (version === 1) {
          this.#db.exec(approvalSchema + 'ALTER TABLE runs ADD COLUMN artifact_sha TEXT; PRAGMA user_version=3;');
        } else if (version === 2) {
          // Never bless existing bytes by backfilling a missing trusted digest.
          this.#db.exec('ALTER TABLE runs ADD COLUMN artifact_sha TEXT; PRAGMA user_version=3;');
        } else if (version !== 3 && version !== 4) throw new Error('Unsupported durable queue schema');
        // 旧轮次保持原状态；若当前存量超出上限，仅阻止新增，不取消或重置任何任务。
        if (version >= 1 && version <= 3) {
          this.#db.exec('ALTER TABLE queue_settings ADD COLUMN max_pending INTEGER NOT NULL DEFAULT 1128 CHECK(max_pending BETWEEN max_concurrent AND 1128);');
          this.#db.prepare('UPDATE queue_settings SET max_pending=? WHERE id=1').run(maxPending);
          this.#db.exec('ALTER TABLE queue_settings ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)); PRAGMA user_version=4;');
        }
        const settings=this.#db.prepare('SELECT max_concurrent,max_pending FROM queue_settings WHERE id=1').get();
        if (settings?.max_concurrent!==maxConcurrent || settings.max_pending!==maxPending) throw new Error('Queue capacity configuration mismatch');
      });
    } catch (error) { this.#db.close(); throw error; }
  }
  close() { this.#db.close(); }
  /** Read-only operator view. No private content, credentials or source paths. */
  controlStatus() {
    const row=this.#db.prepare(`SELECT paused,max_pending AS maxPending,max_concurrent AS maxConcurrent,
      (SELECT COUNT(*) FROM jobs WHERE status='queued') AS queued,
      (SELECT COUNT(*) FROM jobs WHERE status='leased') AS leased,
      (SELECT COUNT(*) FROM runs WHERE phase='awaiting-approval') AS awaitingApproval
      FROM queue_settings WHERE id=1`).get();
    return {...row,paused:row.paused===1};
  }
  #assertOpen() {
    if (this.#db.prepare('SELECT paused FROM queue_settings WHERE id=1').get().paused===1) throw new Error('Durable Verify queue is paused');
  }
  /** Trusted maintenance only; never expose to a development agent or HTTP tool. */
  setPaused(paused) {
    if (typeof paused!=='boolean') throw new Error('Invalid maintenance action');
    return this.#transaction(()=>{
      const current=this.controlStatus();
      if (current.paused===paused) return current;
      this.#db.prepare('UPDATE queue_settings SET paused=? WHERE id=1').run(Number(paused));
      if (paused) {
        // 先撤销执行权，再允许维护。保留任务、原期限和已提交制品；迟到提交由 epoch 拒绝。
        const now=this.#now();
        const leases=this.#db.prepare("SELECT run_id,step,epoch FROM jobs WHERE status='leased'").all();
        this.#db.prepare("UPDATE jobs SET status='queued',owner=NULL,epoch=epoch+1,lease_until=NULL WHERE status='leased'").run();
        for (const lease of leases) this.#event(lease.run_id,'lease-revoked',now,{step:lease.step,epoch:lease.epoch,reason:'maintenance'});
      }
      return this.controlStatus();
    });
  }
  #transaction(fn) {
    this.#db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.#db.exec('COMMIT'); return result; }
    catch (error) { this.#db.exec('ROLLBACK'); throw error; }
  }
  #now() { return this.#db.prepare("SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) AS now").get().now; }
  #event(runId, kind, now, detail={}) {
    this.#db.prepare(`INSERT INTO events(run_id,seq,kind,at,detail)
      SELECT ?,COALESCE(MAX(seq),0)+1,?,?,? FROM events WHERE run_id=?`)
      .run(runId,kind,now,JSON.stringify(detail),runId);
  }
  #enqueue(runId, step, now) {
    if (!steps.has(step)) throw new Error('Invalid job step');
    this.#db.prepare("INSERT INTO jobs(job_id,run_id,step,status,available_at) VALUES(?,?,?,'queued',?)")
      .run(randomUUID(),runId,step,now);
  }
  #replay(projectId,commandId,payloadSha) {
    const row = this.#db.prepare('SELECT payload_sha,result FROM commands WHERE project_id=? AND command_id=?').get(projectId,commandId);
    if (!row) return null;
    if (row.payload_sha !== payloadSha) throw new Error('Command payload does not match original');
    return JSON.parse(row.result);
  }
  #record(projectId,commandId,payloadSha,result) {
    this.#db.prepare('INSERT INTO commands(project_id,command_id,payload_sha,result) VALUES(?,?,?,?)')
      .run(projectId,commandId,payloadSha,JSON.stringify(result));
    return result;
  }
  getRun(runId) {
    requireUuid(runId);
    return asObject(this.#db.prepare('SELECT '+runColumns+' FROM runs WHERE run_id=?').get(runId));
  }
  latestRun(projectId) {
    requireUuid(projectId);
    return asObject(this.#db.prepare('SELECT '+runColumns+' FROM runs WHERE project_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(projectId));
  }
  runsForProject(projectId,limit=12) {
    requireUuid(projectId); requireInt(limit,1,100);
    return this.#db.prepare('SELECT '+runColumns+' FROM runs WHERE project_id=? ORDER BY created_at DESC,rowid DESC LIMIT ?').all(projectId,limit).map(asObject);
  }
  runForBuild(projectId,buildId) {
    requireUuid(projectId); requireUuid(buildId);
    return asObject(this.#db.prepare('SELECT '+runColumns+' FROM runs WHERE project_id=? AND build_id=?').get(projectId,buildId));
  }
  runForReport(projectId,reportId) {
    requireUuid(projectId); requireUuid(reportId);
    return asObject(this.#db.prepare('SELECT '+runColumns+' FROM runs WHERE project_id=? AND report_id=?').get(projectId,reportId));
  }
  acceptedRun(projectId) {
    requireUuid(projectId);
    const pointer=this.#db.prepare('SELECT run_id,build_id FROM accepted_runs WHERE project_id=?').get(projectId);
    if (!pointer) return null;
    const run=this.getRun(pointer.run_id);
    if (!run || run.phase!=='accepted' || run.buildId!==pointer.build_id || run.projectId!==projectId) throw new Error('Invalid accepted pointer');
    return run;
  }
  events(runId) {
    requireUuid(runId);
    return this.#db.prepare('SELECT seq,kind,at,detail FROM events WHERE run_id=? ORDER BY seq').all(runId)
      .map(row => ({...row,detail:JSON.parse(row.detail)}));
  }
  /** Duplicate commands return the original result, never a new deadline or run.
   * @param {{projectId:string,commandId:string,inputSha:string,durationMs:number,expectedRunId?:string|null,expectedRevision?:number|null}} input
   */
  createVerify({projectId,commandId,inputSha,durationMs,expectedRunId=undefined,expectedRevision=undefined}) {
    requireUuid(projectId); requireUuid(commandId); requireDigest(inputSha); requireInt(durationMs,1000,600000);
    if (expectedRunId !== undefined && expectedRunId !== null) requireUuid(expectedRunId);
    if (expectedRevision !== undefined && expectedRevision !== null) requireInt(expectedRevision,0,Number.MAX_SAFE_INTEGER);
    const payloadSha = hash(['verify',projectId,inputSha,durationMs,expectedRunId,expectedRevision]);
    return this.#transaction(() => {
      const replay = this.#replay(projectId,commandId,payloadSha);
      if (replay) return replay;
      this.#assertOpen();
      const now = this.#now();
      this.#expire(now);
      if (expectedRunId !== undefined) {
        const previous = this.latestRun(projectId);
        if ((previous?.runId ?? null) !== expectedRunId || (previous?.revision ?? null) !== expectedRevision) throw new Error('Run revision changed');
      }
      if (this.#db.prepare(`SELECT 1 FROM runs WHERE project_id=? AND phase IN (${activePhases})`).get(projectId)) throw new Error('Project already has an active run');
      // 事务内计算执行中的逻辑轮次，不按单个步骤计数；下一步入队不会消耗新名额。
      // 已待审核的轮次不占执行容量，但仍受每项目唯一活动轮次约束。
      const pending=this.#db.prepare(`SELECT COUNT(*) AS n FROM runs WHERE phase IN (${executingPhases})`).get().n;
      if (pending>=this.#maxPending) throw new Error('Verify queue capacity exceeded');
      const runId = randomUUID(), deadlineAt = now+durationMs;
      this.#db.prepare("INSERT INTO runs(run_id,project_id,mode,phase,created_at,deadline_at,input_sha) VALUES(?,?,'verify','planning',?,?,?)")
        .run(runId,projectId,now,deadlineAt,inputSha);
      this.#enqueue(runId,'planning',now);
      this.#event(runId,'created',now);
      return this.#record(projectId,commandId,payloadSha,{runId,deadlineAt});
    });
  }
  #expire(now) {
    const rows = this.#db.prepare("SELECT run_id FROM runs WHERE deadline_at<=? AND phase IN ('planning','building','testing','reviewing')").all(now);
    for (const {run_id:runId} of rows) {
      this.#db.prepare("UPDATE runs SET phase='needs-human',revision=revision+1 WHERE run_id=?").run(runId);
      this.#db.prepare("UPDATE jobs SET status='cancelled',epoch=epoch+1,lease_until=NULL WHERE run_id=? AND status IN ('queued','leased')").run(runId);
      this.#event(runId,'deadline-exceeded',now);
    }
  }
  #lease(jobId) {
    return asObject(this.#db.prepare('SELECT '+leaseColumns+' FROM jobs j JOIN runs r ON r.run_id=j.run_id WHERE j.job_id=?').get(jobId));
  }
  /** The lock and epoch are database-owned and shared by all processes. */
  claim(owner,leaseMs) {
    requireOwner(owner); requireInt(leaseMs,1,120000);
    return this.#transaction(() => {
      if (this.controlStatus().paused) return null;
      const now = this.#now();
      this.#expire(now);
      const count = this.#db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status='leased' AND lease_until>?").get(now).n;
      if (count >= this.#maxConcurrent) return null;
      const job = this.#db.prepare(`SELECT j.job_id,r.deadline_at FROM jobs j JOIN runs r ON r.run_id=j.run_id
        WHERE j.step=r.phase AND r.deadline_at>? AND j.available_at<=?
        AND (j.status='queued' OR (j.status='leased' AND j.lease_until<=?))
        ORDER BY j.available_at,j.job_id LIMIT 1`).get(now,now,now);
      if (!job) return null;
      this.#db.prepare("UPDATE jobs SET status='leased',owner=?,epoch=epoch+1,attempt=attempt+1,lease_until=? WHERE job_id=?")
        .run(owner,Math.min(job.deadline_at,now+leaseMs),job.job_id);
      const lease = this.#lease(job.job_id);
      this.#event(lease.runId,'claimed',now,{step:lease.step,owner,epoch:lease.epoch});
      return lease;
    });
  }
  #owned(input,now) {
    requireUuid(input.jobId); requireOwner(input.owner); requireInt(input.epoch,1,Number.MAX_SAFE_INTEGER);
    requireInt(input.expectedRevision,0,Number.MAX_SAFE_INTEGER);
    const row = this.#db.prepare(`SELECT ${leaseColumns} FROM jobs j JOIN runs r ON r.run_id=j.run_id
      WHERE j.job_id=? AND j.status='leased' AND j.owner=? AND j.epoch=? AND j.lease_until>?
      AND r.deadline_at>? AND r.revision=? AND r.phase=j.step`).get(input.jobId,input.owner,input.epoch,now,now,input.expectedRevision);
    if (!row) throw new Error('Stale lease or run revision');
    if (input.inputSha !== row.inputSha) throw new Error('Run input changed');
    return row;
  }
  heartbeat(input,leaseMs) {
    requireInt(leaseMs,1,120000);
    return this.#transaction(() => {
      const now=this.#now(), lease=this.#owned(input,now);
      this.#db.prepare('UPDATE jobs SET lease_until=? WHERE job_id=?')
        .run(Math.min(lease.deadlineAt,Math.max(lease.leaseUntil,now+leaseMs)),lease.jobId);
      return this.#lease(lease.jobId);
    });
  }
  /** Only the current lease may commit a strictly ordered verify transition. */
  complete(input) {
    return this.#transaction(() => {
      const now=this.#now(), lease=this.#owned(input,now);
      let next;
      switch (lease.step) {
        case 'planning':
          requireDigest(input.contractSha);
          this.#db.prepare('UPDATE runs SET contract_sha=? WHERE run_id=?').run(input.contractSha,lease.runId);
          next='building'; break;
        case 'building':
          requireUuid(input.buildId); requireDigest(input.htmlSha); requireDigest(input.artifactSha);
          this.#db.prepare('UPDATE runs SET build_id=?,html_sha=?,artifact_sha=? WHERE run_id=?').run(input.buildId,input.htmlSha,input.artifactSha,lease.runId);
          next='testing'; break;
        case 'testing':
          requireUuid(input.reportId); requireDigest(input.reportSha);
          if (!['passed','failed','incomplete'].includes(input.reportStatus)) throw new Error('Invalid report status');
          this.#db.prepare('UPDATE runs SET report_id=?,report_sha=?,report_status=? WHERE run_id=?').run(input.reportId,input.reportSha,input.reportStatus,lease.runId);
          next=input.reportStatus==='passed'?'reviewing':'needs-human'; break;
        case 'reviewing':
          if (!lease.buildId || !lease.artifactSha || !lease.reportId || lease.reportStatus!=='passed') throw new Error('Missing passing evidence');
          next='awaiting-approval'; break;
        default: throw new Error('Invalid verify transition');
      }
      this.#db.prepare("UPDATE jobs SET status='done',lease_until=NULL WHERE job_id=?").run(lease.jobId);
      this.#db.prepare('UPDATE runs SET phase=?,revision=revision+1 WHERE run_id=?').run(next,lease.runId);
      if (steps.has(next)) this.#enqueue(lease.runId,next,now);
      this.#event(lease.runId,'step-completed',now,{step:lease.step,next,owner:lease.owner,epoch:lease.epoch});
      return this.getRun(lease.runId);
    });
  }
  /** Fail closed without exposing raw worker exceptions, source or credentials. */
  fail(input, reasonCode) {
    if (!['input-changed','invalid-evidence','execution-failed','environment-unavailable'].includes(reasonCode)) throw new Error('Invalid failure reason');
    return this.#transaction(() => {
      const now=this.#now(), lease=this.#owned(input,now);
      this.#db.prepare("UPDATE jobs SET status='done',lease_until=NULL WHERE job_id=?").run(lease.jobId);
      this.#db.prepare("UPDATE runs SET phase='needs-human',revision=revision+1 WHERE run_id=?").run(lease.runId);
      this.#event(lease.runId,'step-failed',now,{step:lease.step,reasonCode,epoch:lease.epoch});
      return this.getRun(lease.runId);
    });
  }
  /** Trusted human command only. Caller must independently validate immutable evidence.
   * @param {{projectId:string,commandId:string,runId:string,expectedRevision:number,buildId:string,reportId:string,inputSha:string,htmlSha:string,artifactSha?:string|null,reportSha:string,reviewed:boolean}} input
   */
  approve({projectId,commandId,runId,expectedRevision,buildId,reportId,inputSha,htmlSha,artifactSha=null,reportSha,reviewed}) {
    requireUuid(projectId); requireUuid(commandId); requireUuid(runId); requireUuid(buildId); requireUuid(reportId);
    requireInt(expectedRevision,0,Number.MAX_SAFE_INTEGER); requireDigest(inputSha); requireDigest(htmlSha); requireDigest(reportSha);
    if (reviewed!==true) throw new Error('Human review required');
    if (artifactSha!==null) requireDigest(artifactSha);
    // Keep exact v2 command replay readable without granting new unanchored approvals.
    const payload=['approve',projectId,runId,expectedRevision,buildId,reportId,inputSha,htmlSha,reportSha];
    if (artifactSha!==null) payload.push(artifactSha);
    const payloadSha=hash(payload);
    return this.#transaction(()=>{
      const replay=this.#replay(projectId,commandId,payloadSha);
      if (replay) return replay;
      this.#assertOpen();
      const run=this.getRun(runId);
      if (!run || run.projectId!==projectId || run.phase!=='awaiting-approval' || run.revision!==expectedRevision ||
          run.buildId!==buildId || run.reportId!==reportId || run.inputSha!==inputSha || run.htmlSha!==htmlSha ||
          !artifactSha || run.artifactSha!==artifactSha || run.reportSha!==reportSha || run.reportStatus!=='passed') throw new Error('Candidate identity or revision changed');
      this.#db.prepare("UPDATE runs SET phase='accepted',revision=revision+1 WHERE run_id=?").run(runId);
      this.#db.prepare('INSERT INTO accepted_runs(project_id,run_id,build_id) VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET run_id=excluded.run_id,build_id=excluded.build_id').run(projectId,runId,buildId);
      this.#event(runId,'human-approved',this.#now(),{buildId,reportId,artifactSha});
      return this.#record(projectId,commandId,payloadSha,this.getRun(runId));
    });
  }
  /** Cancellation invalidates all outstanding epochs atomically. */
  cancel({projectId,commandId,runId,expectedRevision}) {
    requireUuid(projectId); requireUuid(commandId); requireUuid(runId); requireInt(expectedRevision,0,Number.MAX_SAFE_INTEGER);
    const payloadSha=hash(['cancel',projectId,runId,expectedRevision]);
    return this.#transaction(() => {
      const replay=this.#replay(projectId,commandId,payloadSha);
      if (replay) return replay;
      this.#assertOpen();
      const run=this.getRun(runId);
      if (!run || run.projectId!==projectId || run.revision!==expectedRevision || !(steps.has(run.phase)||run.phase==='awaiting-approval')) throw new Error('Run changed or is not cancellable');
      this.#db.prepare("UPDATE jobs SET status='cancelled',epoch=epoch+1,lease_until=NULL WHERE run_id=? AND status IN ('queued','leased')").run(runId);
      this.#db.prepare("UPDATE runs SET phase='cancelled',revision=revision+1 WHERE run_id=?").run(runId);
      this.#event(runId,'cancelled',this.#now());
      return this.#record(projectId,commandId,payloadSha,this.getRun(runId));
    });
  }
}
