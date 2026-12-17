/** Actual Docker capacity test. Three isolated processes share the production runner. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import './forge-worker-loader.mjs';
const { CONFIG }=await import('../lib/config.ts');
const { runIsolatedQuality,imageReference }=await import('../lib/sandbox/runner.ts');
const { parseGameTestContract }=await import('../lib/runtime/game-contract.ts');
imageReference(process.env.AI_GAME_SANDBOX_IMAGE);
assert.equal(process.platform,'linux');
assert.equal(CONFIG.sandbox.maxConcurrent,2,'Fixture expects two dispatch slots');
const html='<!doctype html><html><body><canvas id="gameCanvas" width="640" height="480"></canvas></body></html>';
const contract=parseGameTestContract({schemaVersion:1,name:'Shared dispatch capacity',seed:27,viewport:{width:800,height:600},scenarios:[{id:'hold',name:'Bounded real Chromium work',actions:[{type:'wait',ms:3000},{type:'wait',ms:3000}],assertions:[{type:'canvas-size',minWidth:640,minHeight:480},{type:'no-errors'}]}]});
if(process.argv[2]==='--worker'){
  const root=process.argv[3];
  const result=await runIsolatedQuality({workspaceRoot:root,html,contract,forceIsolation:true});
  assert.equal(result.isolated,true);assert.equal(result.report.status,'passed');
  console.log(JSON.stringify({event:'real-dispatch-report',reportId:result.report.runId,reportPath:result.reportPath}));
}else{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sandbox-capacity-'));
  const pool=path.join(root,'pool');fs.mkdirSync(pool,{mode:0o700});
  const names=[1,2].map(slot=>'ai-game-'+createHash('sha256').update(pool+':'+slot).digest('hex').slice(0,32));
  const activeNames=()=>execFileSync('docker',['ps','--format','{{.Names}}'],{encoding:'utf8',timeout:5000}).trim().split('\n').filter(name=>names.includes(name));
  const allNames=()=>execFileSync('docker',['ps','-a','--format','{{.Names}}'],{encoding:'utf8',timeout:5000}).trim().split('\n').filter(name=>names.includes(name));
  const children=[];const results=[];
  const filename=path.join(pool,'sandbox-dispatch.sqlite');
  const {DatabaseSync}=process.getBuiltinModule('node:sqlite');
  function counts(){
    if(!fs.existsSync(filename))return null;
    const db=new DatabaseSync(filename,{readOnly:true});
    try{return {slots:db.prepare('SELECT count(*) AS n FROM slots').get().n,waiting:db.prepare('SELECT count(*) AS n FROM waiters').get().n};}
    catch{return null;}finally{db.close();}
  }
  try{
    for(let i=0;i<3;i++){
      const project=path.join(root,'project-'+i);fs.mkdirSync(project);
      const child=spawn(process.execPath,['--experimental-strip-types',fileURLToPath(import.meta.url),'--worker',project],{env:{...process.env,AI_GAME_DURABLE_ROOT:pool,AI_GAME_SANDBOX_MODE:'required'},stdio:['ignore','pipe','inherit']});
      children.push(child);let stdout='';child.stdout.setEncoding('utf8');child.stdout.on('data',s=>{stdout+=s;});
      results.push(once(child,'close').then(([code,signal])=>({code,signal,stdout,project})).catch(error=>({code:null,error:String(error),project})));
    }
    let witnessed=false,peak=0;
    const deadline=Date.now()+45000;
    while(children.some(c=>c.exitCode===null&&!c.signalCode)&&Date.now()<deadline){
      const active=activeNames(),state=counts();peak=Math.max(peak,active.length);
      assert.ok(active.length<=2,'Real Docker capacity exceeded');
      if(state){assert.ok(state.slots<=2);if(active.length===2&&state.slots===2&&state.waiting===1)witnessed=true;}
      await delay(100);
    }
    assert.ok(children.every(c=>c.exitCode!==null||c.signalCode),'Dispatch processes did not finish');
    const completed=await Promise.all(results),reports=new Set();
    for(const result of completed){
      assert.equal(result.code,0,result.stdout);assert.equal(result.signal,null);
      const report=JSON.parse(result.stdout.split('\n').find(line=>line.startsWith('{"event":"real-dispatch-report"')));
      assert.match(report.reportId,/^[a-f0-9-]{36}$/);assert.ok(!reports.has(report.reportId));reports.add(report.reportId);
      assert.equal(JSON.parse(fs.readFileSync(path.join(result.project,report.reportPath),'utf8')).status,'passed');
    }
    assert.equal(witnessed,true,'Never observed two real containers and one queued request');
    assert.equal(peak,2);assert.equal(reports.size,3);assert.deepEqual(counts(),{slots:0,waiting:0});assert.deepEqual(allNames(),[]);
    console.log(JSON.stringify({event:'real-shared-dispatch',requests:3,passed:reports.size,peakContainers:peak,queuedWitnessed:witnessed,orphanContainers:0}));
  }finally{
    for(const child of children)if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL');
    await Promise.allSettled(results);
    // Cleanup after assertions only, and only this synthetic fixture's two names.
    for(const name of allNames()){try{execFileSync('docker',['rm','-f',name],{stdio:'ignore',timeout:10000});}catch{}}
    fs.rmSync(root,{recursive:true,force:true});
  }
}
