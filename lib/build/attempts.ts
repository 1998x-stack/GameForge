import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { validateWorkspacePath } from '@/lib/security/validation';
import { CONFIG } from '@/lib/config';

interface Attempt {
  id: string;
  status: 'building' | 'failed' | 'built';
  updatedAt: string;
  buildId?: string;
}

const pointer = 'output/build-attempts/latest.json';
const current = new AsyncLocalStorage<{ root: string; id: string }>();

export function activeAttempt(root: string) {
  const attempt = current.getStore();
  return attempt?.root === root ? attempt.id : undefined;
}

export function latestAttempt(root: string): Attempt | null {
  const file = validateWorkspacePath(pointer, root, true);
  if (!fs.existsSync(file)) return null;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 1024) return null;
  const record = JSON.parse(fs.readFileSync(file, 'utf8')) as Attempt;
  if (!CONFIG.validation.uuidPattern.test(record?.id) ||
      !['building', 'failed', 'built'].includes(record.status) ||
      !Number.isFinite(Date.parse(record.updatedAt)) ||
      (record.status === 'built' && !CONFIG.validation.uuidPattern.test(record.buildId || ''))) return null;
  return record;
}

function record(root: string, attempt: Attempt) {
  const latest = validateWorkspacePath(pointer, root, true);
  fs.mkdirSync(path.dirname(latest), { recursive: true });
  const temp = latest + '.' + crypto.randomUUID();
  let json = JSON.stringify(attempt);
  // Keep the start event even if the worker dies or later attempts succeed.
  const event = path.join(path.dirname(latest), attempt.id + '.' + attempt.status + '.json');
  const existing = fs.lstatSync(event, { throwIfNoEntry: false });
  if (existing && attempt.status !== 'building') {
    // A crash between the event and the latest pointer can leave an event
    // that already records this exact outcome.
    if (!existing.isFile() || existing.size > 1024) throw new Error('Invalid build event');
    json = fs.readFileSync(event, 'utf8');
    const prior = JSON.parse(json);
    if (prior.id !== attempt.id || prior.status !== attempt.status || prior.buildId !== attempt.buildId ||
        !Number.isFinite(Date.parse(prior.updatedAt))) throw new Error('Build event mismatch');
  } else fs.writeFileSync(event, json, { flag: 'wx', mode: 0o600 });
  try {
    fs.writeFileSync(temp, json, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, latest);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

export function finishAttempt(root: string, id: string, buildId?: string) {
  const attempt = latestAttempt(root);
  if (attempt?.id !== id || attempt.status !== 'building') return;
  record(root, { id, status: buildId ? 'built' : 'failed', buildId, updatedAt: new Date().toISOString() });
}

export function trackBuild<T extends { success?: boolean; buildId?: string }>(
  root: string, build: () => T,
): T {
  const id = crypto.randomUUID();
  record(root, { id, status: 'building', updatedAt: new Date().toISOString() });
  let result: T | undefined;
  try {
    result = current.run({ root, id }, build);
    return result;
  } finally {
    const buildId = result?.success ? result.buildId : undefined;
    try { finishAttempt(root, id, buildId); }
    catch (error) {
      if (!buildId) throw error;
      console.warn('Build committed. Attempt record unavailable.');
    }
  }
}
