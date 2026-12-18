import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { ScopedCandidateStore, scopedTools, applyRecordedPatch } from '../lib/agent-loop/scoped-candidate.mjs';
import { ModelOperationStore } from '../lib/agent-loop/model-operation-store.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const core = 'export const hp = 100;\n', browser = 'import {hp} from "./core.mjs";\n';
function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'forge-scoped-'));
  const store = new ScopedCandidateStore(root);
  t.after(() => { store.close(); fs.rmSync(root, {recursive:true, force:true}); });
  const input = {runId:randomUUID(), projectId:randomUUID(), deadlineAt:Date.now()+120000,
    files:[{path:'core.mjs',text:core},{path:'browser.mjs',text:browser}],
    writePaths:['core.mjs','scripts/chaser.js']};
  store.createRun(input);
  const lease = store.claim(input.runId,input.projectId,randomUUID(),30000);
  return {root,store,input,lease,tools:scopedTools(store,lease)};
}
function patch(current, edits=[{path:'core.mjs',beforeSha:sha(core),text:'export const hp = 90;\n'},
  {path:'scripts/chaser.js',beforeSha:null,text:'export const speed = 2;\n'}]) {
  return {baseRevision:current.revision,baseSha:current.sha,edits};
}
test('scoped read/search, multi-file atomic patch, exact replay and private export',t=>{
  const f=fixture(t), first=f.tools('list',{});
  assert.equal(first.revision,0);assert.equal(first.files.length,2);
  assert.equal(f.tools('read',{path:'core.mjs',offset:0,limit:100}).text,core);
  assert.equal(f.tools('search',{query:'hp'}).hits.length,2);
  const id=randomUUID(), proposal=patch(first), receipt=f.tools('apply_patch',proposal,id);
  assert.equal(receipt.revision,1);assert.equal(f.tools('list',{}).files.length,3);
  assert.deepEqual(f.tools('apply_patch',proposal,id),receipt);
  assert.throws(()=>f.tools('apply_patch',{...proposal,edits:[proposal.edits[0]]},id),/identity/i);
  assert.throws(()=>f.tools('apply_patch',proposal,randomUUID()),/stale/i);
  const snapshot=f.store.exportCandidate(f.lease);
  assert.equal(snapshot.sha,receipt.sha);
  assert.equal(fs.readFileSync(path.join(snapshot.directory,'scripts/chaser.js'),'utf8'),'export const speed = 2;\n');
  assert.equal(fs.statSync(snapshot.directory).mode&0o777,0o700);
  assert.equal(fs.existsSync(path.join(snapshot.directory,'.git')),false);
});
test('path and capability denials do not disclose external data or partially apply edits',t=>{
  const f=fixture(t), first=f.tools('list',{}), original=f.tools('read',{path:'core.mjs'}).text;
  const external=path.join(f.root,'secret.txt');fs.writeFileSync(external,'fixture secret');
  fs.symlinkSync(external,path.join(f.root,'core.mjs'));
  for(const p of ['../secret.txt','/etc/passwd','scripts/../core.mjs','scripts/a\\b.js','scripts/%2e%2e.js','.git/config','.env','lib/agent-loop/job-store.mjs','scripts/.hidden.js','scripts/constructor.js/evil','core.mjs\0']){
    assert.throws(()=>f.tools('read',{path:p}),/path/i);
    assert.throws(()=>f.tools('apply_patch',patch(first,[{path:p,beforeSha:null,text:'x'}]),randomUUID()),/path/i);
  }
  for(const tool of ['shell','exec','fetch','github_push','approve','cancel','build','run_allowed_check','request_capability'])assert.throws(()=>f.tools(tool,{}),/capability/i);
  assert.throws(()=>f.tools('list',{runId:randomUUID()}),/fields/i);
  assert.throws(()=>f.tools('apply_patch',patch(first,[...patch(first).edits,{path:'browser.mjs',beforeSha:sha(browser),text:'bad'}]),randomUUID()),/write scope/i);
  assert.throws(()=>f.tools('apply_patch',patch(first,[patch(first).edits[0],{path:'scripts/chaser.js',beforeSha:sha('missing'),text:'bad'}]),randomUUID()),/precondition/i);
  assert.throws(()=>f.tools('apply_patch',patch(first,[patch(first).edits[0],patch(first).edits[0]]),randomUUID()),/duplicate/i);
  assert.deepEqual(f.tools('list',{}),first);assert.equal(f.tools('read',{path:'core.mjs'}).text,original);
  assert.equal(fs.readFileSync(external,'utf8'),'fixture secret');
  const exported=f.store.exportCandidate(f.lease);
  assert.equal(fs.readFileSync(path.join(exported.directory,'core.mjs'),'utf8'),core);
  assert.equal(fs.lstatSync(path.join(exported.directory,'core.mjs')).isSymbolicLink(),false);
  const link=path.join(f.root,'link');fs.symlinkSync(f.root,link);
  assert.throws(()=>new ScopedCandidateStore(link),/private/i);
});
test('lease identity, timeout, cancellation and version bounds fail closed',async t=>{
  const f=fixture(t), first=f.tools('list',{});
  assert.throws(()=>f.store.claim(f.input.runId,randomUUID(),randomUUID(),30000),/project/i);
  assert.throws(()=>f.store.claim(f.input.runId,f.input.projectId,randomUUID(),30000),/lease/i);
  assert.throws(()=>scopedTools(f.store,{...f.lease,epoch:0})('list',{}),/bound|lease/i);
  assert.throws(()=>f.tools('apply_patch',patch(first,[{path:'core.mjs',beforeSha:sha(core),text:'x'.repeat(262145)}]),randomUUID()),/size/i);
  assert.throws(()=>f.tools('read',{path:'core.mjs',limit:16001}),/bound/i);
  f.store.cancel(f.input.runId,f.input.projectId,0);
  assert.throws(()=>f.tools('apply_patch',patch(first),randomUUID()),/lease/i);
  assert.throws(()=>f.store.claim(f.input.runId,f.input.projectId,randomUUID(),30000),/inactive/i);
  const other={...f.input,runId:randomUUID(),projectId:randomUUID()};f.store.createRun(other);
  const old=f.store.claim(other.runId,other.projectId,randomUUID(),100);
  await new Promise(r=>setTimeout(r,150));
  const fresh=f.store.claim(other.runId,other.projectId,randomUUID(),30000);
  assert.equal(fresh.epoch,old.epoch+1);
  assert.throws(()=>scopedTools(f.store,old)('list',{}),/lease/i);
  assert.equal(scopedTools(f.store,fresh)('list',{}).revision,0);
});
test('recorded model patch is committed once and its receipt survives replay',t=>{
  const f=fixture(t), ledger=new ModelOperationStore(f.root);t.after(()=>ledger.close());
  ledger.createRun({runId:f.input.runId,projectId:f.input.projectId,deadlineAt:f.input.deadlineAt,maxCalls:2,tokenBudget:1000});
  const op={runId:f.input.runId,operationId:randomUUID(),requestSha:sha('prompt'),maxTokens:500};
  ledger.reserve(op); const {dispatchId}=ledger.beginDispatch(op);
  assert.throws(()=>applyRecordedPatch(f.store,f.lease,ledger,op),/not reusable/i);
  ledger.recordResult({...op,dispatchId,tokens:100,output:JSON.stringify(patch(f.tools('list',{})))},[]);
  const receipt=applyRecordedPatch(f.store,f.lease,ledger,op);
  assert.equal(receipt.revision,1);assert.equal(ledger.recover(op).applicationSha,receipt.receiptSha);
  assert.deepEqual(applyRecordedPatch(f.store,f.lease,ledger,op),receipt);
  assert.equal(ledger.status(op.runId).calls,1);assert.equal(f.tools('list',{}).revision,1);
  assert.throws(()=>applyRecordedPatch(f.store,{...f.lease,projectId:randomUUID()},ledger,op),/lease|project/i);
});

test('candidate policy, version and command receipt tampering are rejected',t=>{
  const f=fixture(t),first=f.tools('list',{}),db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(path.join(f.root,'scoped-candidates.sqlite'));
  t.after(()=>db.close());
  const original=db.prepare('SELECT policy FROM candidate_runs WHERE run_id=?').get(f.input.runId).policy;
  db.prepare('UPDATE candidate_runs SET policy=? WHERE run_id=?').run(JSON.stringify(['browser.mjs']),f.input.runId);
  assert.throws(()=>f.tools('apply_patch',patch(first,[{path:'browser.mjs',beforeSha:sha(browser),text:'tamper'}]),randomUUID()),/policy digest/i);
  db.prepare('UPDATE candidate_runs SET policy=? WHERE run_id=?').run(original,f.input.runId);
  const id=randomUUID(),proposal=patch(first),receipt=f.tools('apply_patch',proposal,id);
  db.prepare('UPDATE candidate_commands SET receipt=? WHERE run_id=? AND command_id=?').run(JSON.stringify({...receipt,revision:0}),f.input.runId,id);
  assert.throws(()=>f.tools('apply_patch',proposal,id),/receipt digest/i);
  db.prepare('UPDATE candidate_versions SET files=? WHERE run_id=? AND revision=1').run(JSON.stringify([{path:'core.mjs',text:'tamper'}]),f.input.runId);
  assert.throws(()=>f.tools('list',{}),/version digest/i);
});

test('30 real process interruptions reconcile candidate and ledger exactly once', {timeout:90000},async()=>{
  const windows=['before-candidate','after-candidate','after-ack'],counts=Object.fromEntries(windows.map(w=>[w,0]));
  for(const window of windows){
    // 每批十个独立项目、数据库、实际进程；等待原租约真实到期，而非改写时间戳。
    await Promise.all(Array.from({length:10},async()=>{
      const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'forge-scoped-fault-'));
      const store=new ScopedCandidateStore(root),ledger=new ModelOperationStore(root);
      let child,exited;
      try{
        const runId=randomUUID(),projectId=randomUUID(),deadlineAt=Date.now()+120000;
        store.createRun({runId,projectId,deadlineAt,files:[{path:'core.mjs',text:core},{path:'browser.mjs',text:browser}],writePaths:['core.mjs','scripts/chaser.js']});
        ledger.createRun({runId,projectId,deadlineAt,maxCalls:2,tokenBudget:1000});
        const lease=store.claim(runId,projectId,randomUUID(),3000),operation={runId,operationId:randomUUID(),requestSha:sha('synthetic prompt'),maxTokens:500};
        ledger.reserve(operation);const {dispatchId}=ledger.beginDispatch(operation);
        ledger.recordResult({...operation,dispatchId,tokens:100,output:JSON.stringify(patch(scopedTools(store,lease)('list',{})))},[]);
        child=fork(new URL('./scoped-candidate-worker.mjs',import.meta.url),[root,window,JSON.stringify({lease,operation})],{stdio:['ignore','ignore','ignore','ipc'],execArgv:[]});
        exited=once(child,'exit');
        const [message]=await Promise.race([once(child,'message'),exited.then(()=>{throw new Error('Worker exited before candidate fault barrier');})]);
        assert.equal(message.window,window);child.kill('SIGKILL');assert.deepEqual(await exited,[null,'SIGKILL']);
        const expectedBefore=window==='before-candidate'?0:1;
        assert.equal(store.read(lease).revision,expectedBefore);
        assert.equal(ledger.recover(operation).action,window==='after-ack'?'applied':'reuse');
        const reopen=new ScopedCandidateStore(root),reledger=new ModelOperationStore(root);
        try{
          let replacement;
          const until=Date.now()+5000;
          while(!replacement&&Date.now()<until){try{replacement=reopen.claim(runId,projectId,randomUUID(),30000);}catch(error){if(!/lease already held/i.test(error.message))throw error;await new Promise(r=>setTimeout(r,50));}}
          assert.ok(replacement);assert.equal(replacement.epoch,lease.epoch+1);
          assert.throws(()=>store.read(lease),/lease/i);
          const receipt=applyRecordedPatch(reopen,replacement,reledger,operation);
          assert.equal(receipt.revision,1);assert.deepEqual(applyRecordedPatch(reopen,replacement,reledger,operation),receipt);
          const current=scopedTools(reopen,replacement)('list',{});
          assert.equal(current.revision,1);assert.equal(current.sha,receipt.sha);assert.equal(current.files.length,3);
          const exported=reopen.exportCandidate(replacement);
          assert.equal(fs.readFileSync(path.join(exported.directory,'core.mjs'),'utf8'),'export const hp = 90;\n');
          assert.equal(fs.readFileSync(path.join(exported.directory,'scripts/chaser.js'),'utf8'),'export const speed = 2;\n');
          assert.equal(reledger.status(runId).calls,1);assert.equal(reledger.recover(operation).applicationSha,receipt.receiptSha);
          counts[window]++;
        }finally{reopen.close();reledger.close();}
      }finally{
        if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}
        store.close();ledger.close();fs.rmSync(root,{recursive:true,force:true});
      }
    }));
  }
  assert.deepEqual(Object.values(counts),[10,10,10]);
  console.log(JSON.stringify({event:'scoped-candidate-process-faults',trials:30,windows:counts,duplicateRevisions:0,providerResends:0,paidCalls:0}));
});

test('verification attempts are fenced, bounded, and cannot accept agent-supplied reports',async t=>{
  const f=fixture(t);
  const {store,lease,tools}=f;
  for(const name of ['recordEvidence','verify','approve','inspectEvidence']){
    assert.throws(()=>tools(name,{}),/denied/i);
  }
  await assert.rejects(store.verify(lease,{report:{status:'passed'}}),/fields/i);
  await assert.rejects(store.verify({...lease,epoch:lease.epoch+1}),/stale/i);
  await assert.rejects(store.verify(lease,{signal:AbortSignal.abort()}),/cancelled/i);
  assert.deepEqual(store.verifications(lease.runId,lease.projectId),[]);
  assert.throws(()=>store.verifications(lease.runId,randomUUID()),/project/i);
  for(let i=0;i<5;i++)await assert.rejects(store.verify(lease),/dispatch root|build identity/i);
  const history=store.verifications(lease.runId,lease.projectId);
  assert.equal(history.length,5);
  assert.ok(history.every(item=>item.endedAt>=item.startedAt&&item.evidenceSha===null));
  await assert.rejects(store.verify(lease),/budget/i);
});
