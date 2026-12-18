// Actual packager and independent worker processes; no Docker report is mocked.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import './forge-worker-loader.mjs';
const {enqueueDurableVerify,openVerifyStore,durableBuildDownload}=await import('../lib/agent-loop/durable-verify.ts');
const repository=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function fixture(t) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'forge-durable-build-'));
  const app=path.join(root,'app'), privateRoot=path.join(root,'private'), projectId=randomUUID();
  const project=path.join(app,'user_space',projectId);
  fs.mkdirSync(path.join(project,'scripts'),{recursive:true});
  fs.mkdirSync(path.join(project,'assets'));
  fs.mkdirSync(path.join(project,'output'));
  fs.writeFileSync(path.join(project,'agent.md'),'Fixture only');
  fs.copyFileSync(path.join(repository,'workspace/lib/utils.js'),path.join(project,'scripts/utils.js'));
  fs.copyFileSync(path.join(repository,'workspace/templates/snake/game.js'),path.join(project,'scripts/game.js'));
  fs.copyFileSync(path.join(repository,'workspace/templates/snake/design.json'),path.join(project,'game.design.json'));
  const previous={AI_GAME_DURABLE_ROOT:process.env.AI_GAME_DURABLE_ROOT,AI_GAME_SANDBOX_IMAGE:process.env.AI_GAME_SANDBOX_IMAGE,AI_GAME_RELEASE_SHA:process.env.AI_GAME_RELEASE_SHA};
  // Synthetic identities only for offline planning/build tests; no test phase is run successfully.
  const env={...process.env,AI_GAME_DURABLE_VERIFY:'1',AI_GAME_DURABLE_ROOT:privateRoot,AI_GAME_SANDBOX_IMAGE:'sha256:'+'a'.repeat(64),AI_GAME_RELEASE_SHA:'0'.repeat(40)};
  Object.assign(process.env,{AI_GAME_DURABLE_ROOT:privateRoot,AI_GAME_SANDBOX_IMAGE:env.AI_GAME_SANDBOX_IMAGE,AI_GAME_RELEASE_SHA:env.AI_GAME_RELEASE_SHA});
  t.after(()=>{for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;} fs.rmSync(root,{recursive:true,force:true});});
  const commandId=randomUUID();
  const run=enqueueDurableVerify(projectId,project,commandId,null,null);
  const store=openVerifyStore(privateRoot);
  t.after(()=>store.close());
  function step(){
    const result=spawnSync(process.execPath,['--experimental-strip-types',path.join(repository,'scripts/forge-worker.mjs'),'--once'],{cwd:app,env,encoding:'utf8',timeout:30000});
    assert.equal(result.status,0,result.stderr);
    return store.getRun(run.runId);
  }
  return {root,app,env,privateRoot,project,projectId,run,store,step,commandId};
}

test('real worker freezes, plans and builds privately; changed live input fails closed before Docker',t=>{
  const f=fixture(t);
  assert.deepEqual(enqueueDurableVerify(f.projectId,f.project,f.commandId,null,null),f.run);
  assert.equal(f.step().phase,'building');
  const built=f.step();
  assert.equal(built.phase,'testing');
  assert.ok(built.buildId && built.htmlSha);
  const artifact=path.join(f.privateRoot,'builds',f.projectId,f.run.runId,built.buildId,'output/builds',built.buildId,'index.html');
  assert.ok(fs.readFileSync(artifact,'utf8').includes('gameCanvas'));
  assert.deepEqual(fs.readdirSync(path.join(f.project,'output')),[]);
  fs.appendFileSync(path.join(f.project,'scripts/game.js'),'\n// user edit\n');
  const failed=f.step();
  assert.equal(failed.phase,'needs-human');
  assert.equal(failed.reportId,null);
  assert.equal(failed.modelCalls,0);
  assert.ok(fs.readFileSync(path.join(f.project,'scripts/game.js'),'utf8').endsWith('// user edit\n'));
  assert.deepEqual(fs.readdirSync(path.join(f.project,'output')),[]);
});

test('tampered frozen input is rejected before planning and produces no candidate',t=>{
  const f=fixture(t);
  const state=f.store.getRun(f.run.runId);
  fs.appendFileSync(path.join(f.privateRoot,'inputs',f.projectId,state.inputSha,'scripts/game.js'),'\n// tamper');
  const failed=f.step();
  assert.equal(failed.phase,'needs-human');
  assert.equal(failed.buildId,null);
  assert.equal(failed.modelCalls,0);
  assert.deepEqual(fs.readdirSync(path.join(f.project,'output')),[]);
});


test('private ZIP and colocated checksum tampering cannot pass trusted download integrity',t=>{
  const f=fixture(t);assert.equal(f.step().phase,'building');const built=f.step();
  const directory=path.join(f.privateRoot,'builds',f.projectId,f.run.runId,built.buildId,'output/builds',built.buildId);
  const zip=path.join(directory,'game.zip'),checksum=path.join(directory,'game.zip.sha256');
  const original=fs.readFileSync(zip),originalChecksum=fs.readFileSync(checksum);
  assert.ok(durableBuildDownload(f.projectId,built.buildId,'zip').content.equals(original));
  const changed=Buffer.concat([original,Buffer.from('tamper')]);
  fs.writeFileSync(zip,changed);fs.writeFileSync(checksum,createHash('sha256').update(changed).digest('hex')+'\n');
  assert.throws(()=>durableBuildDownload(f.projectId,built.buildId,'zip'),/artifact digest mismatch/i);
  assert.throws(()=>durableBuildDownload(f.projectId,built.buildId,'html'),/artifact digest mismatch/i);
  fs.writeFileSync(zip,original);fs.writeFileSync(checksum,originalChecksum);
  const manifest=path.join(directory,'manifest.json');fs.appendFileSync(manifest,'\n');
  assert.throws(()=>durableBuildDownload(f.projectId,built.buildId,'html'),/artifact digest mismatch/i);
});

test('maintenance CLI persists pause across independent worker startup and prevents disabled workers from claiming',t=>{
  const f=fixture(t);
  const invoke=(script,args=[],env=f.env)=>spawnSync(process.execPath,['--experimental-strip-types',path.join(repository,'scripts',script),...args],{cwd:f.app,env,encoding:'utf8',timeout:30000});
  const paused=invoke('forge-maintenance.mjs',['pause']);assert.equal(paused.status,0,paused.stderr);assert.equal(JSON.parse(paused.stdout).paused,true);
  const worker=invoke('forge-worker.mjs',['--once']);assert.equal(worker.status,0,worker.stderr);
  assert.equal(f.store.getRun(f.run.runId).revision,0);assert.equal(f.store.controlStatus().queued,1);
  const disabled=invoke('forge-worker.mjs',['--once'],{...f.env,AI_GAME_DURABLE_VERIFY:'0'});
  assert.notEqual(disabled.status,0);assert.match(disabled.stderr,/requires explicit opt-in/);
  assert.equal(f.store.getRun(f.run.runId).revision,0);
  const resume=invoke('forge-maintenance.mjs',['resume']);assert.equal(resume.status,0,resume.stderr);assert.equal(JSON.parse(resume.stdout).paused,false);
  const resumed=f.step();assert.equal(resumed.phase,'building');assert.equal(resumed.runId,f.run.runId);assert.equal(resumed.deadlineAt,f.run.deadlineAt);
});
