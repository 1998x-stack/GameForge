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
