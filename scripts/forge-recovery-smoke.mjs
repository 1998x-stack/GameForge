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
const boundary = process.env.FORGE_RECOVERY_BOUNDARY ?? 'before-container-launch';
const integrity = process.env.FORGE_RECOVERY_INTEGRITY === '1';
assert.ok(!integrity || durable, 'Integrity gate requires durable worker');
assert.ok(['before-container-launch', 'running-container'].includes(boundary), 'Unknown fault boundary');
assert.ok(durable || boundary === 'before-container-launch', 'Running-container gate requires durable worker');
const privateRoot = durable ? fs.mkdtempSync(path.join(os.tmpdir(), 'forge-recovery-private-')) : null;
const workerEntry = path.resolve('scripts/forge-worker.mjs');
const maintenanceEntry = path.resolve('scripts/forge-maintenance.mjs');
if (durable) assert.match(process.env.AI_GAME_RELEASE_SHA ?? '', /^[a-f0-9]{40}$/);
const shimDir = path.join(root, 'bin');
const secret = randomUUID();
// Use Next's canonical localhost URL so the legacy strict origin guard is exercised.
const host = 'localhost';
let server, worker, browser, origin;
const durableEnv = durable ? { AI_GAME_DURABLE_ROOT: privateRoot } : {};
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Test-only executable: stop at dispatch or pause a genuinely running container.
// No production fault hook, simulated report, or HTTP fault endpoint.
function installBarrier() {
  fs.mkdirSync(shimDir);
  const script = '#!' + process.execPath + '\n' + `
const fs = require('node:fs');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const docker = ${JSON.stringify(realDocker)};
const args = process.argv.slice(2);
const boundary = ${JSON.stringify(boundary)};
if (args[0] !== 'run') {
  const child = spawn(docker, args, {stdio:'inherit'});
  child.on('exit', code => process.exit(code ?? 90));
  child.on('error', () => process.exit(90));
  return;
}
const name = args[args.indexOf('--name') + 1];
if (!/^ai-game-[a-f0-9]{32}$/.test(name)) process.exit(91);
const mount = args[args.indexOf('--mount') + 1];
const staging = /^type=bind,source=(.*),target=\\/input,readonly$/.exec(mount)?.[1];
if (!staging || !fs.existsSync(staging + '/job.json')) process.exit(92);
async function barrier() {
  let started = false;
  if (boundary === 'running-container') {
    const child = spawn(docker, args, {stdio:'inherit'});
    let exited = false;
    child.on('exit', () => { exited = true; });
    child.on('error', () => { exited = true; });
    const deadline = Date.now() + 10000;
    while (!exited && Date.now() < deadline) {
      try {
        if (execFileSync(docker, ['inspect','--format','{{.State.Running}}',name], {encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:2000}).trim() === 'true') {
          execFileSync(docker, ['pause', name], {stdio:'ignore',timeout:2000});
          started = execFileSync(docker, ['inspect','--format','{{.State.Paused}}',name], {encoding:'utf8',timeout:2000}).trim() === 'true';
          if (started) break;
        }
      } catch { /* container has not started yet */ }
      await delay(20);
    }
    if (!started) process.exit(94);
  }
  fs.writeFileSync(${JSON.stringify(marker + '.tmp')}, JSON.stringify({ name, staging, started }), { flag: 'wx', mode: 0o600 });
  fs.renameSync(${JSON.stringify(marker + '.tmp')}, ${JSON.stringify(marker)});
  process.kill(process.pid, 'SIGSTOP');
  process.exit(93);
}
barrier().catch(() => process.exit(95));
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
function maintenance(command) {
  return JSON.parse(execFileSync(process.execPath,['--experimental-strip-types',maintenanceEntry,command],{
    cwd:root,env:{...process.env,...durableEnv},encoding:'utf8',timeout:15000,
  }));
}
let staging, interruptedContainer, backupRoot;
function containerExists(name) {
  assert.match(name, /^ai-game-[a-f0-9]{32}$/);
  return Boolean(execFileSync(realDocker, ['ps','-aq','--filter','name=^/'+name+'$'], {encoding:'utf8',timeout:5000}).trim());
}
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
  const workspace = path.join(root, 'user_space', projectId);
  if (integrity) fs.writeFileSync(path.join(workspace,'assets','integrity.txt'),'synthetic fixture asset',{flag:'wx'});
  const verifyCommand={action:'verify',runId:null,commandId:randomUUID(),expectedDurableRunId:null,expectedRevision:null};
  const {id: runId} = await request(page, endpoint, 'POST', verifyCommand, 202);
  if (durable) assert.equal((await request(page,endpoint,'POST',verifyCommand,202)).id,runId);
  const dispatch = await until('testing dispatch barrier', 20000, () => fs.existsSync(marker) && JSON.parse(fs.readFileSync(marker, 'utf8')));
  staging = dispatch.staging;
  interruptedContainer = dispatch.name;
  assert.equal(dispatch.started, boundary === 'running-container');
  assert.equal(containerExists(interruptedContainer), dispatch.started);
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
  const interruptedAt = Date.now();
  await killProcess(worker);
  await killProcess(server);
  evidence('process-interrupted', {projectId, runId, signal:'SIGKILL', boundary,independentWorker:durable, interruptedAt});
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
  const orphanPresent=containerExists(interruptedContainer);
  evidence('container-reconciliation', {projectId,runId,boundary,orphanPresent});
  assert.equal(orphanPresent,false,'INTERRUPTED_CONTAINER_NOT_RECONCILED');
  if (durable) {
    const takeover=current.state.events.find(event=>event.detail.startsWith('claimed ')&&event.detail.includes('"step":"testing"')&&event.detail.includes('"epoch":2'));
    assert.ok(takeover,'Takeover epoch must advance');
    const takeoverMs=Date.parse(takeover.at)-interruptedAt;
    assert.ok(Number.isFinite(takeoverMs)&&takeoverMs>=0,'Invalid takeover time');
    evidence('recovery-timing',{boundary,runId,takeoverMs,recoveryMs:Date.now()-interruptedAt,modelCalls:current.state.modelCalls});
    const candidate=current.state;
    const approval={action:'approve',runId,commandId:randomUUID(),expectedRevision:candidate.revision,
      candidateBuildId:candidate.buildId,reportId:candidate.reportId,reviewed:true};
    await request(reopened,endpoint,'POST',{...approval,candidateBuildId:randomUUID()},409);
    if (integrity) {
      const input=path.join(privateRoot,'inputs',projectId,candidate.inputsSha);
      const artifact=path.join(privateRoot,'builds',projectId,runId,candidate.buildId,'output','builds',candidate.buildId);
      const reportFile=path.join(privateRoot,'reports',projectId,runId,candidate.reportId+'.json');
      async function rejectTamper(kind,files,mutate) {
        const originals=files.map(file=>fs.readFileSync(file));
        try {
          mutate(files,originals);
          await request(reopened,endpoint,'POST',{...approval,commandId:randomUUID()},409);
          evidence('integrity-rejected',{projectId,runId,kind});
        } finally {files.forEach((file,index)=>fs.writeFileSync(file,originals[index]));}
      }
      const append=([file],[original])=>fs.writeFileSync(file,Buffer.concat([original,Buffer.from('\n')]));
      for (const [kind,file] of [
        ['live-source',source],['live-asset',path.join(workspace,'assets','integrity.txt')],
        ['live-design',path.join(workspace,'game.design.json')],['snapshot-source',path.join(input,'scripts','game.js')],
        ['snapshot-manifest',path.join(input,'manifest.json')],['private-report',reportFile],
        ['candidate-preview-html',path.join(artifact,'index.html')],
      ]) await rejectTamper(kind,[file],append);
      // A self-reported checksum is not an independent anchor. Tamper with both.
      await rejectTamper('candidate-zip-and-checksum',[path.join(artifact,'game.zip'),path.join(artifact,'game.zip.sha256')],([zip,checksum],[original])=>{
        const changed=Buffer.concat([original,Buffer.from('tamper')]);
        fs.writeFileSync(zip,changed);fs.writeFileSync(checksum,createHash('sha256').update(changed).digest('hex')+'\n');
      });
      // The old HTML digest alone does not bind all manifest fields.
      await rejectTamper('candidate-manifest',[path.join(artifact,'manifest.json')],append);
    }
    const legacy=await request(reopened,'/api/game-loop/'+projectId,'POST',{action:'approve'},409);
    assert.match(legacy.error,/Durable Verify requires the Forge command service/);
    const unauthorized=await browser.newPage();
    await unauthorized.goto(origin);
    await request(unauthorized,'/api/game-loop/'+projectId,'POST',{action:'approve'},403);
    if (integrity) await request(unauthorized,endpoint,'POST',{...approval,commandId:randomUUID()},403);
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
    if (integrity) {
      const queued=(await request(reopened,endpoint)).state;
      assert.equal(queued.id,next.id);assert.equal(queued.phase,'planning');assert.equal(queued.modelCalls,0);
      // Safe pause / offline backup / restore rehearsal on synthetic data only.
      // Keep the original volume untouched; never start old and new writers together.
      const pause=maintenance('pause');
      assert.equal(pause.paused,true);assert.equal(pause.leased,0);assert.equal(pause.queued,1);
      await request(reopened,endpoint,'POST',{action:'cancel',runId:queued.id,expectedRevision:queued.revision,commandId:randomUUID()},503);
      execFileSync(process.execPath,['--experimental-strip-types',workerEntry,'--once'],{cwd:root,env:{...process.env,...durableEnv},timeout:15000,stdio:'ignore'});
      assert.equal((await request(reopened,endpoint)).state.revision,queued.revision);
      evidence('persistent-pause-verified',{projectId,runId:queued.id,queued:pause.queued,leased:pause.leased});
      await killProcess(server);
      backupRoot=fs.mkdtempSync(path.join(os.tmpdir(),'forge-recovery-backup-'));
      fs.cpSync(privateRoot,backupRoot,{recursive:true});
      const {DatabaseSync}=process.getBuiltinModule('node:sqlite');
      const backupDb=new DatabaseSync(path.join(backupRoot,'queue.sqlite'),{readOnly:true});
      try {assert.equal(backupDb.prepare('PRAGMA integrity_check').get().integrity_check,'ok');}
      finally {backupDb.close();}
      durableEnv.AI_GAME_DURABLE_ROOT=backupRoot;
      durableEnv.AI_GAME_DURABLE_VERIFY='0';
      assert.equal(maintenance('status').paused,true);
      await start(port,false);await reopened.reload();
      const paused=(await request(reopened,endpoint)).state;
      assert.equal(paused.id,queued.id);assert.equal(paused.revision,queued.revision);assert.equal(paused.deadlineAt,queued.deadlineAt);
      await request(reopened,endpoint,'POST',{...nextCommand,commandId:randomUUID()},503);
      await request(reopened,endpoint,'POST',{...approval,commandId:randomUUID()},503);
      await request(reopened,endpoint,'POST',{action:'cancel',runId:queued.id,expectedRevision:queued.revision,commandId:randomUUID()},503);
      const old=await request(reopened,'/api/game-loop/'+projectId,'POST',{action:'approve'},409);
      assert.match(old.error,/Durable Verify requires the Forge command service/);
      assert.ok((await request(reopened,'/api/projects')).projects.some(project=>project.sessionId===projectId));
      const pausedPreview=await reopened.evaluate(async url=>{const response=await fetch(url);if(!response.ok)throw new Error('Paused preview unavailable');return response.text();},'/api/preview/'+projectId);
      assert.equal(createHash('sha256').update(pausedPreview).digest('hex'),candidate.htmlSha);
      evidence('paused-backup-verified',{projectId,runId:queued.id,acceptedBuildId:candidate.buildId});
      await killProcess(server);durableEnv.AI_GAME_DURABLE_VERIFY='1';
      assert.equal(maintenance('resume').paused,false);
      await start(port,false);startWorker(false);await reopened.reload();
      const restored=await until('restored queued verify',90000,async()=>{
        const value=await request(reopened,endpoint);assert.equal(value.state.id,queued.id);assert.equal(value.state.modelCalls,0);
        assert.equal(value.state.deadlineAt,queued.deadlineAt);assert.ok(!['needs-human','cancelled','accepted'].includes(value.state.phase));
        return value.state.phase==='awaiting-approval'&&!value.running?value:null;
      });
      assert.equal(restored.report.status,'passed');
      const restoredPrior=await reopened.evaluate(async url=>{const response=await fetch(url);if(!response.ok)throw new Error('Restored history unavailable');return response.text();},'/api/builds/'+projectId+'/'+candidate.buildId+'/download?format=html');
      assert.equal(createHash('sha256').update(restoredPrior).digest('hex'),candidate.htmlSha);
      evidence('backup-restore-verified',{projectId,runId:queued.id,reportId:restored.state.reportId,priorBuildId:candidate.buildId});
      // Exercise actual production HTTP admission while no worker can drain the queue.
      await killProcess(worker);
      const capacity=maintenance('status').maxPending;
      assert.equal(capacity,14,'Expected configured production pending capacity');
      const admitted=[];
      for(let index=0;index<=capacity;index++){
        const {sessionId}=await request(reopened,'/api/session','POST',{title:'Admission fixture '+index});
        const target='/api/forge/'+sessionId;
        await request(reopened,target,'POST',{action:'prepare',template:'snake',runId:null});
        const command={action:'verify',runId:null,commandId:randomUUID(),expectedDurableRunId:null,expectedRevision:null};
        if(index<capacity){
          const created=await request(reopened,target,'POST',command,202);
          admitted.push({target,command,runId:created.id});
        }else{
          const denied=await request(reopened,target,'POST',command,429);
          assert.match(denied.error,/queue capacity exceeded/i);
          assert.equal((await request(reopened,target)).state,null);
          assert.equal((await request(reopened,admitted[0].target,'POST',admitted[0].command,202)).id,admitted[0].runId);
          await request(reopened,admitted[0].target,'POST',{action:'cancel',runId:admitted[0].runId,expectedRevision:0,commandId:randomUUID()},200);
          assert.ok((await request(reopened,target,'POST',command,202)).id);
        }
      }
      const full=maintenance('status');assert.equal(full.queued,capacity);assert.equal(full.leased,0);
      evidence('production-admission-verified',{capacity,accepted:capacity,rejected:1,replayPreserved:true,cancellationReleased:true,queued:full.queued});
    }
  }
} finally {
  await browser?.close();
  await killProcess(worker);
  await killProcess(server);
  // Cleanup is deliberately AFTER the orphan assertion. It cannot make the gate pass.
  if (interruptedContainer && containerExists(interruptedContainer)) {
    try {execFileSync(realDocker,['unpause',interruptedContainer],{stdio:'ignore',timeout:5000});} catch {}
    execFileSync(realDocker,['rm','-f',interruptedContainer],{stdio:'ignore',timeout:10000});
  }
  // Remove only the intercepted job's private staging directory.
  if (staging && path.dirname(staging).startsWith(path.join(os.tmpdir(), 'ai-game-sandbox-')) && path.basename(staging) === 'input') {
    fs.rmSync(path.dirname(staging), {recursive:true, force:true});
  }
  fs.rmSync(root, {recursive:true, force:true});
  if (privateRoot) fs.rmSync(privateRoot,{recursive:true,force:true});
  if (backupRoot) fs.rmSync(backupRoot,{recursive:true,force:true});
}
