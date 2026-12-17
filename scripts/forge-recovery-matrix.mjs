/** Predeclared, fail-closed production recovery experiment; no simulated results. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SEED=0x20261217;
const BOUNDARIES=['before-container-launch','running-container'];
const COUNT=100, SHARDS=10, PER_SHARD=COUNT/SHARDS;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const COMMIT=/^[a-f0-9]{40}$/;
const REQUIRED=['testing-checkpoint','process-interrupted','after-restart','recovery-result','recovery-verified','container-reconciliation','recovery-timing','durable-approval-verified'];
export function makePlan(){
  // Freeze the balanced fault-window mix and seeded permutation before outcomes.
  const windows=Array.from({length:COUNT},(_,i)=>BOUNDARIES[i<COUNT/2?0:1]);
  let state=SEED;
  for(let i=windows.length-1;i>0;i--){state^=state<<13;state^=state>>>17;state^=state<<5;const j=(state>>>0)%(i+1);[windows[i],windows[j]]=[windows[j],windows[i]];}
  return windows.map((boundary,i)=>({trialId:'trial-'+String(i+1).padStart(3,'0'),boundary,shard:Math.floor(i/PER_SHARD)}));
}
function evidence(stdout){
  const events=[];
  for(const line of stdout.split('\n')){
    if(!line.startsWith('{'))continue;
    try{const event=JSON.parse(line);if(REQUIRED.includes(event.event))events.push(event);}catch{/* unrelated log line */}
  }
  return events;
}
export function validateTrial(record,trial,commit){
  assert.ok(COMMIT.test(commit));
  assert.equal(record.trialId,trial.trialId);assert.equal(record.boundary,trial.boundary);assert.equal(record.commit,commit);
  assert.equal(record.code,0,'Child did not pass');assert.equal(record.signal,null);
  assert.ok(Array.isArray(record.events));assert.deepEqual(record.events.map(e=>e.event),REQUIRED,'Missing, duplicate or reordered gate evidence');
  const [checkpoint,interruption,restart,result,verified,container,timing,approval]=record.events;
  assert.match(checkpoint.runId,UUID);assert.match(checkpoint.projectId,UUID);assert.match(checkpoint.buildId,UUID);assert.match(checkpoint.sourceSha,/^[a-f0-9]{64}$/);
  assert.ok(Number.isFinite(Date.parse(checkpoint.deadlineAt)));
  for(const event of record.events){assert.equal(event.runId,checkpoint.runId);if(event!==timing)assert.equal(event.projectId,checkpoint.projectId);}
  assert.equal(interruption.signal,'SIGKILL');assert.equal(interruption.independentWorker,true);assert.equal(interruption.boundary,trial.boundary);
  assert.ok(Number.isSafeInteger(interruption.interruptedAt)&&interruption.interruptedAt>0);
  assert.equal(restart.phase,'testing');assert.equal(restart.running,true);assert.equal(restart.modelCalls,0);
  assert.equal(result.phase,'awaiting-approval');assert.equal(result.running,false);assert.equal(result.modelCalls,0);
  assert.equal(verified.buildId,checkpoint.buildId);assert.match(verified.reportId,UUID);
  assert.equal(container.boundary,trial.boundary);assert.equal(container.orphanPresent,false);
  assert.equal(timing.boundary,trial.boundary);assert.equal(timing.modelCalls,0);
  assert.ok(Number.isSafeInteger(timing.takeoverMs)&&timing.takeoverMs>=0);
  assert.ok(Number.isSafeInteger(timing.recoveryMs)&&timing.recoveryMs>=timing.takeoverMs);
  assert.equal(approval.buildId,checkpoint.buildId);assert.match(approval.nextRunId,UUID);assert.notEqual(approval.nextRunId,checkpoint.runId);
  return {runId:checkpoint.runId,projectId:checkpoint.projectId,reportId:verified.reportId,takeoverMs:timing.takeoverMs,recoveryMs:timing.recoveryMs};
}
function percentile95(values){return [...values].sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1]??null;}
export function summarize(records,commit){
  assert.ok(COMMIT.test(commit));
  const plan=makePlan(),expected=new Map(plan.map(t=>[t.trialId,t])),seen=new Set(),runs=new Set(),projects=new Set(),reports=new Set(),valid=[],errors=[];
  for(const record of records){
    const id=record?.trialId;
    if(!expected.has(id)||seen.has(id)){errors.push({trialId:id??null,error:'Unexpected or duplicate trial'});continue;}
    seen.add(id);
    try{
      const value=validateTrial(record,expected.get(id),commit);
      assert.ok(!runs.has(value.runId)&&!projects.has(value.projectId)&&!reports.has(value.reportId),'Repeated run/project/report identity');
      runs.add(value.runId);projects.add(value.projectId);reports.add(value.reportId);valid.push({...value,boundary:record.boundary});
    }catch(error){errors.push({trialId:id,error:String(error.message).slice(0,250)});}
  }
  const missing=plan.filter(t=>!seen.has(t.trialId)).map(t=>t.trialId);
  const complete=valid.length===COUNT&&records.length===COUNT&&!errors.length&&!missing.length;
  // Incomplete cohorts cannot produce an acceptance statistic.
  const takeoverP95Ms=complete?percentile95(valid.map(v=>v.takeoverMs)):null;
  const recoveryP95Ms=complete?percentile95(valid.map(v=>v.recoveryMs)):null;
  const passed=complete&&takeoverP95Ms<45000;
  return {schemaVersion:1,seed:SEED,commit,expected:COUNT,received:records.length,valid:valid.length,missing,errors,takeoverP95Ms,recoveryP95Ms,
    boundaries:Object.fromEntries(BOUNDARIES.map(b=>[b,{expected:50,valid:valid.filter(v=>v.boundary===b).length}])),passed};
}
function runShard(shard,directory){
  assert.ok(Number.isInteger(shard)&&shard>=0&&shard<SHARDS,'Invalid shard');
  const commit=process.env.AI_GAME_RELEASE_SHA;assert.ok(COMMIT.test(commit??''),'Exact source commit required');
  assert.equal(process.env.AI_GAME_DURABLE_VERIFY,'1');
  fs.mkdirSync(directory,{recursive:true});const filename=path.join(directory,'shard-'+shard+'.ndjson');
  const fd=fs.openSync(filename,'wx',0o600);let failures=0;
  try{
    for(const trial of makePlan().filter(t=>t.shard===shard)){
      const result=spawnSync(process.execPath,['scripts/forge-recovery-smoke.mjs'],{env:{...process.env,FORGE_RECOVERY_BOUNDARY:trial.boundary},encoding:'utf8',timeout:150000,maxBuffer:2*1024*1024});
      const record={...trial,commit,code:result.status,signal:result.signal,events:evidence(result.stdout??'')};
      try{validateTrial(record,trial,commit);}catch(error){failures++;record.failure=String(error.message).slice(0,250);}
      if(result.error)record.infrastructureError=result.error.code??'spawn-error';
      fs.writeSync(fd,JSON.stringify(record)+'\n');fs.fsyncSync(fd);
      console.log(JSON.stringify({event:'trial-result',trialId:trial.trialId,boundary:trial.boundary,passed:!record.failure,record}));
      if(record.failure)console.error((result.stderr??'').slice(-2000));
      // On process timeout, detached descendants may still exist. Stop this shard.
      if(result.error)break;
    }
  }finally{fs.closeSync(fd);}
  if(failures)process.exitCode=1;
}
function aggregate(directory,commit){
  const records=[];
  for(const filename of fs.readdirSync(directory).sort()){
    if(!/^shard-[0-9]\.ndjson$/.test(filename))continue;
    for(const line of fs.readFileSync(path.join(directory,filename),'utf8').split('\n').filter(Boolean))records.push(JSON.parse(line));
  }
  const summary=summarize(records,commit);
  fs.writeFileSync(path.join(directory,'summary.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(summary));if(!summary.passed)process.exitCode=1;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [command,first,second]=process.argv.slice(2);
  if(command==='shard'&&second)runShard(Number(first),second);
  else if(command==='aggregate'&&second)aggregate(first,second);
  else throw new Error('Usage: forge-recovery-matrix.mjs shard <0..9> <dir> | aggregate <dir> <commit>');
}
