/** Recompute a local pilot evidence chain. This command cannot grant approval. */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createScopedBuild} from '../lib/agent-loop/scoped-build.mjs';
import {portablePilot} from '../lib/agent-loop/portable-pilot.mjs';
import {validateMeasurement} from '../lib/game-environment/pilot-measurement.mjs';
import {frozenMission} from '../lib/game-environment/mission-001.mjs';
import protocol from '../sandbox/scoped-protocol.cjs';
import {assess,inputs} from '../verifier/mission-001.mjs';
import {mutations} from '../verifier/mission-001-mutants.mjs';

const {hash,bytesHash,validateReport}=protocol;
const verifierSha=bytesHash(fs.readFileSync(new URL('../verifier/mission-001.mjs',import.meta.url)));
function read(root,name){
  const file=path.join(root,name),stat=fs.lstatSync(file);
  assert.ok(fs.realpathSync(file)===file&&stat.isFile()&&stat.nlink===1&&stat.size<=3000000);
  return fs.readFileSync(file);
}
const json=(root,name)=>JSON.parse(read(root,name));
function only(root,prefix){
  const list=fs.readdirSync(root).filter(name=>new RegExp('^'+prefix+'-[a-f0-9-]{36}$').test(name));
  assert.equal(list.length,1);
  return list[0];
}
function mutationAudit(root,identity,snapshot){
  const folder=only(root,'mutations');
  const load=name=>json(root,folder+'/'+name+'.json');
  const summary=load('summary');
  assert.equal(summary.sha,snapshot.sha);
  assert.equal(summary.rows.length,mutations.length);
  const check=(artifact,source)=>{
    const build=createScopedBuild(source,{...identity,releaseSha:summary.releaseSha,image:summary.image});
    assert.deepEqual(artifact.build,build);
    const {report,traces}=artifact;
    validateReport(report,build,report.attemptId);
    assert.equal(report.status,'passed');
    assert.equal(hash(report),artifact.reportSha);
    assert.equal(hash([report.attemptId,build.buildSha,inputs(),traces]),artifact.traceSha);
    assert.ok(traces.every(Array.isArray));
    return traces;
  };
  const baseline=check(load('baseline'),snapshot);
  const names=assess(baseline);
  let killed=0,criticalMisses=0;
  for(const [index,defect] of mutations.entries()){
    const row=summary.rows[index];
    assert.equal(row.id,defect.id);
    assert.equal(row.critical,defect.critical);
    assert.equal(row.probe,defect.probe);
    const copy=structuredClone(snapshot);
    const core=copy.files.find(f=>f.path==='core.mjs');
    assert.equal(core.text.split(defect.original).length,2);
    core.text=core.text.replace(defect.original,()=>defect.replacement);
    copy.sha=hash(copy.files);
    assert.equal(copy.sha,row.sourceSha);
    const artifact=load(row.id);
    const traces=check(artifact,copy);
    assert.equal(artifact.traceSha,row.traceSha);
    assert.equal(artifact.build.buildSha,row.buildSha);
    assert.equal(artifact.reportSha,row.reportSha);
    const probe=names.indexOf(defect.probe);
    assert.ok(probe>=0);
    const observation=baseline.slice();
    observation[probe]=traces[probe];
    let detected=false;
    try{assess(observation);}catch(error){if(!(error instanceof assert.AssertionError))throw error;detected=true;}
    assert.equal(row.status,detected?'killed':'survived');
    if(detected)killed++;else if(defect.critical)criticalMisses++;
  }
  assert.equal(summary.killed,killed);
  assert.equal(summary.valid,mutations.length);
  return {valid:mutations.length,killed,criticalMisses,summarySha:hash(summary)};
}
function main(){
  const [expectedSha,measurement,anchor,...roots]=process.argv.slice(2);
  assert.ok(roots.length>=1&&roots.length<=4);
  const history=[];
  const {contractSha}=frozenMission();
  let previous;
  for(const [depth,root] of roots.entries()){
    const replay=JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('./replay-pilot.mjs',import.meta.url)),root],{timeout:15000,env:{},stdio:['ignore','pipe','ignore']}));
    const outcome=json(root,'outcome.json');
    assert.ok(replay.task==='mission-001'&&outcome.contractSha===contractSha&&outcome.result.state==='applied');
    assert.ok(replay.receipts.length===replay.revision&&replay.receipts.every(op=>op.state==='applied'));
    assert.equal(outcome.result.receipt.sha,replay.sha);
    const dir=only(root,'verification');
    const summary=json(root,dir+'/summary.json');
    assert.equal(summary.verifierSha,verifierSha);
    assert.equal(summary.contractSha,contractSha);
    assert.equal(summary.sourceSha,replay.sha);
    assert.equal(summary.smoke,replay.checks[0].smoke);
    assert.equal(summary.attemptId,replay.checks[0].attempt);
    if(depth===0)assert.ok(!outcome.parent);
    else{
      const parent=outcome.parent;
      assert.equal(parent.depth,depth);
      assert.equal(parent.sourceSha,previous.replay.sha);
      assert.equal(replay.sourceSha,previous.replay.sha);
      assert.equal(parent.runId,previous.replay.run);
      assert.equal(parent.traceSha,previous.summary.traceSha);
      assert.equal(parent.attempt,previous.summary.attemptId);
      const reservation=json(previous.root,'repair-reservation.json');
      assert.equal(reservation.traceSha,parent.traceSha);
      assert.equal(reservation.operationId,outcome.operationId);
      assert.equal(reservation.runId,replay.run);
      if(parent.measurement){
        const check=validateMeasurement(previous.root,parent.measurement.id,previous.identity,previous.snapshot,parent.measurement.sha);
        assert.ok(check.failures.length>0);
      }else assert.equal(previous.summary.behavior,'failed');
    }
    const tokens=replay.receipts.reduce((sum,op)=>sum+op.tokens,0);
    assert.equal(tokens,outcome.usage.chargedTokens);
    history.push({runId:replay.run,source:replay.sha,operations:replay.receipts.length,tokens,report:summary.reportSha,smoke:summary.smoke,behavior:summary.checks?'PASS':'FAIL'});
    previous={root,replay,summary,identity:{runId:outcome.runId,projectId:outcome.projectId},snapshot:json(root,'candidate.json')};
  }
  const {root,replay,identity,snapshot,summary}=previous;
  assert.equal(expectedSha,replay.sha);
  const matrix=validateMeasurement(root,measurement,identity,snapshot,anchor);
  const mutants=mutationAudit(root,identity,snapshot);
  const folder=only(root,'portable'),record=json(root,folder+'/summary.json');
  const build=createScopedBuild(snapshot,{...identity,image:record.image,releaseSha:record.release});
  assert.equal(record.sourceSha,replay.sha);assert.equal(record.buildSha,build.buildSha);
  assert.ok(record.status==='PASS'&&record.runs.length===1&&record.runs[0].mode==='portable'&&record.runs[0].status==='PASS');
  const html=read(root,folder+'/Charger.html');
  assert.equal(html.toString(),portablePilot(build,expectedSha));
  assert.equal(bytesHash(html),record.runs[0].fileSha);
  assert.equal(bytesHash(read(root,folder+'/Charger.png')),record.runs[0].pngSha);
  const passed=summary.smoke==='passed'&&summary.checks?.length===7&&matrix.summary.status==='PASS'&&mutants.valid>=10&&mutants.killed/mutants.valid>=.90&&!mutants.criticalMisses;
  console.log(JSON.stringify({scope:'Mission 001 automated pilot',contractSha,verifierSha,history,measurementSha:anchor,failures:matrix.failures,mutants,htmlSha:bytesHash(html),automated:passed?'PASS':'FAIL',approval:'HUMAN_APPROVAL_REQUIRED'},null,2));
  if(!passed)process.exitCode=1;
}
try{main();}catch{console.error('Mission audit rejected missing or mismatched evidence');process.exitCode=2;}
