/** Operator-only supplemental measurements. Never imports candidate modules on the host. */
import './forge-worker-loader.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createScopedBuild } from '../lib/agent-loop/scoped-build.mjs';
import protocol from '../sandbox/scoped-protocol.cjs';
import { portablePilot } from '../lib/agent-loop/portable-pilot.mjs';
import {frozenMission} from '../lib/game-environment/mission-001.mjs';
import { pilotMatrix } from '../lib/game-environment/pilot-measurement.mjs';

async function measure() {
  const { defaultSandboxAdapter, sandboxDockerArgs } = await import('../lib/sandbox/runner.ts');
  const [dir, sha, option] = process.argv.slice(2);
  assert.ok(
    process.env.AI_GAME_DURABLE_ROOT &&
      path.isAbsolute(dir) &&
      fs.realpathSync(dir) === dir &&
      (fs.statSync(dir).mode & 63) === 0,
  );
  function read(name) {
    const file = path.join(dir, name);
    const st = fs.lstatSync(file);
    assert.ok(st.isFile() && st.nlink === 1 && st.size < 1500000);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  assert.ok(!option||option==='--portable');
  let runId, projectId, snapshot;
  const reference=sha==='--reference';
  if(reference){
    const {files}=frozenMission();
    runId=randomUUID();projectId=randomUUID();
    snapshot={files,sha:protocol.hash(files),revision:0};
  }else{
    const outcome=read('outcome.json');
    ({runId,projectId}=outcome);
    snapshot=read('candidate.json');
    assert.ok(outcome.result.state==='applied'&&outcome.result.receipt.sha===sha&&snapshot.sha===sha);
  }
  const build = createScopedBuild(snapshot, {
    runId,
    projectId,
    image: process.env.AI_GAME_SANDBOX_IMAGE,
    releaseSha: process.env.AI_GAME_RELEASE_SHA,
  });
  const target = path.join(dir, (option === '--portable' ? 'portable-' : 'measurement-') + randomUUID());
  fs.mkdirSync(target, { mode: 0o700 });
  const matrix = pilotMatrix();
  assert.equal(matrix.length, 100);
  const summary = {
    startedAt: Date.now(),
    sourceSha: snapshot.sha,
    runId,projectId,reference,
    buildSha: build.buildSha,
    image: build.image,
    release: build.releaseSha,
    matrixSha: protocol.hash(matrix),
    runs: [],
  };
  const write = (name, data) => fs.writeFileSync(path.join(target, name), data, { flag: 'wx', mode: 0o600 });
  async function run(mode) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-measure-'));
    const record = { mode, startedAt: Date.now(), status: 'FAIL' };
    summary.runs.push(record);
    try {
      const stage = root + '/input';
      fs.mkdirSync(stage, { mode: 0o755 });
      fs.chmodSync(stage, 0o755);
      const html = mode === 'portable' ? portablePilot(build, snapshot.sha) : null;
      if (html) fs.writeFileSync(stage + '/arena.html', html, { mode: 0o644, flag: 'wx' });
      const payload = JSON.stringify({ mode, matrix, build });
      assert.ok(Buffer.byteLength(payload) <= 2200000);
      fs.writeFileSync(stage + '/job.json', payload, { mode: 0o644, flag: 'wx' });
      const name = 'ai-game-' + randomUUID().replaceAll('-', '');
      const data = JSON.parse(
        await defaultSandboxAdapter.run(sandboxDockerArgs(build.image, name, stage), name),
      );
      assert.equal(data.sha, build.buildSha);
      if (mode === 'portable') {
        const png = Buffer.from(data.png, 'base64');
        assert.ok(png.length <= 120000 && png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a');
        assert.equal(protocol.bytesHash(html), data.fileSha);
        assert.equal(protocol.bytesHash(png), data.pngSha);
        record.fileSha = data.fileSha;
        record.pngSha = data.pngSha;
        write('Charger.html', html);
        write('Charger.png', png);
      } else if (mode === 'visual') {
        assert.equal(data.frames.length, 7);
        assert.equal(data.errors, 0);
        const frames = [];
        for (const f of data.frames) {
          const bytes = Buffer.from(f.png, 'base64');
          assert.equal(protocol.bytesHash(bytes), f.sha);
          assert.ok(bytes.length <= 48000 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a');
          assert.ok(Number.isSafeInteger(f.tick) && f.tick > (frames.at(-1)?.tick ?? 0));
          write(f.tick + '.png', bytes);
          frames.push({ tick: f.tick, sha: f.sha });
        }
        record.frames = frames;
      } else {
        assert.ok(Array.isArray(data.digests) && data.digests.length === matrix.length);
        for (const row of data.digests)
          assert.ok(
            Array.isArray(row) &&
              row.length === 20 &&
              row.every((d) => typeof d === 'string' && /^[a-f0-9]{64}$/.test(d)),
          );
        write(mode + '.json', JSON.stringify(data.digests));
        record.digest = protocol.hash(data.digests);
        if (mode === 'headless') {
          assert.ok(Array.isArray(data.replay) && data.replay.length === matrix.length);
          const failures = [];
          data.replay.forEach((status, i) => {
            const { seed, policy } = matrix[i];
            if (Array.isArray(status)) {
              assert.ok(status.length === 5 && status.every(Number.isSafeInteger));
              const [tick, hp, cause, expired, windupUntil] = status;
              failures.push({ seed, policy, status: 'restore', tick, hp, cause, expired, windupUntil });
            } else {
              assert.ok(['ok', 'digest', 'divergence'].includes(status));
              if (status !== 'ok') failures.push({ seed, policy, status });
            }
          });
          record.replayFailures = failures.length;
          write('replay-failures.json', JSON.stringify(failures));
          if (failures.length) return data.digests;
        }
      }
      record.status = 'PASS';
      return data.digests;
    } catch {
      record.failure = 'execution-or-envelope';
      return null;
    } finally {
      record.endedAt = Date.now();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  if (option === '--portable') {
    await run('portable');
    summary.status = summary.runs[0].status;
    summary.endedAt = Date.now();
    write('summary.json', JSON.stringify(summary));
    console.log(JSON.stringify(summary));
    if (summary.status !== 'PASS') process.exitCode = 1;
    return;
  }
  await run('visual');
  const node = await run('headless'),
    browser = await run('chromium');
  if (node && browser) {
    const failures = [];
    matrix.forEach(({ seed, policy }, i) =>
      node[i].forEach((digest, j) => {
        if (browser[i][j] !== digest) failures.push({ seed, policy, checkpoint: j + 1 });
      }),
    );
    summary.trajectories = matrix.length;
    summary.checkpoints = matrix.length * 20;
    summary.mismatches = failures.length;
    write('differences.json', JSON.stringify(failures));
  }
  summary.endedAt = Date.now();
  summary.status =
    summary.mismatches === 0 && summary.runs.every((r) => r.status === 'PASS') ? 'PASS' : 'FAIL';
  write('summary.json', JSON.stringify(summary));
  console.log(JSON.stringify(summary));
  if (summary.status !== 'PASS') process.exitCode = 1;
}
measure().catch(() => {
  console.error('Pilot measurement rejected');
  process.exitCode = 1;
});
