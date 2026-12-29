import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frozenMission } from '../lib/game-environment/mission-001.mjs';
import { inputs, assess } from '../verifier/mission-001.mjs';
import { createScopedBuild } from '../lib/agent-loop/scoped-build.mjs';
import { createHash, randomUUID } from 'node:crypto';

test('frozen reference excludes verifier, mission contract and Charger', () => {
  const { files, goal, writePaths } = frozenMission();
  assert.deepEqual(writePaths, ['browser.mjs', 'core.mjs']);
  assert.ok(goal.length < 2000 && goal.includes('Charger'));
  assert.ok(files.every((file) => !/charger/i.test(file.text)));
  const sha = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  const build = createScopedBuild(
    { files, sha, revision: 0 },
    {
      runId: randomUUID(),
      projectId: randomUUID(),
      releaseSha: 'a'.repeat(40),
      image: 'sha256:' + 'b'.repeat(64),
    },
  );
  assert.deepEqual(
    build.files.map((f) => f.path.split('/').pop()),
    ['browser.mjs', 'core.mjs', 'index.html', 'gep-v1.mjs'],
  );
});

test('private oracle rejects missing, forged and idle traces', () => {
  assert.throws(() => assess([]));
  const idle = inputs().map((p) => Array.from({ length: p.ticks }, () => [p.x, p.y, 0, 100, 0, 0]));
  assert.throws(() => assess(idle));
  idle[0][0] = [80, 60, 1, 100, 0, '0'];
  assert.throws(() => assess(idle));
});

test('portable review binds exact input and keeps candidate modules inside an opaque iframe', async () => {
  const { portablePilot } = await import('../lib/agent-loop/portable-pilot.mjs');
  const { files } = frozenMission();
  const pack = () =>
    createScopedBuild(
      { files, revision: 1, sha: createHash('sha256').update(JSON.stringify(files)).digest('hex') },
      {
        runId: randomUUID(),
        projectId: randomUUID(),
        releaseSha: 'a'.repeat(40),
        image: 'sha256:' + 'b'.repeat(64),
      },
    );
  files[1].text += '\n// </script></iframe><script>hostile()</script>';
  const build = pack(),
    html = portablePilot(build, build.sourceSha);
  assert.match(html, /sandbox="allow-scripts"/);
  assert.ok(!html.includes('hostile()') && !html.includes('allow-same-origin'));
  assert.throws(() => portablePilot(build, 'a'.repeat(64)), /source/);
  files[2].text += '<!-- tamper -->';
  const changed = pack();
  assert.throws(() => portablePilot(changed, changed.sourceSha), /source/);
});

test('bound matrix preserves complete replay failures and rejects tampering even when the two runtimes agree', async (t) => {
  const fs = await import('node:fs'),
    os = await import('node:os'),
    path = await import('node:path');
  const { pilotMatrix, validateMeasurement } = await import('../lib/game-environment/pilot-measurement.mjs');
  const { default: protocol } = await import('../sandbox/scoped-protocol.cjs');
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'measurement-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'measurement-' + randomUUID(),
    dir = path.join(root, id);
  fs.mkdirSync(dir);
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const { files } = frozenMission(),
    snapshot = { revision: 1, files, sha: protocol.hash(files) };
  const identity = {
    runId: randomUUID(),
    projectId: randomUUID(),
    image: 'sha256:' + 'b'.repeat(64),
    releaseSha: 'a'.repeat(40),
  };
  const build = createScopedBuild(snapshot, identity);
  const matrix = pilotMatrix();
  const digests = matrix.map(({ seed, policy, actions }) =>
    actions.map((_, i) => protocol.hash([seed, policy, i])),
  );
  const digest = protocol.hash(digests);
  const frames = Array.from({ length: 7 }, (_, i) => {
    const bytes = Buffer.from('synthetic-' + i);
    fs.writeFileSync(path.join(dir, i + 1 + '.png'), bytes);
    return { tick: i + 1, sha: protocol.bytesHash(bytes) };
  });
  const summary = {
    image: identity.image,
    release: identity.releaseSha,
    sourceSha: snapshot.sha,
    buildSha: build.buildSha,
    matrixSha: protocol.hash(matrix),
    trajectories: 100,
    checkpoints: 2000,
    mismatches: 0,
    status: 'FAIL',
    runs: [
      { mode: 'visual', status: 'PASS', frames },
      { mode: 'headless', status: 'FAIL', digest, replayFailures: 1 },
      { mode: 'chromium', status: 'PASS', digest },
    ],
  };
  const failures = [
    { seed: 17, policy: 'idle', status: 'restore', tick: 428, hp: 0, cause: 0, expired: 1, windupUntil: 427 },
  ];
  write('summary.json', summary);
  write('headless.json', digests);
  write('chromium.json', digests);
  write('differences.json', []);
  write('replay-failures.json', failures);
  const anchor = protocol.hash([summary, failures]);
  const check = () => validateMeasurement(root, id, identity, snapshot, anchor);
  assert.deepEqual(check().failures, failures);
  write('replay-failures.json', []);
  assert.throws(check);
  write('replay-failures.json', failures);
  write('headless.json', digests.slice(1));
  assert.throws(check);
  write('headless.json', digests);
  fs.appendFileSync(path.join(dir, '1.png'), 'tamper');
  assert.throws(check);
  assert.throws(() => validateMeasurement(root, '../' + id, identity, snapshot, anchor));
});
