import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createScopedBuild, validateScopedReport } from '../lib/agent-loop/scoped-build.mjs';
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const source=name=>fs.readFileSync(new URL('../workspace/reference-games/roguelite/'+name,import.meta.url),'utf8');
const snapshot=()=>{const files=['browser.mjs','core.mjs','index.html'].map(path=>({path,text:source(path)}));return {files,sha:hash(files),revision:0};};
const identity={runId:randomUUID(),projectId:randomUUID(),releaseSha:'a'.repeat(40),image:'sha256:'+'b'.repeat(64)};
test('trusted build packages exact candidate and GEP without evaluating candidate JavaScript',()=>{
  const input=snapshot();input.files[1].text+='\nthrow new Error("must never execute on host");';input.sha=hash(input.files);
  const a=createScopedBuild(input,identity),b=createScopedBuild(input,identity);
  assert.deepEqual(a,b);assert.equal(a.sourceSha,input.sha);assert.equal(a.files.length,4);assert.equal(a.files.find(f=>f.path.endsWith('/core.mjs')).text,input.files[1].text);
  assert.notEqual(a.buildSha,createScopedBuild(input,{...identity,image:'sha256:'+'c'.repeat(64)}).buildSha);
});
test('reject invalid module syntax, external imports, duplicate paths and tampered snapshots',()=>{
  for(const text of ['export const = 1;', 'import "node:fs";', 'import "https://evil.invalid/x.js";', 'import "./missing.js";']){
    const s=snapshot();s.files[1].text=text;s.sha=hash(s.files);assert.throws(()=>createScopedBuild(s,identity),/syntax|import/i);
  }
  const duplicate=snapshot();duplicate.files.push(duplicate.files[0]);duplicate.sha=hash(duplicate.files);assert.throws(()=>createScopedBuild(duplicate,identity),/path/i);
  const invalid=snapshot();invalid.files[0].text+='\n// tamper';assert.throws(()=>createScopedBuild(invalid,identity),/digest/i);
  assert.throws(()=>createScopedBuild(snapshot(),{...identity,image:'latest'}),/identity/i);
});
test('reject forged or mismatched worker report, missing checks and inconsistent status',()=>{
  const build=createScopedBuild(snapshot(),identity),attemptId=randomUUID();
  const report={protocol:1,attemptId,buildSha:build.buildSha,checks:[{id:'startup',passed:false}],status:'failed',screenshots:[],blockedRequests:0,pageErrors:0};
  assert.throws(()=>validateScopedReport(report,build,attemptId),/report/i);
  assert.throws(()=>validateScopedReport({...report,buildSha:'0'.repeat(64)},build,attemptId),/report/i);
});

test('full report envelope checks ordered observations and screenshot byte identities',()=>{
  const build=createScopedBuild(snapshot(),identity),attemptId=randomUUID();
  // 合成 PNG 字节用于协议测试，不把它们计为实际浏览器截图。
  const png=Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001','hex');
  const image=(id,n)=>{const data=Buffer.concat([png,Buffer.from([n])]);return {id,png:data.toString('base64'),sha:createHash('sha256').update(data).digest('hex')};};
  const report={protocol:1,attemptId,buildSha:build.buildSha,checks:['startup','movement','pixels','pause','restart'].map(id=>({id,passed:true})),status:'passed',screenshots:[image('before',1),image('after',2)],blockedRequests:0,pageErrors:0};
  assert.deepEqual(validateScopedReport(report,build,attemptId),report);
  for(const changed of [{...report,blockedRequests:1},{...report,pageErrors:1},{...report,screenshots:[report.screenshots[0]]},{...report,screenshots:[report.screenshots[0],{...report.screenshots[1],sha:'0'.repeat(64)}]},{...report,checks:[...report.checks].reverse()},{...report,status:'failed'}])assert.throws(()=>validateScopedReport(changed,build,attemptId),/report/i);
});
