import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { CONFIG } from '@/lib/config';
import type { LoopState } from './state';

export type JobMode = 'verify' | 'develop' | 'step';
export interface Lease { project: string; owner: string; epoch: number }
export interface VersionRow {
  buildId: string;
  inputsSha: string;
  htmlSha: string;
  createdAt: string;
  payload: string;
}
export interface Job extends Lease {
  mode: JobMode;
  status: 'queued' | 'running' | 'idle';
  pid: number;
  until: number;
  updated: number;
  run: string;
}
const { leaseMs, maxConcurrent, sqliteBusyMs, commandRetentionMs } = CONFIG.forge;
/**
 * Runtime state lives under the repository by default. Deployments and test
 * harnesses can point it at a private directory with an absolute
 * AI_GAME_STATE_ROOT so the checkout itself is never mutated.
 */
export function forgeStateDirectory(): string {
  const configured = process.env.AI_GAME_STATE_ROOT;
  if (configured !== undefined && configured.trim() !== '') {
    if (!path.isAbsolute(configured)) throw new Error('AI_GAME_STATE_ROOT must be an absolute path');
    return path.resolve(configured);
  }
  return path.join(process.cwd(), '.gameforge');
}
export function forgeStateDatabase(): string {
  return path.join(forgeStateDirectory(), 'forge.sqlite');
}

// Only IDs from the server's own user_space are eligible for automatic recovery.
// An injected driver or a unit-test workspace must never supply a path to a worker.
export function projectKey(root: string) {
  const id = path.basename(root);
  return CONFIG.validation.uuidPattern.test(id) && path.resolve(root) === path.join(process.cwd(), 'user_space', id)
    ? id : createHash('sha256').update(path.resolve(root)).digest('hex');
}

export class JobStore {
  private readonly db: DatabaseSync;
  private writing = false;
  constructor(file: string) {
    // Webpack 5 in Next 14 cannot bundle the node:sqlite scheme. Load only in Node.
    const sqlite = process.getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite') | undefined;
    if (!sqlite) throw new Error('GameForge requires Node.js 22.13 or newer with SQLite');
    this.db = new sqlite.DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout = ${sqliteBusyMs};
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS jobs (
        project TEXT PRIMARY KEY, run TEXT NOT NULL DEFAULT '', checkpoint TEXT,
        mode TEXT NOT NULL DEFAULT 'step', status TEXT NOT NULL DEFAULT 'idle',
        epoch INTEGER NOT NULL DEFAULT 0, owner TEXT NOT NULL DEFAULT '',
        pid INTEGER NOT NULL DEFAULT 0, until INTEGER NOT NULL DEFAULT 0,
        updated INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS job_status ON jobs(status, updated);
      CREATE TABLE IF NOT EXISTS quality_slots (
        ticket INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT UNIQUE NOT NULL,
        active INTEGER NOT NULL DEFAULT 0, until INTEGER NOT NULL, pid INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sandbox_runs (
        run TEXT PRIMARY KEY, pid INTEGER NOT NULL, started INTEGER NOT NULL, directory TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS commands (
        project TEXT NOT NULL, command TEXT NOT NULL, digest TEXT NOT NULL,
        result TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(project, command)
      );
      CREATE TABLE IF NOT EXISTS candidates (
        project TEXT NOT NULL, run TEXT NOT NULL, attempt INTEGER NOT NULL,
        source TEXT NOT NULL, digest TEXT NOT NULL, tokens INTEGER NOT NULL,
        PRIMARY KEY(project, run, attempt)
      );
      CREATE TABLE IF NOT EXISTS versions (
        project TEXT NOT NULL, buildId TEXT NOT NULL, inputsSha TEXT NOT NULL,
        htmlSha TEXT NOT NULL, createdAt TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(project, buildId)
      );
      CREATE INDEX IF NOT EXISTS version_history ON versions(project, createdAt DESC);
    `);
  }
  close() { this.db.close(); }
  trackSandbox(run: string, directory: string) {
    this.db.prepare('INSERT INTO sandbox_runs (run,pid,started,directory) VALUES (?,?,?,?)')
      .run(run, process.pid, Date.now(), directory);
  }
  deferSandboxCleanup(run: string) {
    this.db.prepare('UPDATE sandbox_runs SET pid=0 WHERE run=? AND pid=?').run(run, process.pid);
  }
  sandboxRuns() {
    return this.db.prepare('SELECT run,pid,started,directory FROM sandbox_runs WHERE pid<>?')
      .all(process.pid) as { run: string; pid: number; started: number; directory: string }[];
  }
  forgetSandbox(run: string) {
    this.db.prepare('DELETE FROM sandbox_runs WHERE run=?').run(run);
  }
  saveVersion(project: string, row: VersionRow) {
    if (!this.writing) throw new Error('Version requires an active transaction');
    const { buildId, inputsSha, htmlSha, createdAt, payload } = row;
    this.db.prepare('INSERT INTO versions(project, buildId, inputsSha, htmlSha, createdAt, payload) VALUES (?, ?, ?, ?, ?, ?)')
      .run(project, buildId, inputsSha, htmlSha, createdAt, payload);
  }
  version(project: string, buildId: string) {
    return this.db.prepare('SELECT buildId, inputsSha, htmlSha, createdAt, payload FROM versions WHERE project=? AND buildId=?')
      .get(project, buildId) as unknown as VersionRow | undefined;
  }
  versions(project: string, accepted?: string) {
    // Keep the last accepted release in reach even after many unaccepted drafts.
    return this.db.prepare(`
      SELECT buildId, createdAt FROM versions WHERE project=?
        AND (buildId = ? OR buildId IN (
          SELECT buildId FROM versions WHERE project=? ORDER BY createdAt DESC LIMIT ?
        )) ORDER BY createdAt DESC`)
      .all(project, accepted ?? '', project, CONFIG.forge.historyLimit + 1) as unknown as Pick<VersionRow, 'buildId' | 'createdAt'>[];
  }
  // Manual tests, agent contracts and Forge share one FIFO on this host.
  // A slot expires even when the owning process cannot run its finally block.
  joinQualityQueue(token: string, now = Date.now()) {
    return this.transaction(() => {
      this.reapQualitySlots(now);
      const { maxQueued, maxConcurrent: capacity, queueTimeoutMs } = CONFIG.sandbox;
      const size = this.db.prepare('SELECT count(*) AS n FROM quality_slots').get();
      if (Number(size?.n) >= maxQueued + capacity) throw new Error('Playtest queue capacity exceeded');
      this.db.prepare('INSERT INTO quality_slots (token,until,pid) VALUES (?,?,?)')
        .run(token, now + queueTimeoutMs, process.pid);
      return this.claimQualitySlot(token, now);
    });
  }
  private reapQualitySlots(now: number) {
    this.db.prepare('DELETE FROM quality_slots WHERE until<=?').run(now);
    for (const row of this.db.prepare('SELECT DISTINCT pid FROM quality_slots WHERE pid<>?').all(process.pid)) {
      const pid = Number(row.pid);
      if (pid <= 0) continue;
      try { process.kill(pid, 0); } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
          this.db.prepare('DELETE FROM quality_slots WHERE pid=?').run(pid);
        }
      }
    }
  }
  claimQualitySlot(token: string, now = Date.now()) {
    return this.transaction(() => {
      this.reapQualitySlots(now);
      const row = this.db.prepare('SELECT ticket,active,until FROM quality_slots WHERE token=?').get(token);
      if (!row || Number(row.until) <= now) throw new Error('Playtest queue wait expired');
      if (row.active) return true;
      const ahead = this.db.prepare(
        'SELECT count(*) AS n FROM quality_slots WHERE until>? AND (active=1 OR ticket<?)',
      ).get(now, Number(row.ticket));
      if (Number(ahead?.n) >= CONFIG.sandbox.maxConcurrent) return false;
      this.db.prepare('UPDATE quality_slots SET active=1,until=? WHERE token=?').run(now + leaseMs, token);
      return true;
    });
  }
  renewQualitySlot(token: string, now = Date.now()) {
    return this.db.prepare('UPDATE quality_slots SET until=? WHERE token=? AND active=1 AND until>?')
      .run(now + leaseMs, token, now).changes === 1;
  }
  leaveQualityQueue(token: string) {
    this.db.prepare('DELETE FROM quality_slots WHERE token=?').run(token);
  }
  // All callbacks are synchronous. Network requests and browser tests run outside transactions.
  transaction<T>(work: () => T): T {
    if (this.writing) return work();
    this.db.exec('BEGIN IMMEDIATE');
    this.writing = true;
    try {
      const result = work();
      if (result instanceof Promise) throw new Error('Cannot hold a Forge transaction across await');
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.writing = false;
    }
  }
  ensure(project: string) {
    this.db.prepare('INSERT OR IGNORE INTO jobs (project) VALUES (?)').run(project);
  }
  job(project: string) {
    return this.db.prepare('SELECT project, run, mode, status, owner, epoch, pid, until, updated FROM jobs WHERE project=?')
      .get(project) as unknown as Job | undefined;
  }
  pending() {
    return this.db.prepare("SELECT project, run, mode, status, owner, epoch, pid, until, updated FROM jobs WHERE status != 'idle' ORDER BY updated")
      .all() as unknown as Job[];
  }
  checkpoint(project: string) {
    const row = this.db.prepare('SELECT checkpoint FROM jobs WHERE project=?').get(project);
    return row?.checkpoint as string | null | undefined;
  }
  save(project: string, state: LoopState, raw: string) {
    if (!this.writing) throw new Error('Checkpoint requires a command or a valid execution lease');
    this.db.prepare('UPDATE jobs SET checkpoint=?, run=? WHERE project=?').run(raw, state.id, project);
    if (!state.generationReserved) {
      this.db.prepare('DELETE FROM candidates WHERE project=?').run(project);
    }
  }
  enqueue(project: string, mode: JobMode) {
    this.ensure(project);
    const change = this.db.prepare(`UPDATE jobs SET status='queued', mode=?, updated=?
      WHERE project=? AND status='idle'`).run(mode, Date.now(), project);
    if (change.changes !== 1) throw new Error('Runner busy');
  }
  claim(project: string, now = Date.now()): Lease | null {
    return this.transaction(() => {
      const row = this.job(project);
      if (!row || row.status === 'idle' || (row.status === 'running' && row.until > now)) return null;
      const count = this.db.prepare("SELECT count(*) AS n FROM jobs WHERE status='running' AND until>?").get(now);
      if (Number(count?.n) >= maxConcurrent) return null;
      const lease = { project, owner: randomUUID(), epoch: row.epoch + 1 };
      this.db.prepare(`UPDATE jobs SET status='running', owner=?, epoch=?, pid=?, until=?, updated=?
        WHERE project=?`).run(lease.owner, lease.epoch, process.pid, now + leaseMs, now, project);
      return lease;
    });
  }
  // A dead PID on this single machine can be reclaimed before the full lease timeout.
  // PID reuse only delays recovery. Elapsed leases are still fenced by owner + epoch.
  expireDead(job: Job) {
    if (job.pid <= 0 || job.pid === process.pid || job.until <= Date.now()) return;
    try { process.kill(job.pid, 0); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') {
        this.db.prepare('UPDATE jobs SET until=0 WHERE project=? AND owner=? AND epoch=?')
          .run(job.project, job.owner, job.epoch);
      }
    }
  }
  renew({ project, owner, epoch }: Lease, now = Date.now()) {
    const changes = this.db.prepare(`UPDATE jobs SET until=?, updated=? WHERE project=?
      AND status='running' AND owner=? AND epoch=? AND until>?`)
      .run(now + leaseMs, now, project, owner, epoch, now);
    return changes.changes === 1;
  }
  commit<T>(lease: Lease, work: () => T): T {
    return this.transaction(() => {
      const row = this.job(lease.project);
      if (row?.status !== 'running' || row.epoch !== lease.epoch || row.owner !== lease.owner || row.until <= Date.now()) {
        throw new Error('Execution lease lost');
      }
      return work();
    });
  }
  release({ project, owner, epoch }: Lease) {
    return this.db.prepare(`UPDATE jobs SET status='idle', owner='', pid=0, until=0, updated=?
      WHERE project=? AND owner=? AND epoch=?`).run(Date.now(), project, owner, epoch).changes === 1;
  }
  finish({ project, owner, epoch }: Lease, succeeded: boolean, now = Date.now()) {
    // Do not set a lost or crashed execution to idle. A successor must still see it.
    const assignment = succeeded
      ? "status='idle', owner='', pid=0, until=0, updated=?"
      : 'until=0, updated=?';
    return this.db.prepare(`UPDATE jobs SET ${assignment} WHERE project=? AND owner=? AND epoch=?
      AND status='running' AND until>?`).run(now, project, owner, epoch, now).changes === 1;
  }
  rememberCandidate(project: string, state: LoopState, source: string, tokens: number) {
    if (!this.writing || !state.generationReserved) throw new Error('Missing generation reservation');
    const digest = createHash('sha256').update(source).digest('hex');
    this.db.prepare('INSERT INTO candidates (project,run,attempt,source,digest,tokens) VALUES (?,?,?,?,?,?)')
      .run(project, state.id, state.attempt, source, digest, tokens);
  }
  candidate(project: string, state: LoopState) {
    const row = this.db.prepare('SELECT source,digest,tokens FROM candidates WHERE project=? AND run=? AND attempt=?')
      .get(project, state.id, state.attempt);
    if (!row) return;
    const source = String(row.source);
    if (createHash('sha256').update(source).digest('hex') !== row.digest) throw new Error('Invalid saved candidate');
    return { source, tokens: Number(row.tokens) };
  }
  command<T>(project: string, id: string | undefined, digest: string, work: () => T): T {
    return this.transaction(() => {
      if (!id) return work();
      if (!CONFIG.validation.uuidPattern.test(id)) throw new Error('Invalid command ID');
      const saved = this.db.prepare('SELECT digest,result FROM commands WHERE project=? AND command=?').get(project, id);
      if (saved) {
        if (saved.digest !== digest) throw new Error('Command parameters changed');
        return JSON.parse(String(saved.result)) as T;
      }
      const result = work();
      if (result instanceof Promise) throw new Error('Command must be synchronous');
      this.db.prepare('DELETE FROM commands WHERE created<?').run(Date.now() - commandRetentionMs);
      this.db.prepare('INSERT INTO commands VALUES (?,?,?,?,?)')
        .run(project, id, digest, JSON.stringify(result), Date.now());
      return result;
    });
  }
}

const shared = globalThis as typeof globalThis & {
  forgeStore?: JobStore;
  forgeScope?: AsyncLocalStorage<Lease>;
};
export const execution = shared.forgeScope ??= new AsyncLocalStorage<Lease>();
export function store() {
  if (!shared.forgeStore) {
    if (process.env.NODE_ENV === 'test') shared.forgeStore = new JobStore(':memory:');
    else {
      const dir = forgeStateDirectory(), filename = forgeStateDatabase();
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stat = fs.lstatSync(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink() ||
          (fs.lstatSync(filename, { throwIfNoEntry: false })?.isSymbolicLink())) {
        throw new Error('Invalid private Forge directory');
      }
      if (process.env.AI_GAME_STATE_ROOT && (stat.mode & 0o077) !== 0) {
        throw new Error('AI_GAME_STATE_ROOT must be private (mode 0700)');
      }
      shared.forgeStore = new JobStore(filename);
    }
  }
  return shared.forgeStore;
}
export function currentStore() {
  if (shared.forgeStore) return shared.forgeStore;
  if (process.env.NODE_ENV === 'test') return undefined;
  // Configuration and private-directory violations must fail closed: swallow
  // only the absence of a database, never an invalid or insecure state root.
  const database = forgeStateDatabase();
  return fs.existsSync(database) ? store() : undefined;
}
export function fenced<T>(root: string, work: () => T): T {
  const lease = execution.getStore();
  if (!lease) return work();
  if (projectKey(root) !== lease.project) throw new Error('Wrong project for execution lease');
  return store().commit(lease, work);
}
