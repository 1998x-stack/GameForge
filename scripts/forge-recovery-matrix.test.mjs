import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { makePlan, summarize, validateTrial } from './forge-recovery-matrix.mjs';
const commit='a'.repeat(40);
// Synthetic records test the accounting logic ONLY; they are not production observations.
function sample(trial,takeoverMs=30000){
  const runId=randomUUID(),projectId=randomUUID(),buildId=randomUUID(),reportId=randomUUID();
  return {trialId:trial.trialId,boundary:trial.boundary,commit,code:0,signal:null,events:[
    {event:'testing-checkpoint',projectId,runId,buildId,sourceSha:'b'.repeat(64),deadlineAt:'2026-12-17T12:00:00.000Z'},
    {event:'process-interrupted',projectId,runId,signal:'SIGKILL',boundary:trial.boundary,independentWorker:true,interruptedAt:1797500000000},
    {event:'after-restart',projectId,runId,phase:'testing',running:true,modelCalls:0},
    {event:'recovery-result',projectId,runId,phase:'awaiting-approval',running:false,modelCalls:0},
    {event:'recovery-verified',projectId,runId,buildId,reportId},
    {event:'container-reconciliation',projectId,runId,boundary:trial.boundary,orphanPresent:false},
    {event:'recovery-timing',boundary:trial.boundary,runId,takeoverMs,recoveryMs:takeoverMs+2500,modelCalls:0},
    {event:'durable-approval-verified',projectId,runId,buildId,nextRunId:randomUUID()},
  ]};
}
test('predeclared plan is reproducible, balanced and sharded exactly once',()=>{
  const plan=makePlan();assert.deepEqual(plan,makePlan());assert.equal(plan.length,100);
  assert.equal(new Set(plan.map(t=>t.trialId)).size,100);
  for(const boundary of ['before-container-launch','running-container'])assert.equal(plan.filter(t=>t.boundary===boundary).length,50);
  for(let shard=0;shard<10;shard++)assert.equal(plan.filter(t=>t.shard===shard).length,10);
  assert.ok(plan.slice(0,10).some(t=>t.boundary==='running-container'));
});
test('accounting requires all 100 independent actual-shaped records and strict nearest-rank p95',()=>{
  const rows=makePlan().map((trial,i)=>sample(trial,29000+i*100));
  const report=summarize(rows,commit);assert.equal(report.passed,true);assert.equal(report.valid,100);
  assert.equal(report.takeoverP95Ms,38400);assert.equal(report.recoveryP95Ms,40900);
  assert.equal(summarize(rows.slice(1),commit).passed,false);
  assert.equal(summarize([...rows,rows[0]],commit).passed,false);
  assert.equal(summarize(rows,'c'.repeat(40)).passed,false);
  const slow=makePlan().map((t,i)=>sample(t,i>=94?45000:30000));
  assert.equal(summarize(slow,commit).takeoverP95Ms,45000);
  assert.equal(summarize(slow,commit).passed,false);
});
test('failures, missing evidence, orphaned containers, repeated run IDs and model calls are rejected',()=>{
  const plan=makePlan(),rows=plan.map(t=>sample(t));
  for(const change of [r=>({...r,code:1}),r=>({...r,events:r.events.slice(0,-1)}),r=>({...r,events:r.events.map(e=>e.event==='container-reconciliation'?{...e,orphanPresent:true}:e)}),r=>({...r,events:r.events.map(e=>e.event==='recovery-timing'?{...e,modelCalls:1}:e)})]){
    const altered=change(rows[0]);assert.throws(()=>validateTrial(altered,plan[0],commit));
    assert.equal(summarize([altered,...rows.slice(1)],commit).passed,false);
  }
  const repeated={...rows[1],events:rows[0].events.map(e=>({...e,...('boundary'in e?{boundary:rows[1].boundary}:{})}))};
  assert.equal(summarize([rows[0],repeated,...rows.slice(2)],commit).passed,false);
});
