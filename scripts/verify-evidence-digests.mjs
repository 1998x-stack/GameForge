#!/usr/bin/env node
/**
 * Verify R1.4 evidence digests recorded in the local journal against the
 * evidence files.
 *
 * Canonical rule: an evidence digest is the SHA-256 of the evidence file's
 * exact bytes. One legacy record (R14-WP01-WP02-002) instead carries the
 * SHA-256 of the sorted JSON `artifacts` map; such records are reported as
 * `legacy-map` and do not fail the check, so append-only history stays
 * auditable without rewriting it.
 *
 * Usage: node scripts/verify-evidence-digests.mjs [stateDir]
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const stateDir = path.resolve(process.argv[2] ?? path.join(process.cwd(), '.state', 'r1.4'));
const evidenceDir = path.join(stateDir, 'evidence');
const journal = path.join(stateDir, 'journal.jsonl');

const shaFile = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// Python's json.dumps(sort_keys=True) (the legacy producer) separates items
// with ", " and keys with ": ", unlike compact JSON.stringify.
function pythonJson(value) {
  if (Array.isArray(value)) return '[' + value.map(pythonJson).join(', ') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .map((key) => JSON.stringify(key) + ': ' + pythonJson(value[key])).join(', ') + '}';
  }
  return JSON.stringify(value);
}

const shaArtifactMap = (file) => {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data.artifacts !== 'object' || data.artifacts === null) return [];
    const text = pythonJson(data.artifacts);
    return [
      createHash('sha256').update(text).digest('hex'),
      createHash('sha256').update(JSON.stringify(data.artifacts)).digest('hex'),
    ];
  } catch { return []; }
};

if (!fs.existsSync(journal) || !fs.existsSync(evidenceDir)) {
  console.log('skip: no local R1.4 state directory at ' + stateDir);
  process.exit(0);
}

const files = fs.readdirSync(evidenceDir).sort();
const digests = new Map();
for (const name of files) {
  const digest = shaFile(path.join(evidenceDir, name));
  if (!digests.has(digest)) digests.set(digest, []);
  digests.get(digest).push(name);
}

const recorded = new Map();
for (const line of fs.readFileSync(journal, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const entry = JSON.parse(line);
  if (!entry.evidenceDigest) continue;
  if (entry.event !== 'COMMIT_INTENT_EVIDENCE' && entry.event !== 'COMMITTED') continue;
  const task = entry.taskId ?? '?';
  if (!recorded.has(entry.evidenceDigest)) recorded.set(entry.evidenceDigest, new Set());
  recorded.get(entry.evidenceDigest).add(task);
}

let canonical = 0;
const legacy = [];
const missing = [];
for (const [digest, tasks] of recorded) {
  if (digests.has(digest)) { canonical += 1; continue; }
  const match = files.find((name) => shaArtifactMap(path.join(evidenceDir, name)).includes(digest));
  if (match) legacy.push({ digest, tasks: [...tasks], file: match });
  else missing.push({ digest, tasks: [...tasks] });
}

console.log('canonical (file-bytes) matches: ' + canonical);
for (const item of legacy) {
  console.log('legacy-map digest: ' + item.digest.slice(0, 12) +
    ' tasks=' + item.tasks.join(',') + ' file=' + item.file);
}
for (const item of missing) {
  console.log('MISSING: ' + item.digest.slice(0, 12) + ' tasks=' + item.tasks.join(','));
}
process.exitCode = missing.length ? 1 : 0;
