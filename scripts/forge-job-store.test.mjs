import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { VerifyJobStore } from '../lib/agent-loop/durable-job-store.mjs';

const inputSha = 'a'.repeat(64);
const contractSha = 'b'.repeat(64);
const htmlSha = 'c'.repeat(64);
const artifactSha = 'f'.repeat(64);
const reportSha = 'd'.repeat(64);
const projectId = '00000000-0000-4000-8000-000000000001';
const command = (overrides = {}) => ({projectId, commandId:randomUUID(), inputSha, durationMs:120000, ...overrides});
const completion = (lease, overrides = {}) => ({jobId:lease.jobId, owner:lease.owner, epoch:lease.epoch, expectedRevision:lease.revision, inputSha, ...overrides});
function fixture(t, options) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'forge-job-store-'));
  const filename = path.join(root, 'queue.sqlite');
  const store = new VerifyJobStore(filename, options);
  t.after(() => { store.close(); fs.rmSync(root, {recursive:true, force:true}); });
  return {store, filename};
}

test('create is idempotent; different payload and another active run fail closed', t => {
  const {store} = fixture(t);
  const input = command();
  const first = store.createVerify(input);
  assert.deepEqual(store.createVerify(input), first);
  assert.throws(() => store.createVerify({...input, inputSha:'e'.repeat(64)}), /command payload/i);
  assert.throws(() => store.createVerify(command()), /active run/i);
  assert.equal(store.getRun(first.runId).phase, 'planning');
  assert.equal(store.events(first.runId).filter(event => event.kind === 'created').length, 1);
});

test('leases survive connection restart; expired owner cannot complete or heartbeat', async t => {
  const {store, filename} = fixture(t);
  const run = store.createVerify(command());
  const original = store.claim('worker-a', 150);
  const reopened = new VerifyJobStore(filename);
  t.after(() => reopened.close());
  assert.equal(reopened.claim('worker-b', 1000), null);
  while (Date.now() <= original.leaseUntil) await delay(5);
  const takeover = reopened.claim('worker-b', 1000);
  assert.equal(takeover.runId, run.runId);
  assert.equal(takeover.jobId, original.jobId);
  assert.equal(takeover.epoch, original.epoch + 1);
  assert.equal(takeover.deadlineAt, run.deadlineAt);
  assert.throws(() => store.heartbeat(completion(original), 1000), /stale lease/i);
  assert.throws(() => store.complete(completion(original, {contractSha})), /stale lease/i);
  assert.equal(reopened.complete(completion(takeover, {contractSha})).phase, 'building');
  assert.equal(reopened.events(run.runId).filter(event => event.kind === 'step-completed').length, 1);
});

test('verify state machine validates evidence and reaches approval without a model or auto acceptance', t => {
  const {store} = fixture(t);
  const run = store.createVerify(command());
  const planning = store.claim('worker', 10000);
  assert.throws(() => store.complete(completion(planning, {contractSha:'bad'})), /digest/i);
  assert.throws(() => store.complete(completion(planning, {contractSha, inputSha:'e'.repeat(64)})), /input changed/i);
  assert.equal(store.complete(completion(planning, {contractSha})).phase, 'building');
  const building = store.claim('worker', 10000);
  const buildId = randomUUID();
  assert.throws(() => store.complete(completion(building, {buildId})), /digest/i);
  assert.throws(() => store.complete(completion(building, {buildId, htmlSha})), /digest/i);
  assert.equal(store.complete(completion(building, {buildId, htmlSha, artifactSha})).phase, 'testing');
  const testing = store.claim('worker', 10000);
  const reportId = randomUUID();
  assert.equal(store.complete(completion(testing, {reportId, reportSha, reportStatus:'passed'})).phase, 'reviewing');
  const reviewing = store.claim('worker', 10000);
  const final = store.complete(completion(reviewing));
  assert.equal(final.phase, 'awaiting-approval');
  assert.equal(final.buildId, buildId);
  assert.equal(final.reportId, reportId);
  assert.equal(final.modelCalls, 0);
  assert.equal(store.claim('worker', 10000), null);
  assert.throws(() => store.createVerify(command()), /active run/i);
  assert.equal(store.events(run.runId).filter(event => event.kind === 'step-completed').length, 4);
});

test('failed test cannot reach approval and cancel fences late completion', t => {
  const {store} = fixture(t);
  let run = store.createVerify(command());
  const lease = store.claim('worker', 10000);
  const cancel = {projectId, commandId:randomUUID(), runId:run.runId, expectedRevision:lease.revision};
  assert.equal(store.cancel(cancel).phase, 'cancelled');
  assert.deepEqual(store.cancel(cancel), store.getRun(run.runId));
  assert.throws(() => store.complete(completion(lease, {contractSha})), /stale lease/i);
  run = store.createVerify(command());
  store.complete(completion(store.claim('worker', 10000), {contractSha}));
  store.complete(completion(store.claim('worker', 10000), {buildId:randomUUID(), htmlSha, artifactSha}));
  const failed = store.complete(completion(store.claim('worker', 10000), {reportId:randomUUID(), reportSha, reportStatus:'failed'}));
  assert.equal(failed.phase, 'needs-human');
  assert.equal(store.claim('worker', 10000), null);
});

test('global concurrency cap and lease renewal use database state', t => {
  const {store, filename} = fixture(t, {maxConcurrent:1});
  assert.throws(() => new VerifyJobStore(filename, {maxConcurrent:2}), /configuration mismatch/i);
  const other = new VerifyJobStore(filename, {maxConcurrent:1});
  t.after(() => other.close());
  store.createVerify(command());
  store.createVerify(command({projectId:randomUUID()}));
  const lease = store.claim('worker-a', 1000);
  assert.equal(other.claim('worker-b', 1000), null);
  const renewed = store.heartbeat(completion(lease), 2000);
  assert.ok(renewed.leaseUntil >= lease.leaseUntil);
  assert.equal(renewed.epoch, lease.epoch);
  assert.throws(() => store.heartbeat({...completion(lease), owner:'worker-b'}, 2000), /stale lease/i);
});

function worker(filename, owner) {
  const child = fork(new URL('./forge-job-store-worker.mjs', import.meta.url), [filename, owner], {stdio:['ignore','ignore','inherit','ipc'], execArgv:[]});
  let pending;
  child.on('message', message => { if (pending) { const callback = pending; pending = undefined; callback.resolve(message); } });
  child.on('exit', () => { if (pending) { pending.reject(new Error('Claim worker exited')); pending = undefined; } });
  return {claim:(leaseMs=10000) => new Promise((resolve,reject) => { pending={resolve,reject}; child.send({action:'claim',leaseMs}, error => {if(error) reject(error);}); }), close:() => child.kill(), kill:() => new Promise(resolve => {child.once('exit', (code,signal) => resolve({code,signal})); child.kill('SIGKILL');})};
}

test('100 real two-process claims on the same project yield one committed planning step each', async t => {
  const {store, filename} = fixture(t);
  const workers = [worker(filename,'worker-a'), worker(filename,'worker-b')];
  t.after(() => workers.forEach(item => item.close()));
  for (let trial=0; trial<100; trial++) {
    const run = store.createVerify(command());
    const results = await Promise.all(workers.map(item => item.claim()));
    const winners = results.filter(item => item.lease).map(item => item.lease);
    assert.ok(results.every(item => !item.error));
    assert.equal(winners.length, 1);
    const lease = winners[0];
    assert.equal(lease.runId, run.runId);
    const next = store.complete(completion(lease, {contractSha}));
    assert.throws(() => store.complete(completion(lease, {contractSha})), /stale lease/i);
    assert.equal(store.events(run.runId).filter(event => event.kind === 'step-completed').length, 1);
    store.cancel({projectId, commandId:randomUUID(), runId:run.runId, expectedRevision:next.revision});
  }
});


test('a killed claim process is fenced and takeover preserves the original deadline', async t => {
  const {store, filename} = fixture(t);
  const run = store.createVerify(command());
  const original = worker(filename, 'killed-worker');
  const {lease} = await original.claim(250);
  assert.ok(lease);
  assert.deepEqual(await original.kill(), {code:null,signal:'SIGKILL'});
  while (Date.now() <= lease.leaseUntil) await delay(5);
  const takeover = store.claim('replacement', 10000);
  assert.equal(takeover.runId, run.runId);
  assert.equal(takeover.jobId, lease.jobId);
  assert.equal(takeover.deadlineAt, run.deadlineAt);
  assert.equal(takeover.epoch, lease.epoch+1);
  assert.throws(() => store.complete(completion(lease, {contractSha})), /stale lease/i);
  assert.equal(store.complete(completion(takeover, {contractSha})).phase, 'building');
});

test('invalid evidence rolls back atomically; worker failure is bounded and terminal', t => {
  const {store} = fixture(t);
  const run = store.createVerify(command());
  const lease = store.claim('worker', 10000);
  assert.throws(() => store.complete(completion(lease, {contractSha:'bad'})), /digest/i);
  assert.equal(store.getRun(run.runId).revision, 0);
  assert.equal(store.getRun(run.runId).contractSha, null);
  assert.throws(() => store.fail(completion(lease), 'arbitrary exception'), /reason/i);
  assert.equal(store.fail(completion(lease), 'invalid-evidence').phase, 'needs-human');
  assert.throws(() => store.complete(completion(lease, {contractSha})), /stale lease/i);
  assert.equal(store.events(run.runId).filter(event => event.kind === 'step-failed').length, 1);
});


test('human approval binds exact evidence; accepted pointer survives a new candidate', t => {
  const {store}=fixture(t);
  const first=store.createVerify(command({expectedRunId:null,expectedRevision:null}));
  store.complete(completion(store.claim('worker',10000),{contractSha}));
  const buildId=randomUUID(),reportId=randomUUID();
  store.complete(completion(store.claim('worker',10000),{buildId,htmlSha,artifactSha}));
  store.complete(completion(store.claim('worker',10000),{reportId,reportSha,reportStatus:'passed'}));
  const candidate=store.complete(completion(store.claim('worker',10000)));
  const approval={projectId,commandId:randomUUID(),runId:first.runId,expectedRevision:candidate.revision,buildId,reportId,inputSha,htmlSha,artifactSha,reportSha,reviewed:true};
  assert.throws(()=>store.approve({...approval,reviewed:false}),/review required/i);
  assert.throws(()=>store.approve({...approval,buildId:randomUUID()}),/candidate identity/i);
  assert.throws(()=>store.approve({...approval,expectedRevision:0}),/candidate identity/i);
  assert.throws(()=>store.approve({...approval,artifactSha:null}),/candidate identity/i);
  assert.throws(()=>store.approve({...approval,artifactSha:'e'.repeat(64)}),/candidate identity/i);
  const accepted=store.approve(approval);
  assert.equal(accepted.phase,'accepted');
  assert.deepEqual(store.approve(approval),accepted);
  assert.deepEqual(store.acceptedRun(projectId),accepted);
  assert.throws(()=>store.createVerify(command({expectedRunId:null,expectedRevision:null})),/revision changed/i);
  const second=store.createVerify(command({expectedRunId:first.runId,expectedRevision:accepted.revision}));
  assert.notEqual(second.runId,first.runId);
  assert.deepEqual(store.acceptedRun(projectId),accepted);
  assert.deepEqual(store.approve(approval),accepted);
  assert.throws(()=>store.approve({...approval,commandId:randomUUID()}),/candidate identity/i);
  assert.equal(store.latestRun(projectId).runId,second.runId);
});

// Simulate a real v2 database layout without granting trust to its existing bytes.
test('v2 migration preserves accepted history but never backfills artifact trust', t => {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'forge-schema-migration-'));
  const filename=path.join(root,'queue.sqlite');
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite');
  let store=new VerifyJobStore(filename);
  t.after(()=>{store?.close();fs.rmSync(root,{recursive:true,force:true});});
  function candidate(overrides={}) {
    const run=store.createVerify(command(overrides));
    store.complete(completion(store.claim('worker',10000),{contractSha}));
    const buildId=randomUUID(),reportId=randomUUID();
    store.complete(completion(store.claim('worker',10000),{buildId,htmlSha,artifactSha}));
    store.complete(completion(store.claim('worker',10000),{reportId,reportSha,reportStatus:'passed'}));
    const final=store.complete(completion(store.claim('worker',10000)));
    return {projectId,commandId:randomUUID(),runId:run.runId,expectedRevision:final.revision,buildId,reportId,inputSha,htmlSha,artifactSha,reportSha,reviewed:true};
  }
  const first=candidate();const accepted=store.approve(first);
  const pending=candidate({expectedRunId:first.runId,expectedRevision:accepted.revision});
  store.close();store=null;
  const db=new DatabaseSync(filename);
  try{db.exec('ALTER TABLE runs DROP COLUMN artifact_sha; ALTER TABLE queue_settings DROP COLUMN paused; ALTER TABLE queue_settings DROP COLUMN max_pending; PRAGMA user_version=2;');}finally{db.close();}
  store=new VerifyJobStore(filename);
  assert.equal(store.acceptedRun(projectId).runId,first.runId);
  assert.equal(store.acceptedRun(projectId).htmlSha,htmlSha);
  assert.equal(store.acceptedRun(projectId).artifactSha,null);
  assert.equal(store.getRun(pending.runId).artifactSha,null);
  assert.throws(()=>store.approve(pending),/candidate identity/i);
  assert.throws(()=>store.approve({...pending,artifactSha:null}),/candidate identity/i);
  assert.equal(store.getRun(pending.runId).phase,'awaiting-approval');
  assert.equal(store.acceptedRun(projectId).runId,first.runId);
});

test('pending Verify admission is shared, bounded, replay-safe and released on cancellation', t => {
  const options = {maxConcurrent:1, maxPending:2};
  const {store, filename} = fixture(t, options);
  const peer = new VerifyJobStore(filename, options);
  t.after(() => peer.close());
  const first = command();
  const original = store.createVerify(first);
  const second = command({projectId:randomUUID()});
  const other = peer.createVerify(second);
  const third = command({projectId:randomUUID()});
  assert.throws(() => store.createVerify(third), /queue capacity/i);
  assert.equal(peer.latestRun(third.projectId), null);
  assert.deepEqual(peer.createVerify(first), original);
  assert.throws(() => new VerifyJobStore(filename,{...options,maxPending:3}), /configuration mismatch/i);
  store.cancel({projectId:second.projectId,commandId:randomUUID(),runId:other.runId,expectedRevision:0});
  assert.ok(peer.createVerify(third).runId);
  assert.equal(store.getRun(original.runId).deadlineAt, original.deadlineAt);
});

test('awaiting approval does not consume an execution admission slot or permit another run for the same project', t => {
  const {store} = fixture(t,{maxConcurrent:1,maxPending:1});
  const first=store.createVerify(command());
  store.complete(completion(store.claim('worker',10000),{contractSha}));
  store.complete(completion(store.claim('worker',10000),{buildId:randomUUID(),htmlSha,artifactSha}));
  store.complete(completion(store.claim('worker',10000),{reportId:randomUUID(),reportSha,reportStatus:'passed'}));
  assert.equal(store.complete(completion(store.claim('worker',10000))).phase,'awaiting-approval');
  assert.throws(()=>store.createVerify(command()),/active run/i);
  assert.ok(store.createVerify(command({projectId:randomUUID()})).runId);
  assert.equal(store.getRun(first.runId).phase,'awaiting-approval');
  assert.throws(()=>store.createVerify(command({projectId:randomUUID()})),/queue capacity/i);
});

test('expired queued runs release capacity without resetting any deadline', async t => {
  const {store}=fixture(t,{maxConcurrent:1,maxPending:1});
  const first=store.createVerify(command({durationMs:1000}));
  const next=command({projectId:randomUUID()});
  assert.throws(()=>store.createVerify(next),/queue capacity/i);
  while(Date.now()<=first.deadlineAt) await delay(10);
  const second=store.createVerify(next);
  assert.notEqual(first.runId,second.runId);
  const expired=store.getRun(first.runId);
  assert.equal(expired.phase,'needs-human');
  assert.equal(expired.deadlineAt,first.deadlineAt);
  assert.equal(store.events(first.runId).filter(event=>event.kind==='deadline-exceeded').length,1);
});

test('two real producer processes cannot oversubscribe the last pending slot', async t => {
  const {store, filename} = fixture(t,{maxConcurrent:1,maxPending:1});
  const children=['producer-a','producer-b'].map(owner=>fork(
    new URL('./forge-job-store-worker.mjs',import.meta.url),[filename,owner,'1','1'],
    {stdio:['ignore','ignore','inherit','ipc'],execArgv:[]}));
  t.after(()=>children.forEach(child=>child.kill()));
  for (let trial=0;trial<10;trial++) {
    const inputs=children.map(()=>command({projectId:randomUUID()}));
    const results=await Promise.all(children.map((child,index)=>new Promise((resolve,reject)=>{
      child.once('message',resolve);
      child.send({action:'create',command:inputs[index]},error=>{if(error)reject(error);});
    })));
    const winners=results.map((result,index)=>({result,index})).filter(({result})=>result.created);
    assert.equal(winners.length,1);
    const {result:{created},index}=winners[0];
    assert.match(results[1-index].error,/queue capacity/i);
    assert.equal(store.latestRun(inputs[1-index].projectId),null);
    assert.deepEqual(store.createVerify(inputs[index]),created);
    store.cancel({projectId:inputs[index].projectId,commandId:randomUUID(),runId:created.runId,expectedRevision:0});
  }
});

test('v3 admission migration preserves an over-capacity backlog without cancelling or resetting deadlines', t => {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'forge-admission-migration-'));
  const filename=path.join(root,'queue.sqlite');
  let store=new VerifyJobStore(filename,{maxConcurrent:1,maxPending:3});
  t.after(()=>{store?.close();fs.rmSync(root,{recursive:true,force:true});});
  const inputs=Array.from({length:3},()=>command({projectId:randomUUID()}));
  const existing=inputs.map(input=>store.createVerify(input));
  store.close();store=null;
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite');
  const db=new DatabaseSync(filename);
  try {db.exec('ALTER TABLE queue_settings DROP COLUMN paused; ALTER TABLE queue_settings DROP COLUMN max_pending; PRAGMA user_version=3;');}
  finally {db.close();}
  store=new VerifyJobStore(filename,{maxConcurrent:1,maxPending:1});
  const next=command({projectId:randomUUID()});
  for (const [index,run] of existing.entries()) {
    assert.equal(store.getRun(run.runId).deadlineAt,run.deadlineAt);
    assert.equal(store.getRun(run.runId).phase,'planning');
    assert.deepEqual(store.createVerify(inputs[index]),run);
    assert.throws(()=>store.createVerify(next),/queue capacity/i);
    store.cancel({projectId:inputs[index].projectId,commandId:randomUUID(),runId:run.runId,expectedRevision:0});
  }
  assert.ok(store.createVerify(next).runId);
});

test('persistent maintenance pause revokes leases and rejects new commands until explicit resume', t => {
  const {store,filename}=fixture(t);
  const first=command(), run=store.createVerify(first);
  const lease=store.claim('before-maintenance',30000);
  const peer=new VerifyJobStore(filename);
  t.after(()=>peer.close());
  assert.equal(peer.setPaused(true).paused,true);
  assert.equal(store.controlStatus().leased,0);
  assert.equal(store.controlStatus().queued,1);
  assert.equal(store.getRun(run.runId).deadlineAt,run.deadlineAt);
  assert.equal(store.claim('another-worker',30000),null);
  assert.throws(()=>store.heartbeat(completion(lease),30000),/stale lease/i);
  assert.throws(()=>store.complete(completion(lease,{contractSha})),/stale lease/i);
  assert.throws(()=>store.createVerify(command({projectId:randomUUID()})),/paused/i);
  assert.throws(()=>store.cancel({projectId,commandId:randomUUID(),runId:run.runId,expectedRevision:0}),/paused/i);
  assert.deepEqual(store.createVerify(first),run,'read-only idempotent replay is safe');
  assert.equal(peer.setPaused(true).paused,true);
  assert.equal(store.events(run.runId).filter(event=>event.kind==='lease-revoked').length,1);
  assert.equal(peer.setPaused(false).paused,false);
  const resumed=store.claim('after-maintenance',30000);
  assert.equal(resumed.runId,run.runId);assert.equal(resumed.jobId,lease.jobId);assert.ok(resumed.epoch>lease.epoch);
  assert.equal(resumed.deadlineAt,run.deadlineAt);
  assert.equal(store.complete(completion(resumed,{contractSha})).phase,'building');
});
