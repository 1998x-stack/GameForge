import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ScopedCandidateStore, scopedTools } from '../lib/agent-loop/scoped-candidate.mjs';
import { ModelOperationStore } from '../lib/agent-loop/model-operation-store.mjs';
import { prepareScopedPatchRequest, executeScopedPatch, createDeepSeekPatchTransport } from '../lib/agent-loop/scoped-model-executor.mjs';
const secret='fixture-secret-4f6a-never-persist',sha=text=>createHash('sha256').update(text).digest('hex');
function fixture(t){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'forge-scoped-executor-')),store=new ScopedCandidateStore(root),ledger=new ModelOperationStore(root);
  t.after(()=>{store.close();ledger.close();fs.rmSync(root,{recursive:true,force:true});});
  const runId=randomUUID(),projectId=randomUUID(),deadlineAt=Date.now()+120000;
  store.createRun({runId,projectId,deadlineAt,files:[{path:'core.mjs',text:'export const hp=100;\n'}],writePaths:['core.mjs']});
  ledger.createRun({runId,projectId,deadlineAt,maxCalls:3,tokenBudget:18000});
  const lease=store.claim(runId,projectId,randomUUID(),30000),request=prepareScopedPatchRequest(store,lease,{goal:'Change the fixture health',model:'deepseek-v4-pro',maxTokens:6000,maxOutputTokens:1500});
  const operationId=randomUUID(),proposal={baseRevision:request.baseRevision,baseSha:request.baseSha,edits:[{path:'core.mjs',beforeSha:sha(request.files[0].text),text:'export const hp=90;\n'}]};
  const options={store,ledger,lease,operationId,request,secrets:[secret]};
  return {root,store,ledger,lease,request,proposal,options,runId};
}
test('authorization is required before dispatch, known result reuses exact receipt without sending',async t=>{
  const f=fixture(t);let calls=0;
  const transport=async()=>{calls++;return {output:JSON.stringify(f.proposal),tokens:100};};
  const blocked=await executeScopedPatch({...f.options,transport});assert.equal(blocked.reason,'authorization-required');assert.equal(calls,0);assert.equal(f.ledger.status(f.runId).calls,0);
  const result=await executeScopedPatch({...f.options,transport,authorized:true});assert.equal(result.state,'applied');assert.equal(calls,1);
  assert.deepEqual(await executeScopedPatch({...f.options,transport}),result);assert.equal(calls,1);
  assert.equal(scopedTools(f.store,f.lease)('list',{}).revision,1);
  assert.equal(f.ledger.status(f.runId).chargedTokens,100);
  for(const name of fs.readdirSync(f.root))if(name.endsWith('.sqlite')||name.endsWith('-wal')||name.endsWith('-shm'))assert.ok(!fs.readFileSync(path.join(f.root,name)).includes(Buffer.from(secret)));
});
test('concurrent execution cannot obtain a second provider dispatch and unknown results never resend',async t=>{
  const f=fixture(t);let calls=0,release,entered;
  const ready=new Promise(r=>{entered=r;});const gate=new Promise(r=>{release=r;});
  const transport=async()=>{calls++;entered();await gate;throw new Error(secret);};
  const first=executeScopedPatch({...f.options,transport,authorized:true});await ready;
  try{assert.equal((await executeScopedPatch({...f.options,transport,authorized:true})).reason,'unknown-provider-outcome');}
  finally{release();}
  assert.equal((await first).reason,'unknown-provider-outcome');assert.equal((await executeScopedPatch({...f.options,transport,authorized:true})).reason,'unknown-provider-outcome');
  assert.equal(calls,1);assert.equal(f.ledger.status(f.runId).chargedTokens,6000);assert.equal(scopedTools(f.store,f.lease)('list',{}).revision,0);
});
test('stale base, request mutation, cancellation and secret-bearing request never send',async t=>{
  const f=fixture(t);let calls=0;const transport=async()=>{calls++;throw new Error('unexpected');};
  const aborted=new AbortController();aborted.abort();assert.equal((await executeScopedPatch({...f.options,transport,authorized:true,signal:aborted.signal})).reason,'cancelled-before-send');
  await assert.rejects(executeScopedPatch({...f.options,transport,authorized:true,request:{...f.request,goal:'Changed request'}}),/identity/i);
  await assert.rejects(executeScopedPatch({...f.options,transport,authorized:true,operationId:randomUUID(),request:{...f.request,goal:secret}}),/secret/i);
  await assert.rejects(executeScopedPatch({...f.options,transport,authorized:true,request:{...f.request,files:[{path:'core.mjs',text:'tampered'}]}}),/digest/i);
  scopedTools(f.store,f.lease)('apply_patch',f.proposal,randomUUID());
  assert.equal((await executeScopedPatch({...f.options,transport,authorized:true})).reason,'stale-base');assert.equal(calls,0);
});
test('known invalid proposal retains measured usage and never sends again',async t=>{
  const f=fixture(t);let calls=0;const transport=async()=>{calls++;return {output:JSON.stringify({...f.proposal,baseRevision:1}),tokens:130};};
  const result=await executeScopedPatch({...f.options,transport,authorized:true});assert.equal(result.reason,'recorded-proposal-rejected');
  assert.deepEqual(await executeScopedPatch({...f.options,transport,authorized:true}),result);
  assert.equal(calls,1);assert.equal(f.ledger.status(f.runId).chargedTokens,130);assert.equal(scopedTools(f.store,f.lease)('list',{}).revision,0);
});
test('actual SDK transport with injected HTTP responses disables retries and excludes credential from request body',async t=>{
  const f=fixture(t);let calls=0;
  for(const status of [429,503]){
    const transport=createDeepSeekPatchTransport({apiKey:secret,fetch:async(_url,init)=>{calls++;assert.ok(!String(init.body).includes(secret));return new Response(JSON.stringify({error:{message:secret}}),{status,headers:{'content-type':'application/json','retry-after':'0'}});}});
    await assert.rejects(transport(f.request),error=>error.message==='Scoped provider request failed');
  }
  assert.equal(calls,2);
  const transport=createDeepSeekPatchTransport({apiKey:secret,fetch:async(url,init)=>{
    calls++;assert.equal(String(url),'https://api.deepseek.com/chat/completions');assert.equal(init.redirect,'error');const body=JSON.parse(init.body);
    assert.equal(body.model,f.request.model);assert.equal(body.max_tokens,f.request.maxOutputTokens);assert.equal(body.messages.length,2);assert.equal(body.tools,undefined);assert.ok(!init.body.includes(secret));
    return new Response(JSON.stringify({id:'fixture',object:'chat.completion',created:1,model:f.request.model,choices:[{index:0,message:{role:'assistant',content:JSON.stringify(f.proposal)},finish_reason:'stop'}],usage:{prompt_tokens:50,completion_tokens:50,total_tokens:100}}),{status:200,headers:{'content-type':'application/json'}});
  }});
  const result=await executeScopedPatch({...f.options,transport,authorized:true});assert.equal(result.state,'applied');assert.equal(calls,3);
});


test('escaped known credentials and late cancellation cannot send or apply a new candidate',async t=>{
  const f=fixture(t);let calls=0;const abort=new AbortController(),escaped='fixture-"quoted"\ncredential';
  const transport=async()=>{calls++;abort.abort();return {output:JSON.stringify(f.proposal),tokens:100};};
  await assert.rejects(executeScopedPatch({...f.options,secrets:[escaped],request:{...f.request,goal:escaped},transport,authorized:true}),/secret/i);
  assert.equal(calls,0);
  const result=await executeScopedPatch({...f.options,transport,authorized:true,signal:abort.signal});
  assert.equal(result.reason,'cancelled-before-application');assert.equal(calls,1);
  assert.equal(f.ledger.status(f.runId).chargedTokens,100);assert.equal(scopedTools(f.store,f.lease)('list',{}).revision,0);
  assert.equal((await executeScopedPatch({...f.options,transport,authorized:true,signal:abort.signal})).reason,'cancelled-before-application');
  assert.equal(calls,1);
  // 新的可信接管者仍须拥有有效租约；无网络地复用原结果。
  assert.equal((await executeScopedPatch({...f.options})).state,'applied');assert.equal(calls,1);
});


test('escaped credentials in a proposal fail closed before storing or applying it',async t=>{
  const f=fixture(t);const escaped='fixture-"quoted"\ncredential';let calls=0;
  const output=JSON.stringify({...f.proposal,edits:[{...f.proposal.edits[0],text:escaped}]}).replace('fixture-',String.fromCharCode(92)+'u0066ixture-');
  assert.ok(!output.includes(escaped));assert.ok(!output.includes(JSON.stringify(escaped).slice(1,-1)));
  const transport=async()=>{calls++;return {output,tokens:100};};
  const result=await executeScopedPatch({...f.options,secrets:[escaped],transport,authorized:true});
  assert.equal(result.reason,'provider-receipt-rejected');assert.equal(scopedTools(f.store,f.lease)('list',{}).revision,0);
  assert.equal((await executeScopedPatch({...f.options,secrets:[escaped],transport,authorized:true})).reason,'unknown-provider-outcome');assert.equal(calls,1);
  for(const name of fs.readdirSync(f.root))if(name.endsWith('.sqlite')||name.endsWith('-wal')||name.endsWith('-shm')){const data=fs.readFileSync(path.join(f.root,name));assert.ok(!data.includes(Buffer.from(escaped)));assert.ok(!data.includes(Buffer.from(output)));}
});

test('reconstruct the authorized request after restart even when the candidate has advanced',async t=>{
  const f=fixture(t);
  const applied=await executeScopedPatch({...f.options,authorized:true,
    transport:async()=>({output:JSON.stringify(f.proposal),tokens:100})});
  assert.equal(applied.state,'applied');
  const reopened=new ModelOperationStore(f.root);
  t.after(()=>reopened.close());
  const options={...f.options,ledger:reopened};
  delete options.request;
  assert.deepEqual(await executeScopedPatch(options),applied);
  assert.equal(reopened.status(f.runId).calls,1);
  await assert.rejects(executeScopedPatch({...options,operationId:randomUUID()}),/missing/i);
  const db=new (process.getBuiltinModule('node:sqlite').DatabaseSync)(reopened.filename);
  try{
    db.prepare('UPDATE model_requests SET body=? WHERE operation_id=?')
      .run(JSON.stringify({...f.request,goal:'Corrupted goal'}),options.operationId);
    await assert.rejects(executeScopedPatch(options),/identity/i);
  }finally{db.close();}
});

test('a fresh worker never redispatches an unknown operation from its saved request',async t=>{
  const f=fixture(t);
  let sends=0;
  const options={...f.options,authorized:true,transport:async()=>{sends++;throw Error('offline');}};
  assert.equal((await executeScopedPatch(options)).reason,'unknown-provider-outcome');
  delete options.request;
  assert.equal((await executeScopedPatch(options)).reason,'unknown-provider-outcome');
  assert.equal(sends,1);
});

test('only the configured Pi model gets the pilot budget and cannot use DeepSeek transport',async t=>{
  const f=fixture(t);
  const options={goal:'Repair keyboard movement',model:'iagent/standard',maxTokens:60000,maxOutputTokens:32000};
  const request=prepareScopedPatchRequest(f.store,f.lease,options);
  for(const override of [{model:'other/standard'},{model:'deepseek-chat'},{maxTokens:60001},{maxOutputTokens:32001}])
    assert.throws(()=>prepareScopedPatchRequest(f.store,f.lease,{...options,...override}),/bound/i);
  let sends=0;
  await assert.rejects(createDeepSeekPatchTransport({apiKey:secret,fetch:async()=>{sends++;}})(request),/provider mismatch/i);
  assert.equal(sends,0);
});

test('Pi stream requires one terminal stop and measured usage, drops reasoning and rejects partial responses',async()=>{
  const {collectPiPatch}=await import('../lib/agent-loop/scoped-model-executor.mjs');
  const start={choices:[{index:0,delta:{content:'{',reasoning_content:'private thinking'}}]};
  const stop={choices:[{index:0,delta:{content:'}'},finish_reason:'stop'}]};
  const usage={choices:[],usage:{total_tokens:400}};
  assert.deepEqual(await collectPiPatch([start,stop,usage]),{output:'{}',tokens:400});
  for(const bad of [[start,usage],[start,stop],[start,stop,stop,usage],[start,stop,usage,start],
    [start,{choices:[{finish_reason:'length'}]},usage],[start,stop,{usage:{total_tokens:-1}}],
    [{choices:[{delta:{content:'x'.repeat(250001)}}]},stop,usage]])
    await assert.rejects(collectPiPatch(bad));
});

test('line edits bind to one authorized file and replay without expanding scope',async t=>{
  const f=fixture(t);
  const options={goal:'Replace fixture health',model:'iagent/standard',maxTokens:6000,maxOutputTokens:2500,lineTarget:'core.mjs'};
  const request=prepareScopedPatchRequest(f.store,f.lease,options);
  assert.throws(()=>prepareScopedPatchRequest(f.store,f.lease,{...options,lineTarget:'browser.mjs'}),/target/i);
  const result=await executeScopedPatch({...f.options,request,authorized:true,transport:async()=>({
    output:JSON.stringify({replacements:[{from:1,to:1,text:'export const hp=87;'}]}),tokens:123
  })});
  assert.equal(result.state,'applied');
  assert.equal(f.store.read(f.lease).files[0].text,'export const hp=87;\n');
  assert.deepEqual(await executeScopedPatch({...f.options,request:undefined}),result);
});

test('line proposals reject overlapping, out-of-range and additional file fields without modifying a version',async t=>{
  for(const replacements of [
    [{from:1,to:1,text:'a'},{from:1,to:1,text:'b'}],
    [{from:0,to:1,text:'a'}],[{from:1,to:3,text:'a'}],
    [{from:1,to:1,path:'browser.mjs',text:'a'}],[],
  ]){
    const f=fixture(t);
    const request=prepareScopedPatchRequest(f.store,f.lease,{goal:'Replace only this file',model:'iagent/standard',maxTokens:6000,maxOutputTokens:2500,lineTarget:'core.mjs'});
    const res=await executeScopedPatch({...f.options,request,authorized:true,transport:async()=>({output:JSON.stringify({replacements}),tokens:100})});
    assert.equal(res.reason,'recorded-proposal-rejected');
    assert.equal(f.store.read(f.lease).revision,0);
  }
});

test('invalid Pi configuration fails before dispatch without leaking config or opening a run',async t=>{
  const {spawnSync}=await import('node:child_process');
  const home=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'forge-pi-config-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const config=path.join(home,'.pi/agent');
  fs.mkdirSync(config,{recursive:true});
  for(const data of ['broken '+secret,JSON.stringify({providers:{iagent:{api:'openai-completions',authHeader:true,apiKey:'$UNRELATED_KEY',models:[{id:'iagent/standard'}]}}})]){
    fs.writeFileSync(path.join(config,'models.json'),data);
    const target=path.join(home,'new');
    const run=spawnSync(process.execPath,['scripts/scoped-pilot.mjs','movement-regression',target,'--authorize-one-iagent-call'],
      {timeout:5000,env:{HOME:home,UNRELATED_KEY:secret},encoding:'utf8'});
    assert.equal(run.status,1);
    assert.match(run.stderr,/Incompatible Pi configuration/);
    assert.ok(!run.stderr.includes(secret));
    assert.equal(fs.existsSync(target),false);
  }
});

test('incomplete streams record only bounded diagnostics even for provider-controlled errors',async()=>{
  const {collectPiPatch}=await import('../lib/agent-loop/scoped-model-executor.mjs');
  for(const reason of ['length','tool_calls',secret]){
    const events=[];
    await assert.rejects(collectPiPatch([{choices:[{index:0,delta:{reasoning_content:secret},finish_reason:reason}]},
      {choices:[],usage:{total_tokens:200}}],event=>events.push(event)));
    const last=events.at(-1);
    assert.equal(last.tokens,200);
    assert.equal(last.finish,reason===secret?'other':reason);
    assert.ok(!JSON.stringify(events).includes(secret));
  }
});

test('request replay hash includes the frozen goal and provider body',async t=>{
  const {scopedRequestSha}=await import('../lib/agent-loop/scoped-model-executor.mjs');
  const f=fixture(t);
  const pi={...f.request,model:'iagent/standard'};
  assert.notEqual(scopedRequestSha(pi),scopedRequestSha({...pi,goal:'Unrelated goal mutation'}));
  assert.notEqual(scopedRequestSha(pi),scopedRequestSha(pi,true));
  assert.throws(()=>scopedRequestSha(f.request,true),/legacy/i);
});
