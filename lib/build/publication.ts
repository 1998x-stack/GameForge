import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { store } from '@/lib/agent-loop/job-store';
import { CONFIG } from '@/lib/config';
import { validateWorkspacePath } from '@/lib/security/validation';
import type { GameBuildManifest } from './artifacts';
import { activeAttempt, finishAttempt } from './attempts';

// A single SQLite writer guards recovery and publication across workers. A
// fully prepared directory becomes visible in one rename. Only the last file
// (latest.json) commits the change. Never read target paths from a journal.
const pending = 'output/.publishing';
const sha = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const file = (root: string, name: string) => validateWorkspacePath(name, root, true);
const stat = (name: string) => fs.lstatSync(name, { throwIfNoEntry: false });
const names = (scene: boolean) => [
  'output/build-manifest.json', 'output/index.html', ...(scene ? ['scene3d.json'] : []), 'output/latest.json',
];
interface Plan {
  build: string;
  create: boolean;
  scene: boolean;
  attempt?: string;
  before: (string | null)[];
  after: string[];
}

function bytes(name: string, limit: number = CONFIG.build.maxHtmlBytes) {
  const info = fs.lstatSync(name);
  if (!info.isFile() || info.size > limit) throw new Error('Invalid build destination');
  return fs.readFileSync(name);
}

function readPlan(root: string): Plan {
  const plan: Plan = JSON.parse(bytes(file(root, pending + '/plan.json'), 4096).toString('utf8'));
  const size = names(plan.scene).length;
  const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const id = (value: unknown) => typeof value === 'string' && CONFIG.validation.uuidPattern.test(value);
  if (!id(plan.build) || (plan.attempt !== undefined && !id(plan.attempt)) ||
      typeof plan.create !== 'boolean' || typeof plan.scene !== 'boolean' ||
      !Array.isArray(plan.before) || !Array.isArray(plan.after) ||
      plan.before.length !== size || plan.after.length !== size ||
      !plan.before.every(value => value === null || hash(value)) || !plan.after.every(hash) ||
      plan.after[0] !== plan.after[size - 1]) throw new Error('Invalid interrupted build journal');
  return plan;
}

function retire(root: string) {
  // Remove the marker atomically. Interrupted recursive cleanup must never
  // destroy a backup that a later recovery still needs.
  const done = file(root, 'output/.publish-' + crypto.randomUUID());
  fs.renameSync(file(root, pending), done);
  try { fs.rmSync(done, { recursive: true, force: true }); }
  catch { console.warn('Could not clean a temporary build directory'); }
}

function settle(root: string, plan: Plan, committed: boolean) {
  if (plan.attempt) finishAttempt(root, plan.attempt, committed ? plan.build : undefined);
  retire(root);
}

function recover(root: string) {
  const dir = file(root, pending);
  if (!stat(dir)) return;
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('Invalid interrupted build directory');
  const plan = readPlan(root);
  const destinations = names(plan.scene);
  const allowed = new Set(['plan.json', ...destinations.flatMap((_, i) => [i + '.old', i + '.new'])]);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !allowed.has(entry.name)) throw new Error('Unexpected file in build journal');
  }
  const last = destinations.length - 1;
  const committed = !stat(file(root, pending + '/' + last + '.new'));
  // Verify *all* live files and required backups before changing any of them.
  // Edits made outside GameForge while it was stopped must be left intact.
  const restore: { target: string; backup?: string }[] = [];
  for (const [i, name] of destinations.entries()) {
    const target = file(root, name);
    const actual = stat(target) ? sha(bytes(target)) : null;
    if (!committed && actual === plan.before[i]) continue;
    // The draft is independently editable, including while the server is
    // stopped. A newer local save must not be replaced by a rollback.
    if (name === 'scene3d.json' && actual !== plan.after[i]) continue;
    if (actual !== plan.after[i]) throw new Error('Build recovery stopped: file changed outside the studio');
    if (committed) continue;
    const backup = plan.before[i] ? file(root, pending + '/' + i + '.old') : undefined;
    if (backup && sha(bytes(backup)) !== plan.before[i]) throw new Error('Build backup failed integrity check');
    restore.push({ target, backup });
  }
  const archive = file(root, 'output/builds/' + plan.build);
  if (committed || (plan.create && stat(archive))) {
    const metadata = file(root, 'output/builds/' + plan.build + '/manifest.json');
    if (sha(bytes(metadata, 4096)) !== plan.after[0]) throw new Error('Build archive changed during recovery');
    if (!committed) {
      // Preserve a detached archive outside the list of downloadable versions.
      const detached = file(root, 'output/builds/.staging-' + plan.build);
      if (stat(detached)) throw new Error('Build staging path is occupied');
      fs.renameSync(archive, detached);
    }
  }
  for (const { target, backup } of restore.reverse()) {
    if (backup) fs.renameSync(backup, target);
    else fs.unlinkSync(target);
  }
  settle(root, plan, committed);
}

export function recoverPublication(root: string) {
  // Normal reads need no writer and do not create a job database.
  if (stat(file(root, pending))) store().transaction(() => recover(root));
}

export function publishBuildFiles(root: string, manifest: GameBuildManifest, html: Buffer,
  scene: Buffer | undefined, create: boolean) {
  store().transaction(() => {
    recover(root);
    const metadata = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    const files = [metadata, html, ...(scene ? [scene] : []), metadata];
    const plan: Plan = {
      build: manifest.buildId, scene: !!scene, create, attempt: activeAttempt(root),
      before: [], after: files.map(sha),
    };
    const targets = names(!!scene).map(name => file(root, name));
    const dir = file(root, pending);
    const stage = fs.mkdtempSync(file(root, 'output/.publish-'));
    const archive = file(root, 'output/builds/' + manifest.buildId);
    const prepared = file(root, 'output/builds/.staging-' + manifest.buildId);
    try {
      if (create && stat(archive)) throw new Error('Build ID already exists');
      for (const [i, target] of targets.entries()) {
        const old = stat(target) ? bytes(target) : null;
        plan.before.push(old ? sha(old) : null);
        if (old) fs.writeFileSync(path.join(stage, i + '.old'), old, { flag: 'wx', mode: 0o600 });
        fs.writeFileSync(path.join(stage, i + '.new'), files[i], { flag: 'wx', mode: 0o600 });
      }
      fs.writeFileSync(path.join(stage, 'plan.json'), JSON.stringify(plan), { flag: 'wx', mode: 0o600 });
      fs.renameSync(stage, dir);
    } finally {
      if (stat(stage)) fs.rmSync(stage, { recursive: true, force: true });
    }
    try {
      for (const [i, target] of targets.entries()) {
        if (create && i === targets.length - 1) fs.renameSync(prepared, archive);
        fs.renameSync(path.join(dir, i + '.new'), target);
      }
    } catch (error) {
      recover(root);
      throw error;
    }
    // The pointer is committed. Leave the marker for retry on cleanup failure
    // instead of reporting a failed build and deleting a live archive.
    try { settle(root, plan, true); }
    catch { console.warn('Build committed. Cleanup will resume on next access.'); }
  });
}
