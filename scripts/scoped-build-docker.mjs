/** Real isolated smoke; only tracked V0 and explicitly synthetic negative fixtures. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import './forge-worker-loader.mjs';
import {ScopedCandidateStore} from '../lib/agent-loop/scoped-candidate.mjs';
import {runScopedVerification} from '../lib/agent-loop/scoped-build.mjs';
const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'forge-scoped-real-'));
process.env.AI_GAME_DURABLE_ROOT=path.join(root,'dispatch');
const store=new ScopedCandidateStore(path.join(root,'candidates'));
const artifacts=process.argv[2];if(artifacts)fs.mkdirSync(artifacts,{recursive:true});
try{
  for(const kind of ['baseline','no-movement','external-script','page-error']){
    const files=['browser.mjs','core.mjs','index.html'].map(name=>({path:name,text:fs.readFileSync(new URL('../workspace/reference-games/roguelite/'+name,import.meta.url),'utf8')}));
    if(kind==='no-movement'){
      const file=files.find(f=>f.path==='browser.mjs');const original=file.text;file.text=file.text.replace('keys.add(event.code)','void event.code');assert.notEqual(file.text,original);
    }
    if(kind==='page-error')files.find(f=>f.path==='browser.mjs').text+='\nqueueMicrotask(()=>{throw new Error("synthetic candidate failure")});';
    if(kind==='external-script')files.find(f=>f.path==='index.html').text+='<script src="https://example.invalid/blocked.js"></script>';
    const runId=randomUUID(),projectId=randomUUID();store.createRun({runId,projectId,deadlineAt:Date.now()+120000,files,writePaths:['core.mjs']});
    const lease=store.claim(runId,projectId,randomUUID(),30000),heartbeat=setInterval(()=>store.renew(lease,30000),5000);
    let result;try{result=await runScopedVerification(store,lease);}finally{clearInterval(heartbeat);}
    const {report}=result;
    console.log(JSON.stringify({event:'scoped-real-docker',kind,buildSha:result.build.buildSha,reportSha:result.reportSha,status:report.status,checks:report.checks,blockedRequests:report.blockedRequests,pageErrors:report.pageErrors,screenshots:report.screenshots.map(s=>({id:s.id,sha:s.sha}))}));
    if(artifacts){fs.writeFileSync(path.join(artifacts,kind+'.json'),JSON.stringify(result));for(const screenshot of report.screenshots)fs.writeFileSync(path.join(artifacts,kind+'-'+screenshot.id+'.png'),Buffer.from(screenshot.png,'base64'));}
    if(kind==='baseline'){assert.equal(report.status,'passed');assert.equal(report.screenshots.length,2);}
    else if(kind==='no-movement'){assert.equal(report.status,'failed');assert.equal(report.checks.find(c=>c.id==='startup').passed,true);assert.equal(report.checks.find(c=>c.id==='movement').passed,false);assert.equal(report.screenshots.length,1);}
    else if(kind==='page-error'){
      assert.equal(report.status,'failed');
      assert.ok(report.checks.every(check=>check.passed));
      assert.equal(report.pageErrors,1);
      assert.ok(!JSON.stringify(report).includes('synthetic candidate failure'));
    }
    else {assert.equal(report.status,'failed');assert.ok(report.blockedRequests+report.pageErrors>0);}
    store.cancel(runId,projectId,0);
  }
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite'),db=new DatabaseSync(path.join(process.env.AI_GAME_DURABLE_ROOT,'sandbox-dispatch.sqlite'),{readOnly:true});
  try{assert.equal(db.prepare('SELECT count(*) AS n FROM slots').get().n,0);assert.equal(db.prepare('SELECT count(*) AS n FROM waiters').get().n,0);}finally{db.close();}
  const active=execFileSync('docker',['ps','-aq','--filter','label=ai.gameforge.slot'],{encoding:'utf8',timeout:5000});assert.equal(active.trim(),'');
}finally{store.close();fs.rmSync(root,{recursive:true,force:true});}
