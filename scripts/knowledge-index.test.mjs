import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { verifyKnowledgeIndex } from './knowledge-index.mjs';

const roots = [];

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

/**
 * Build a tiny tracked repository with one real test file, one evidence file
 * and a valid index. Returns paths/handles the tests can mutate.
 */
function fixture({ entries = 1 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-index-'));
  roots.push(root);
  git(root, ['init', '-q']);
  git(root, ['config', 'user.email', 'knowledge@example.test']);
  git(root, ['config', 'user.name', 'Knowledge Test']);
  fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/evidence'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/knowledge'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tests/sample.test.mjs'),
    "import { test } from 'node:test';\n" +
    "test('keeps the sample behavior 1', () => {});\n" +
    "test('keeps the sample behavior 2', () => {});\n");
  fs.writeFileSync(path.join(root, 'docs/evidence/sample.json'), '{}\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'fixture']);
  const commit = git(root, ['rev-parse', 'HEAD']);
  const makeEntry = (n) => ({
    id: 'gf-sample-' + n,
    title: 'Sample lesson ' + n,
    lesson: 'A concrete lesson that is long enough to be meaningful.',
    scope: 'sample/behavior',
    tests: [{ file: 'tests/sample.test.mjs', name: 'keeps the sample behavior ' + n }],
    commits: [commit],
    evidence: ['docs/evidence/sample.json'],
    tags: ['sample', 'gf-sample'],
    addedAt: '2027-01-02',
  });
  const index = {
    schemaVersion: 1,
    updatedAt: '2027-01-02',
    entries: Array.from({ length: entries }, (_, i) => makeEntry(i + 1)),
  };
  writeIndex(root, index);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'index']);
  return { root, commit, indexPath: path.join(root, 'docs/knowledge/index.json'), index };
}

function writeIndex(root, index) {
  fs.writeFileSync(path.join(root, 'docs/knowledge/index.json'), JSON.stringify(index, null, 2) + '\n');
}

function check(root, indexPath) {
  return verifyKnowledgeIndex({ root, indexPath: indexPath ?? path.join(root, 'docs/knowledge/index.json') });
}

test('accepts a tracked index whose tests, commits and evidence exist', () => {
  const { root } = fixture({ entries: 2 });
  const result = check(root);
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.equal(result.stats.entries, 2);
  assert.equal(result.stats.tests, 2);
});

test('rejects missing fields, duplicate ids, tests and commits', () => {
  const { root, index } = fixture();
  const missing = structuredClone(index);
  delete missing.entries[0].lesson;
  writeIndex(root, missing);
  assert.match(check(root).errors.join('\n'), /lesson/);

  const duplicateId = structuredClone(index);
  duplicateId.entries.push(structuredClone(duplicateId.entries[0]));
  writeIndex(root, duplicateId);
  assert.match(check(root).errors.join('\n'), /duplicate id/i);

  const duplicateTest = structuredClone(index);
  duplicateTest.entries[0].tests.push(structuredClone(duplicateTest.entries[0].tests[0]));
  writeIndex(root, duplicateTest);
  assert.match(check(root).errors.join('\n'), /duplicate test/i);

  const duplicateCommit = structuredClone(index);
  duplicateCommit.entries[0].commits.push(duplicateCommit.entries[0].commits[0]);
  writeIndex(root, duplicateCommit);
  assert.match(check(root).errors.join('\n'), /duplicate commit/i);
});

test('rejects tests that do not exist or test names missing from the file', () => {
  const { root, index } = fixture();
  const missingFile = structuredClone(index);
  missingFile.entries[0].tests[0].file = 'tests/absent.test.mjs';
  writeIndex(root, missingFile);
  assert.match(check(root).errors.join('\n'), /does not exist|not tracked/);

  const missingName = structuredClone(index);
  missingName.entries[0].tests[0].name = 'a test name that was never written';
  writeIndex(root, missingName);
  assert.match(check(root).errors.join('\n'), /test name .* not found/i);
});

test('rejects fabricated commit hashes and unreachable objects', () => {
  const { root, index } = fixture();
  const fake = structuredClone(index);
  fake.entries[0].commits = ['f'.repeat(40)];
  writeIndex(root, fake);
  assert.match(check(root).errors.join('\n'), /commit .* does not exist/i);

  const malformed = structuredClone(index);
  malformed.entries[0].commits = ['not-a-sha'];
  writeIndex(root, malformed);
  assert.match(check(root).errors.join('\n'), /40-character/i);
});

test('rejects untracked evidence and untracked index files', () => {
  const { root, index } = fixture();
  fs.writeFileSync(path.join(root, 'docs/evidence/untracked.json'), '{}\n');
  const untracked = structuredClone(index);
  untracked.entries[0].evidence = ['docs/evidence/untracked.json'];
  writeIndex(root, untracked);
  assert.match(check(root).errors.join('\n'), /not tracked/i);

  git(root, ['rm', '-q', '--cached', 'docs/knowledge/index.json']);
  assert.match(check(root).errors.join('\n'), /index .* not tracked/i);
});

test('rejects duplicate tests across the index and invalid dates', () => {
  const { root, index } = fixture({ entries: 2 });
  const duplicate = structuredClone(index);
  duplicate.entries[1].tests = structuredClone(duplicate.entries[0].tests);
  writeIndex(root, duplicate);
  assert.match(check(root).errors.join('\n'), /duplicate test/i);

  const badDate = structuredClone(index);
  badDate.entries[0].addedAt = '02/01/2027';
  writeIndex(root, badDate);
  assert.match(check(root).errors.join('\n'), /addedAt/);
});

test('CLI exits non-zero on an invalid index and zero on the real repository index', () => {
  const { root } = fixture();
  const index = JSON.parse(fs.readFileSync(path.join(root, 'docs/knowledge/index.json'), 'utf8'));
  index.entries[0].commits = ['0'.repeat(40)];
  writeIndex(root, index);
  const bad = spawnSync(process.execPath,
    ['scripts/knowledge-index.mjs', '--verify', '--root', root, '--index', 'docs/knowledge/index.json'],
    { cwd: process.cwd(), encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr + bad.stdout, /does not exist/);

  const good = spawnSync(process.execPath,
    ['scripts/knowledge-index.mjs', '--verify'],
    { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr + good.stdout);
});

test('repository knowledge index verifies with the first R1.4 entries', () => {
  const result = check(process.cwd(), path.join(process.cwd(), 'docs/knowledge/index.json'));
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.ok(result.stats.entries >= 8, 'expected at least 8 verified lessons');
  assert.ok(result.stats.tests >= 8, 'expected linked regression tests');
  assert.ok(result.stats.commits >= 4, 'entries must link to real commits');
});
