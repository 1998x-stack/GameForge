#!/usr/bin/env node
/**
 * Verify the cumulative knowledge index (GF-022).
 *
 * The index is the auditable chain: lesson -> regression test -> real commit
 * -> tracked evidence. This verifier fails closed when any link is missing:
 *   - schema / required fields / duplicate ids, tests or commits
 *   - test files must exist and be git-tracked; every named case must really
 *     exist as a `test(...)` / `it(...)` declaration in that file
 *   - commits must be full 40-character SHAs that exist and are ancestors of HEAD
 *   - evidence paths must exist and be git-tracked
 *   - the index itself must be git-tracked
 *
 * Usage:
 *   node scripts/knowledge-index.mjs --verify [--root DIR] [--index PATH]
 * Exit codes: 0 valid, 1 invalid, 2 usage error.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_INDEX = 'docs/knowledge/index.json';
const REQUIRED_FIELDS = [
  'id', 'title', 'lesson', 'scope', 'tests', 'commits', 'evidence', 'tags', 'addedAt',
];
const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/;

/** Collect string names declared by `test(...)` or `it(...)` calls. */
export function collectTestNames(source) {
  const names = new Set();
  const patterns = [
    /\b(?:test|it)\s*\(\s*'((?:\\.|[^'\\])*)'/g,
    /\b(?:test|it)\s*\(\s*"((?:\\.|[^"\\])*)"/g,
    /\b(?:test|it)\s*\(\s*`((?:\\.|[^`\\])*)`/g,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(source)) !== null) {
      names.add(match[1].replace(/\\(['"`\\])/g, '$1'));
    }
  }
  return names;
}

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function isTracked(root, relative) {
  try {
    git(root, ['ls-files', '--error-unmatch', '--', relative]);
    return true;
  } catch {
    return false;
  }
}

function isCommit(root, sha) {
  try {
    git(root, ['cat-file', '-e', sha + '^{commit}']);
    git(root, ['merge-base', '--is-ancestor', sha, 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

function safeRelative(root, value) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.includes('\\')) return null;
  const normalized = path.posix.normalize(value);
  if (normalized.startsWith('..') || normalized === '.') return null;
  const resolved = path.resolve(root, normalized);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  return normalized;
}

function nonEmptyString(value, min, max) {
  return typeof value === 'string' && value.trim().length >= min && value.length <= max;
}

function checkEntry(root, entry, index, errors, testNamesCache) {
  const where = `entries[${index}]`;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    errors.push(`${where}: must be an object`);
    return;
  }
  const label = typeof entry.id === 'string' && entry.id ? `${where}(${entry.id})` : where;
  for (const field of REQUIRED_FIELDS) {
    if (!(field in entry)) errors.push(`${label}: missing required field "${field}"`);
  }
  for (const key of Object.keys(entry)) {
    if (!REQUIRED_FIELDS.includes(key)) errors.push(`${label}: unsupported field "${key}"`);
  }
  if (typeof entry.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$/.test(entry.id)) {
    errors.push(`${label}: id must be 3-80 identifier characters`);
  }
  if (!nonEmptyString(entry.title, 3, 200)) errors.push(`${label}: title must be 3-200 characters`);
  if (!nonEmptyString(entry.lesson, 10, 1200)) errors.push(`${label}: lesson must be 10-1200 characters`);
  if (!nonEmptyString(entry.scope, 2, 120)) errors.push(`${label}: scope must be 2-120 characters`);
  if (typeof entry.addedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.addedAt) ||
      Number.isNaN(Date.parse(entry.addedAt + 'T00:00:00Z'))) {
    errors.push(`${label}: addedAt must be a YYYY-MM-DD date`);
  }

  // Tags: non-empty unique short strings.
  if (!Array.isArray(entry.tags) || entry.tags.length < 1 || entry.tags.length > 12) {
    errors.push(`${label}: tags must contain 1-12 entries`);
  } else {
    const seen = new Set();
    for (const tag of entry.tags) {
      if (typeof tag !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,49}$/.test(tag)) {
        errors.push(`${label}: invalid tag ${JSON.stringify(tag)}`);
      } else if (seen.has(tag)) {
        errors.push(`${label}: duplicate tag "${tag}"`);
      } else {
        seen.add(tag);
      }
    }
  }

  // Tests: existing tracked file and a real test name inside it.
  if (!Array.isArray(entry.tests) || entry.tests.length < 1 || entry.tests.length > 12) {
    errors.push(`${label}: tests must contain 1-12 entries`);
  } else {
    const seen = new Set();
    for (const [i, item] of entry.tests.entries()) {
      const at = `${label}.tests[${i}]`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(`${at}: must be an object with file and name`);
        continue;
      }
      for (const key of Object.keys(item)) {
        if (key !== 'file' && key !== 'name') errors.push(`${at}: unsupported field "${key}"`);
      }
      const file = safeRelative(root, item.file);
      if (!file) {
        errors.push(`${at}: file must be a repository-relative path`);
      } else if (!TEST_FILE_PATTERN.test(file)) {
        errors.push(`${at}: file "${file}" is not a test file`);
      } else {
        const absolute = path.join(root, file);
        if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
          errors.push(`${at}: file "${file}" does not exist`);
        } else if (!isTracked(root, file)) {
          errors.push(`${at}: file "${file}" is not tracked by git`);
        } else {
          if (!testNamesCache.has(file)) {
            testNamesCache.set(file, collectTestNames(fs.readFileSync(absolute, 'utf8')));
          }
          if (!nonEmptyString(item.name, 1, 300)) {
            errors.push(`${at}: name must be 1-300 characters`);
          } else if (!testNamesCache.get(file).has(item.name)) {
            errors.push(`${at}: test name "${item.name}" not found in ${file}`);
          }
        }
      }
      const key = `${item.file}\u0000${item.name}`;
      if (seen.has(key)) errors.push(`${label}: duplicate test ${item.file} :: ${item.name}`);
      seen.add(key);
    }
  }

  // Commits: real full SHA in this repository, reachable from HEAD.
  if (!Array.isArray(entry.commits) || entry.commits.length < 1 || entry.commits.length > 8) {
    errors.push(`${label}: commits must contain 1-8 entries`);
  } else {
    const seen = new Set();
    for (const [i, sha] of entry.commits.entries()) {
      if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) {
        errors.push(`${label}.commits[${i}]: must be a 40-character lowercase commit SHA`);
        continue;
      }
      if (seen.has(sha)) {
        errors.push(`${label}: duplicate commit ${sha}`);
      } else if (!isCommit(root, sha)) {
        errors.push(`${label}.commits[${i}]: commit ${sha} does not exist in this repository or is not reachable from HEAD`);
      }
      seen.add(sha);
    }
  }

  // Evidence: tracked files in the repository.
  if (!Array.isArray(entry.evidence) || entry.evidence.length < 1 || entry.evidence.length > 8) {
    errors.push(`${label}: evidence must contain 1-8 entries`);
  } else {
    const seen = new Set();
    for (const [i, value] of entry.evidence.entries()) {
      const relative = safeRelative(root, value);
      if (!relative) {
        errors.push(`${label}.evidence[${i}]: must be a repository-relative path`);
        continue;
      }
      if (seen.has(relative)) {
        errors.push(`${label}: duplicate evidence "${relative}"`);
        continue;
      }
      seen.add(relative);
      const absolute = path.join(root, relative);
      if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
        errors.push(`${label}.evidence[${i}]: "${relative}" does not exist`);
      } else if (!isTracked(root, relative)) {
        errors.push(`${label}.evidence[${i}]: "${relative}" is not tracked by git`);
      }
    }
  }
}

export function verifyKnowledgeIndex({ root = process.cwd(), indexPath = DEFAULT_INDEX } = {}) {
  const resolvedRoot = path.resolve(root);
  const resolvedIndex = path.isAbsolute(indexPath) ? indexPath : path.join(resolvedRoot, indexPath);
  const errors = [];
  const stats = { entries: 0, tests: 0, commits: 0, evidence: 0 };
  if (!fs.existsSync(resolvedIndex)) {
    return { ok: false, errors: [`index file not found: ${resolvedIndex}`], stats };
  }
  const relativeIndex = path.relative(resolvedRoot, resolvedIndex).split(path.sep).join('/');
  if (relativeIndex.startsWith('..')) {
    errors.push('index must live inside the repository root');
  } else if (!isTracked(resolvedRoot, relativeIndex)) {
    errors.push(`index ${relativeIndex} is not tracked by git`);
  }
  let index;
  try {
    index = JSON.parse(fs.readFileSync(resolvedIndex, 'utf8'));
  } catch (error) {
    return { ok: false, errors: ['index is not valid JSON: ' + error.message], stats };
  }
  if (!index || typeof index !== 'object' || Array.isArray(index)) {
    return { ok: false, errors: ['index must be a JSON object'], stats };
  }
  for (const key of Object.keys(index)) {
    if (!['schemaVersion', 'updatedAt', 'entries'].includes(key)) {
      errors.push(`index: unsupported field "${key}"`);
    }
  }
  if (index.schemaVersion !== 1) errors.push('index.schemaVersion must be 1');
  if (typeof index.updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(index.updatedAt) ||
      Number.isNaN(Date.parse(index.updatedAt + 'T00:00:00Z'))) {
    errors.push('index.updatedAt must be a YYYY-MM-DD date');
  }
  if (!Array.isArray(index.entries) || index.entries.length < 1) {
    errors.push('index.entries must be a non-empty array');
    return { ok: false, errors, stats };
  }
  const ids = new Set();
  const allTests = new Set();
  const testNamesCache = new Map();
  for (const [i, entry] of index.entries.entries()) {
    checkEntry(resolvedRoot, entry, i, errors, testNamesCache);
    if (entry && typeof entry.id === 'string') {
      if (ids.has(entry.id)) errors.push(`entries[${i}]: duplicate id "${entry.id}"`);
      ids.add(entry.id);
    }
    if (entry && Array.isArray(entry.tests)) {
      for (const item of entry.tests) {
        const key = `${item?.file} :: ${item?.name}`;
        if (allTests.has(key)) errors.push(`entries[${i}]: duplicate test across index "${key}"`);
        allTests.add(key);
      }
    }
    if (entry && typeof entry === 'object') {
      stats.tests += Array.isArray(entry.tests) ? entry.tests.length : 0;
      stats.commits += Array.isArray(entry.commits) ? entry.commits.length : 0;
      stats.evidence += Array.isArray(entry.evidence) ? entry.evidence.length : 0;
    }
  }
  stats.entries = index.entries.length;
  return { ok: errors.length === 0, errors, stats };
}

function parseArgs(argv) {
  const options = { verify: false, root: process.cwd(), index: DEFAULT_INDEX };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--verify') options.verify = true;
    else if (arg === '--root') options.root = argv[++i];
    else if (arg === '--index') options.index = argv[++i];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!options.root || !options.index) throw new Error('--root and --index require a value');
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('knowledge-index: ' + error.message);
    process.exit(2);
  }
  if (options.help) {
    console.log('Usage: node scripts/knowledge-index.mjs --verify [--root DIR] [--index PATH]');
    process.exit(0);
  }
  if (!options.verify) {
    console.error('knowledge-index: pass --verify (see docs/knowledge/README.md)');
    process.exit(2);
  }
  const result = verifyKnowledgeIndex(options);
  for (const error of result.errors) console.error('ERROR: ' + error);
  console.log(JSON.stringify({
    ok: result.ok, index: options.index, ...result.stats, errors: result.errors.length,
  }));
  process.exitCode = result.ok ? 0 : 1;
}
