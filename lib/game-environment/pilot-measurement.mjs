import fs from 'node:fs';
import path from 'node:path';
import { createScopedBuild } from '../agent-loop/scoped-build.mjs';
import { SEEDS, POLICIES, actionsFor } from '../../scripts/roguelite-fixtures.mjs';
import protocol from '../../sandbox/scoped-protocol.cjs';

export function pilotMatrix() {
  return SEEDS.flatMap((seed) =>
    POLICIES.map((policy) => ({ seed, policy, actions: actionsFor(seed, policy) })),
  );
}

export function validateMeasurement(root, id, identity, snapshot, expectedSha) {
  const reject = () => {
    throw Error('Invalid pilot measurement');
  };
  if (!/^measurement-[a-f0-9-]{36}$/.test(id) || !path.isAbsolute(root)) reject();
  const read = (name) => {
    const file = path.join(root, id, name),
      stat = fs.lstatSync(file);
    if (fs.realpathSync(file) !== file || !stat.isFile() || stat.nlink !== 1 || stat.size > 500000) reject();
    return fs.readFileSync(file);
  };
  const json = (name) => JSON.parse(read(name));
  const summary = json('summary.json'),
    failures = json('replay-failures.json');
  const matrix = pilotMatrix(),
    sha = protocol.hash([summary, failures]);
  if (
    sha !== expectedSha ||
    summary.sourceSha !== snapshot.sha ||
    summary.matrixSha !== protocol.hash(matrix)
  )
    reject();
  const build = createScopedBuild(snapshot, {
    ...identity,
    image: summary.image,
    releaseSha: summary.release,
  });
  if (
    build.buildSha !== summary.buildSha ||
    summary.runs.length !== 3 ||
    summary.trajectories !== 100 ||
    summary.checkpoints !== 2000
  )
    reject();
  const [visual, node, browser] = summary.runs;
  if (
    visual.mode !== 'visual' ||
    visual.status !== 'PASS' ||
    node.mode !== 'headless' ||
    browser.mode !== 'chromium' ||
    browser.status !== 'PASS'
  )
    reject();
  if (visual.frames.length !== 7) reject();
  let prior = 0;
  for (const { tick, sha } of visual.frames) {
    if (!Number.isSafeInteger(tick) || tick <= prior || protocol.bytesHash(read(tick + '.png')) !== sha)
      reject();
    prior = tick;
  }
  for (const run of [node, browser]) {
    const digests = json(run.mode + '.json');
    if (
      protocol.hash(digests) !== run.digest ||
      digests.length !== 100 ||
      digests.some(
        (row) =>
          row.length !== 20 ||
          row.some((value) => typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)),
      )
    )
      reject();
  }
  if (node.digest !== browser.digest || summary.mismatches !== 0 || json('differences.json').length !== 0)
    reject();
  if (!Array.isArray(failures) || failures.length !== node.replayFailures) reject();
  for (const f of failures) {
    if (!matrix.some((m) => m.seed === f.seed && m.policy === f.policy)) reject();
    if (
      f.status === 'restore' &&
      ![f.tick, f.hp, f.cause, f.expired, f.windupUntil].every(Number.isSafeInteger)
    )
      reject();
  }
  const status = failures.length ? 'FAIL' : 'PASS';
  if (summary.status !== status || node.status !== status) reject();
  return { sha, summary, failures };
}
