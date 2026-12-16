// Independent production recovery gate. Run after npm run build with a pinned Docker image.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

assert.equal(process.platform, 'linux', 'Recovery gate requires Linux process groups');
assert.match(process.env.AI_GAME_SANDBOX_IMAGE ?? '', /^(?:sha256:[a-f0-9]{64}|[^\s]+@sha256:[a-f0-9]{64})$/);
assert.ok(fs.existsSync('.next/BUILD_ID'), 'Run npm run build first');
const realDocker = execFileSync('which', ['docker'], { encoding: 'utf8' }).trim();
execFileSync(realDocker, ['image', 'inspect', process.env.AI_GAME_SANDBOX_IMAGE], { stdio: 'ignore' });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-recovery-'));
const marker = path.join(root, 'testing-dispatch.json');
const durable = process.env.AI_GAME_DURABLE_VERIFY === '1';
const privateRoot = durable ? fs.mkdtempSync(path.join(os.tmpdir(), 'forge-recovery-private-')) : null;
const workerEntry = path.resolve('scripts/forge-worker.mjs');
if (durable) assert.match(process.env.AI_GAME_RELEASE_SHA ?? '', /^[a-f0-9]{40}$/);
const shimDir = path.join(root, 'bin');
const secret = randomUUID();
// Use Next's canonical localhost URL so the legacy strict origin guard is exercised.
const host = 'localhost';
let server, worker, browser, origin;
const durableEnv = durable ? { AI_GAME_DURABLE_ROOT: privateRoot } : {};
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// A test-only Docker executable intercepts the first dispatch BEFORE launching a
// container. It emits a durable barrier and stops itself; no production hook,
// fake report, credentials, or application endpoint is introduced.
function installBarrier() {
  fs.mkdirSync(shimDir);
  const script = '#!' + process.execPath + '\n' + `
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] !== 'run') process.exit(90);
const name = args[args.indexOf('--name') + 1];
if (!/^ai-game-[a-f0-9]{32}$/.test(name)) process.exit(91);
const mount = args[args.indexOf('--mount') + 1];
const staging = /^type=bind,source=(.*),target=\\/input,readonly$/.exec(mount)?.[1];
if (!staging || !fs.existsSync(staging + '/job.json')) process.exit(92);
fs.writeFileSync(${JSON.stringify(marker + '.tmp')}, JSON.stringify({ name, staging }), { flag: 'wx', mode: 0o600 });
fs.renameSync(${JSON.stringify(marker + '.tmp')}, ${JSON.stringify(marker)});
process.kill(process.pid, 'SIGSTOP');
process.exit(93);
`;
  fs.writeFileSync(path.join(shimDir, 'docker'), script, { mode: 0o700 });
}

async function until(description, timeoutMs, read) {
  const end = Date.now() + timeoutMs;
  do {
    const value = await read();
    if (value) return value;
    await delay(100);
  } while (Date.now() < end);
  throw new Error('Timed out: ' + description);
}
async function start(port, intercept) {
  server = spawn(process.execPath, [path.resolve('node_modules/next/dist/bin/next'), 'start', '-H', host, '-p', String(port)], {
    cwd: root, detached: true,
    env: { ...process.env, ...durableEnv, NODE_ENV: 'production', AI_GAME_SESSION_SECRET: secret,
      AI_GAME_SANDBOX_MODE: 'required', NEXT_TELEMETRY_DISABLED: '1',
      PATH: intercept ? shimDir + path.delimiter + process.env.PATH : process.env.PATH },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await until('production readiness', 20000, async () => {
    assert.equal(server.exitCode, null, 'Production process exited early');
    try { return (await fetch(origin + '/api/projects', { signal: AbortSignal.timeout(1000) })).ok; }
    catch { return false; }
  });
}
function startWorker(intercept) {
  if (!durable) return;
  worker=spawn(process.execPath,['--experimental-strip-types',workerEntry],{cwd:root,detached:true,
    env:{...process.env,...durableEnv,NODE_ENV:'production',AI_GAME_SANDBOX_MODE:'required',
      PATH:intercept?shimDir+path.delimiter+process.env.PATH:process.env.PATH},stdio:['ignore','inherit','inherit']});
}
async function killProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exit = once(child, 'exit');
  process.kill(-child.pid, 'SIGKILL');
  const [code, signal] = await exit;
  assert.equal(code, null);
  assert.equal(signal, 'SIGKILL');
}
async function request(page, url, method = 'GET', data, expected = 200) {
  const result = await page.evaluate(async ({url, method, data}) => {
    const response = await fetch(url, { method, cache: 'no-store', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data) });
    return { status: response.status, body: await response.json() };
  }, {url, method, data});
  assert.equal(result.status, expected, method + ' ' + url);
  return result.body;
}
const evidence = (event, value) => console.log(JSON.stringify({event, ...value}));
let staging;
try {
  fs.cpSync('.next', path.join(root, '.next'), {recursive:true, filter: file => file !== '.next/cache'});
  for (const entry of ['node_modules', 'workspace', 'vendor', 'package.json']) fs.symlinkSync(path.resolve(entry), path.join(root, entry));
  installBarrier();
  const listener = net.createServer().listen(0, host);
  await once(listener, 'listening');
  const {port} = listener.address();
  origin = 'http://' + host + ':' + port;
  listener.close();
  await once(listener, 'close');
  await start(port, !durable);
  startWorker(true);
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(origin);
  const {sessionId: projectId} = await request(page, '/api/session', 'POST', {title:'Durable Verify Recovery'});
  assert.match(projectId, /^[a-f0-9-]{36}$/);
  const endpoint = '/api/forge/' + projectId;
  await request(page, endpoint, 'POST', {action:'prepare', template:'snake', runId:null});
  const verifyCommand={action:'verify',runId:null,commandId:randomUUID(),expectedDurableRunId:null,expectedRevision:null};
  const {id: runId} = await request(page, endpoint, 'POST', verifyCommand, 202);
  if (durable) assert.equal((await request(page,endpoint,'POST',verifyCommand,202)).id,runId);
  const dispatch = await until('testing dispatch barrier', 20000, () => fs.existsSync(marker) && JSON.parse(fs.readFileSync(marker, 'utf8')));
  staging = dispatch.staging;
  const workspace = path.join(root, 'user_space', projectId);
  const source = path.join(workspace, 'scripts/game.js');
  const checkpoint = durable ? (await request(page,endpoint)).state : JSON.parse(fs.readFileSync(path.join(workspace, 'output/agent-loop/state.json'), 'utf8'));
  if (durable) assert.equal(checkpoint.durable,true);
  assert.equal(checkpoint.id, runId);
  assert.equal(checkpoint.phase, 'testing');
  assert.equal(checkpoint.verifyOnly, true);
  assert.equal(checkpoint.modelCalls, 0);
  assert.ok(checkpoint.buildId);
  const before = {projectId, runId, buildId:checkpoint.buildId, sourceSha:hash(source), deadlineAt:checkpoint.deadlineAt};
  evidence('testing-checkpoint', before);
  await killProcess(worker);
  await killProcess(server);
  evidence('process-interrupted', {projectId, runId, signal:'SIGKILL', boundary:'before-container-launch',independentWorker:durable});
  await start(port, false);
  startWorker(false);
  const reopened = await browser.newPage({storageState:await page.context().storageState()});
  await reopened.goto(origin + '/?session=' + projectId + '&view=forge');
  assert.ok((await request(reopened, '/api/projects')).projects.some(project => project.sessionId === projectId));
  let current = await request(reopened, endpoint);
  evidence('after-restart', {projectId, runId:current.state?.id, phase:current.state?.phase, running:current.running, modelCalls:current.state?.modelCalls});
  const expires = Math.min(Date.parse(before.deadlineAt), Date.now() + 90000);
  while (Date.now() < expires && (current.state?.phase !== 'awaiting-approval' || current.running)) {
    assert.equal(current.state?.id, runId, 'Recovery must not create another run');
    assert.equal(current.state?.modelCalls, 0, 'Verify cannot call a model');
    assert.ok(!['accepted','cancelled','needs-human'].includes(current.state?.phase), 'Unexpected terminal phase: ' + current.state?.phase);
    await delay(500);
    current = await request(reopened, endpoint);
  }
  evidence('recovery-result', {projectId, runId:current.state?.id, phase:current.state?.phase, running:current.running, modelCalls:current.state?.modelCalls});
  assert.equal(current.state?.phase, 'awaiting-approval', 'DURABLE_VERIFY_NOT_RECOVERED');
  assert.equal(current.state.id, runId);
  assert.equal(current.state.deadlineAt, before.deadlineAt);
  assert.equal(current.state.buildId,before.buildId);
  assert.equal(current.state.modelCalls, 0);
  assert.equal(hash(source), before.sourceSha);
  assert.equal(current.report?.status, 'passed');
  assert.equal(current.state.tests?.filter(test => test.status === 'passed').length, 1);
  assert.equal(current.state.tests[0].buildId, current.state.buildId);
  assert.ok(!current.running);
  evidence('recovery-verified', {projectId, runId, buildId:current.state.buildId, reportId:current.state.reportId});
  if (durable) {
    assert.ok(current.state.events.some(event=>event.detail.includes('claimed')&&event.detail.includes('\"epoch\":2')),'Takeover epoch must advance');
    const candidate=current.state;
    const approval={action:'approve',runId,commandId:randomUUID(),expectedRevision:candidate.revision,
      candidateBuildId:candidate.buildId,reportId:candidate.reportId,reviewed:true};
    await request(reopened,endpoint,'POST',{...approval,candidateBuildId:randomUUID()},409);
    const legacy=await request(reopened,'/api/game-loop/'+projectId,'POST',{action:'approve'},409);
    assert.match(legacy.error,/Durable Verify requires the Forge command service/);
    const unauthorized=await browser.newPage();
    await unauthorized.goto(origin);
    await request(unauthorized,'/api/game-loop/'+projectId,'POST',{action:'approve'},403);
    await unauthorized.close();
    const accepted=await request(reopened,endpoint,'POST',approval,200);
    assert.equal(accepted.phase,'accepted');
    assert.deepEqual(await request(reopened,endpoint,'POST',approval,200),accepted);
    const preview=await reopened.evaluate(async url=>{const response=await fetch(url); if(!response.ok)throw new Error('Preview unavailable');return response.text();},'/api/preview/'+projectId);
    assert.equal(createHash('sha256').update(preview).digest('hex'),candidate.htmlSha);
    assert.equal((await request(reopened,endpoint)).state.phase,'accepted');
    // Keep the next candidate queued while checking the accepted pointer.
    await killProcess(worker);
    const nextCommand={action:'verify',runId,expectedDurableRunId:runId,expectedRevision:accepted.revision,commandId:randomUUID()};
    const next=await request(reopened,endpoint,'POST',nextCommand,202);
    assert.notEqual(next.id,runId);
    const stillAccepted=await reopened.evaluate(async url=>{const response=await fetch(url);if(!response.ok)throw new Error('Accepted preview unavailable');return response.text();},'/api/preview/'+projectId);
    assert.equal(createHash('sha256').update(stillAccepted).digest('hex'),candidate.htmlSha);
    await request(reopened,endpoint,'POST',{...approval,commandId:randomUUID()},409);
    const prior=await reopened.evaluate(async url=>{const response=await fetch(url);if(!response.ok)throw new Error('Prior download unavailable');return response.text();},'/api/builds/'+projectId+'/'+candidate.buildId+'/download?format=html');
    assert.equal(createHash('sha256').update(prior).digest('hex'),candidate.htmlSha);
    evidence('durable-approval-verified',{projectId,runId,buildId:candidate.buildId,nextRunId:next.id});
  }
} finally {
  await browser?.close();
  await killProcess(worker);
  await killProcess(server);
  // The intercepted dispatch never starts Docker. Remove only its private staging directory.
  if (staging && path.dirname(staging).startsWith(path.join(os.tmpdir(), 'ai-game-sandbox-')) && path.basename(staging) === 'input') {
    fs.rmSync(path.dirname(staging), {recursive:true, force:true});
  }
  fs.rmSync(root, {recursive:true, force:true});
  if (privateRoot) fs.rmSync(privateRoot,{recursive:true,force:true});
}
