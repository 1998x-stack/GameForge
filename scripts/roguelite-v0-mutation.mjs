/** Trusted synthetic V0 mutation pilot. Never run an external agent candidate here. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const reference=path.join(root,'workspace/reference-games/roguelite/core.mjs');
const oracle=path.join(root,'scripts/roguelite-v0-oracle.mjs');
const hash=s=>createHash('sha256').update(s).digest('hex');
// Predeclared defects and targeted independent check IDs; no outcome-driven selection.
const mutants=[
  ['movement-speed','movement',false,'?2:CONFIG.playerSpeed;','?2:CONFIG.playerSpeed*2;'],
  ['wall-bypass','wall',true,'&&!CONFIG.obstacles.some(o=>overlaps(x,y,r,o))',''],
  ['missing-spawn','spawn',true,'if(state.tick%CONFIG.spawnEvery===1)spawn(state);','if(false)spawn(state);'],
  ['seed-ignored','seed',true,'rng:seed||0x9e3779b9','rng:0x9e3779b9'],
  ['reverse-chase','chase',false,'Math.sign(state.player.x-enemy.x)','Math.sign(enemy.x-state.player.x)'],
  ['score-omitted','attackScore',false,'state.score+=10','state.score+=0'],
  ['enemy-survives-attack','attackRemove',true,"event(state,'kill',enemy.id);return false;","event(state,'kill',enemy.id);return true;"],
  ['attack-cooldown-zero','attackCooldown',true,'state.attackReady=state.tick+CONFIG.attackCooldown','state.attackReady=state.tick'],
  ['damage-disabled','damage',true,'state.player.hp-CONFIG.damage','state.player.hp'],
  ['damage-cooldown-zero','damageCooldown',true,'state.damageReady=state.tick+CONFIG.damageCooldown','state.damageReady=state.tick'],
  ['terminal-unfreeze','terminal',true,'for(let i=0;i<ticks&&!this.#state.terminal;i++)tick(this.#state,action);','if(this.#state.terminal)this.#state.terminal=null;for(let i=0;i<ticks&&!this.#state.terminal;i++)tick(this.#state,action);'],
  ['restart-score-leak','restart',true,'enemies:[],score:0,','enemies:[],score:this.#state?.score??0,'],
  ['event-cursor-stalled','eventSequence',true,'seq:state.nextEvent++','seq:state.nextEvent'],
  ['unknown-snapshot-version','snapshotVersion',true,'&&s.schemaVersion===1&&','&&'],
  ['structured-input-bypass','structuredAction',true,'step(action,ticks=1){validateAction(action);','step(action,ticks=1){'],
  ['snapshot-alias','snapshotIsolation',true,'snapshot(){return clone(this.#state);}','snapshot(){return this.#state;}'],
];
function run(file){
  const compile=spawnSync(process.execPath,['--check',file],{encoding:'utf8',timeout:5000,maxBuffer:1024*1024});
  if(compile.status!==0||compile.error)return {status:'invalid',reason:'compile-or-timeout'};
  const result=spawnSync(process.execPath,[oracle,file],{encoding:'utf8',timeout:5000,maxBuffer:1024*1024});
  if(result.status!==0||result.error)return {status:'invalid',reason:'oracle-process-error'};
  try{
    const {checks}=JSON.parse(result.stdout);assert.ok(Array.isArray(checks)&&checks.length===16);
    assert.equal(new Set(checks.map(c=>c.id)).size,16);
    if(checks.some(c=>c.status==='invalid'))return {status:'invalid',reason:'unexpected-runtime-error',checks};
    return {status:'executed',checks};
  }catch{return {status:'invalid',reason:'invalid-oracle-envelope'};}
}
const source=fs.readFileSync(reference,'utf8'),directory=fs.mkdtempSync(path.join(os.tmpdir(),'roguelite-v0-mutants-'));
try{
  const baseline=run(reference);
  assert.equal(baseline.status,'executed');assert.ok(baseline.checks.every(c=>c.status==='passed'),'Trusted baseline failed');
  const rows=[];
  for(const [id,target,critical,from,to] of mutants){
    assert.equal(source.split(from).length,2,'Mutation anchor must be unique: '+id);
    const changed=source.replace(from,()=>to);assert.notEqual(changed,source);
    const file=path.join(directory,id+'.mjs');fs.writeFileSync(file,changed,{flag:'wx'});
    const result=run(file);
    const targeted=result.checks?.find(c=>c.id===target);
    const status=result.status==='invalid'?'invalid':targeted?.status==='behavior-failed'?'killed':'survived';
    rows.push({id,target,critical,sha256:hash(changed),status,failedChecks:result.checks?.filter(c=>c.status==='behavior-failed').map(c=>c.id)??[],...(result.reason?{reason:result.reason}:{})});
  }
  const valid=rows.filter(r=>r.status!=='invalid').length,killed=rows.filter(r=>r.status==='killed').length;
  const criticalMisses=rows.filter(r=>r.critical&&r.status!=='killed').map(r=>r.id);
  const report={schemaVersion:1,scope:'trusted-synthetic-v0-only',sourceSha256:hash(source),oracleSha256:hash(fs.readFileSync(oracle)),baselineChecks:baseline.checks.length,
    attempted:rows.length,valid,killed,invalid:rows.length-valid,mutationScore:valid?killed/valid:0,criticalMisses,rows};
  console.log(JSON.stringify(report,null,2));
  if(process.argv[2])fs.writeFileSync(path.resolve(process.argv[2]),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  if(valid<10||report.mutationScore<.9||criticalMisses.length||report.invalid)process.exitCode=1;
}finally{fs.rmSync(directory,{recursive:true,force:true});}
