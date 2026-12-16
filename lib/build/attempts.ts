import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import { validateWorkspacePath } from '@/lib/security/validation';
import { CONFIG } from '@/lib/config';

interface Attempt {
  id: string;
  status: 'building' | 'failed' | 'built';
  updatedAt: string;
  buildId?: string;
}

const pointer = 'output/build-attempts/latest.json';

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
  const json = JSON.stringify(attempt);
  // Keep the start event even if the worker dies or later attempts succeed.
  const event = path.join(path.dirname(latest), attempt.id + '.' + attempt.status + '.json');
  fs.writeFileSync(event, json, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(temp, json, { flag: 'wx', mode: 0o600 });
  fs.renameSync(temp, latest);
}

export function trackBuild<T extends { success?: boolean; buildId?: string }>(
  root: string, build: () => T,
): T {
  const id = crypto.randomUUID();
  record(root, { id, status: 'building', updatedAt: new Date().toISOString() });
  let result: T | undefined;
  try {
    result = build();
    return result;
  } finally {
    const buildId = result?.success ? result.buildId : undefined;
    record(root, { id, status: buildId ? 'built' : 'failed', buildId, updatedAt: new Date().toISOString() });
  }
}
