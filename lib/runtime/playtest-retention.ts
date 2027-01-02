import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from '@/lib/config';
import { validateWorkspacePath } from '@/lib/security/validation';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REPORT = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;
const CAPTURE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-([a-zA-Z0-9_-]{1,64})\.jpg$/;

const INPROGRESS = /^\.inprogress-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Announce that a runner is currently writing artifacts for this run id, so a
 * concurrent prune in another process cannot delete them before the report
 * exists. The marker lives in the playtest directory and is removed by the
 * runner in its finally block.
 */
export function markPlaytestRunActive(root: string, runId: string): void {
  if (!UUID.test(runId)) throw new Error('Invalid playtest run id');
  const dir = validateWorkspacePath('output/playtests', root, true);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.inprogress-' + runId), '', { flag: 'wx' });
}

export function clearPlaytestRunActive(root: string, runId: string): void {
  if (!UUID.test(runId)) return;
  const dir = validateWorkspacePath('output/playtests', root, true);
  fs.rmSync(path.join(dir, '.inprogress-' + runId), { force: true });
}

// A playtest run is bounded (120s wall clock, 40s sandbox timeout). A marker
// older than this is from a crashed process and must not protect its artifacts
// forever.
const STALE_MARKER_MS = 10 * 60_000;

function activeRunIds(dir: string): Set<string> {
  const ids = new Set<string>();
  const now = Date.now();
  for (const name of fs.readdirSync(dir)) {
    const match = INPROGRESS.exec(name);
    if (!match) continue;
    const file = path.join(dir, name);
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!entry || !entry.isFile() || entry.isSymbolicLink()) continue;
    if (now - entry.mtimeMs > STALE_MARKER_MS) {
      fs.rmSync(file, { force: true });
      continue;
    }
    ids.add(match[1]);
  }
  return ids;
}

/**
 * Report IDs the active loop still references. They are never pruned even if
 * they are older than the retention window, because approval and recovery
 * re-read those exact files.
 */
function protectedReportIds(root: string): Set<string> {
  const ids = new Set<string>();
  const file = validateWorkspacePath('output/agent-loop/state.json', root, true);
  try {
    if (!fs.existsSync(file)) return ids;
    const state = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      reportId?: unknown; tests?: { reportId?: unknown }[];
    };
    if (typeof state?.reportId === 'string' && UUID.test(state.reportId)) ids.add(state.reportId);
    if (Array.isArray(state?.tests)) {
      for (const test of state.tests) {
        if (test && typeof test.reportId === 'string' && UUID.test(test.reportId)) ids.add(test.reportId);
      }
    }
  } catch { /* a damaged checkpoint is handled by the loop loader, not retention */ }
  return ids;
}

/**
 * Bound playtest failure artifacts. Keeps the newest reports plus anything the
 * active loop still references, and removes only files matching the exact
 * report/capture names written by the quality runners.
 */
export function prunePlaytestArtifacts(
  root: string,
  limit = CONFIG.sandbox.playtestArtifactLimit,
  protectedRunIds: readonly string[] = [],
): string[] {
  if (!fs.existsSync(root)) return [];
  const dir = validateWorkspacePath('output/playtests', root, true);
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid playtest artifact directory');
  const protectedIds = protectedReportIds(root);
  for (const id of protectedRunIds) {
    if (UUID.test(id)) protectedIds.add(id);
  }
  for (const id of activeRunIds(dir)) protectedIds.add(id);
  const reports: { id: string; file: string; mtime: number }[] = [];
  for (const name of fs.readdirSync(dir)) {
    const match = REPORT.exec(name);
    if (!match) continue;
    const file = path.join(dir, name);
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!entry || !entry.isFile() || entry.isSymbolicLink()) continue;
    reports.push({ id: match[1], file, mtime: entry.mtimeMs });
  }
  reports.sort((a, b) => b.mtime - a.mtime);
  const keep = new Set(protectedIds);
  for (const report of reports.slice(0, Math.max(0, limit))) keep.add(report.id);
  const deleted: string[] = [];
  for (const report of reports) {
    if (keep.has(report.id)) continue;
    fs.rmSync(report.file, { force: true });
    deleted.push(path.basename(report.file));
  }
  for (const name of fs.readdirSync(dir)) {
    const match = CAPTURE.exec(name);
    if (!match || keep.has(match[1])) continue;
    const file = path.join(dir, name);
    const entry = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!entry || !entry.isFile() || entry.isSymbolicLink()) continue;
    fs.rmSync(file, { force: true });
    deleted.push(name);
  }
  return deleted;
}
