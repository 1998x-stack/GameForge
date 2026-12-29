import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const hash = data => crypto.createHash('sha256').update(data).digest('hex');

// The last rename publishes a version. An interrupted draft save has its own
// single commit point. Read through the public APIs before inspecting disk.
export async function checkSceneRecovery({ origin, base, restart, stopped }) {
  let cookie;
  async function send(url, data, method = data ? 'POST' : 'GET') {
    const res = await fetch(origin + url, {
      method, headers: { Origin: origin, Connection: 'close', 'Content-Type': 'application/json',
        ...(cookie && { Cookie: cookie }) },
      body: JSON.stringify(data), signal: AbortSignal.timeout(15000),
    });
    assert.equal(res.status, 200, method + ' ' + url + ' returned ' + res.status);
    cookie ??= res.headers.get('set-cookie')?.split(';')[0];
    return res;
  }
  const json = async (...args) => (await send(...args)).json();
  const { sessionId } = await json('/api/session', { title: 'Stable level', level: 'crystal' });
  const root = fs.realpathSync(path.join(base, sessionId));
  const endpoint = '/api/scene3d/' + sessionId;
  const preview = '/api/preview/' + sessionId;
  const read = name => fs.readFileSync(path.join(root, name));
  const pointer = () => JSON.parse(read('output/latest.json'));
  const stable = await json(endpoint, await json(endpoint));
  for (const target of ['output/build-manifest.json', 'output/index.html', 'scene3d.json', 'output/builds', 'output/latest.json', 'draft']) {
    const draft = target === 'draft';
    const committed = target === 'output/latest.json';
    const previous = await json(endpoint);
    const before = pointer();
    const scene = { ...previous.scene, title: 'Interrupted at ' + target };
    await restart(path.join(root, draft ? 'scene3d.json' : target));
    await Promise.all([
      stopped(),
      assert.rejects(send(endpoint, { ...previous, scene }, draft ? 'PUT' : 'POST'), /fetch failed|socket|reset/i),
    ]);
    await restart();
    const bytes = Buffer.from(await (await send(preview)).arrayBuffer());
    const after = await json(endpoint);
    assert.deepEqual(after.scene, committed || draft ? scene : previous.scene, target);
    const active = pointer();
    assert.equal(active.buildId === before.buildId, !committed, target);
    assert.equal(hash(bytes), active.htmlSha256, target);
    assert.equal(hash(read('output/index.html')), active.htmlSha256, target);
    assert.deepEqual(JSON.parse(read('output/build-manifest.json')), active, target);
    assert.equal(hash(read('scene3d.json')), after.revision, target);
    assert.equal(fs.existsSync(path.join(root, 'scene3d.lock')), false, target);
    assert.equal(fs.existsSync(path.join(root, 'output/.publishing')), false, target);
    const project = (await json('/api/projects')).projects.find(p => p.sessionId === sessionId);
    assert.equal(project.buildFailed, !committed && !draft);
    assert.equal(project.buildId, active.buildId);
    const { versions } = await json(endpoint + '?versions=1');
    assert.equal(versions[0].buildId, active.buildId);
    assert.equal(versions.length, active.buildId === stable.buildId ? 1 : 2);
    const snapshot = (await json(endpoint + '?build=' + active.buildId)).scene;
    assert.deepEqual(snapshot, draft ? previous.scene : after.scene);
    for (const format of ['html', 'zip']) {
      const file = await send('/api/builds/' + sessionId + '/' + active.buildId + '/download?format=' + format);
      const dir = 'output/builds/' + active.buildId;
      const digest = format === 'html' ? active.htmlSha256 : String(read(dir + '/game.zip.sha256')).trim();
      assert.equal(hash(Buffer.from(await file.arrayBuffer())), digest);
    }
    // A dead editor cannot strand the project behind an orphan lock.
    await json(endpoint, after, 'PUT');
    console.log('3D process interruption recovered', target, draft ? 'saved' : committed ? 'published' : 'rolled back');
  }
}
