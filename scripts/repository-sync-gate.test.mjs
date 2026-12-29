import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const gate=fileURLToPath(new URL('./repository-sync-gate.mjs',import.meta.url));
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'forge-sync-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>{const result=spawnSync('git',args,{cwd:root,encoding:'utf8'});assert.equal(result.status,0,result.stderr);return result.stdout.trim();};
  git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.invalid');
  fs.writeFileSync(path.join(root,'.gitignore'),'ignored/\n');
  fs.writeFileSync(path.join(root,'source.txt'),'trusted\n');
  git('add','.');git('commit','-qm','fixture');
  const tree=git('rev-parse','HEAD^{tree}');
  return {root,git,tree,run:(expected=tree)=>spawnSync(process.execPath,[gate,expected],{cwd:root,encoding:'utf8',timeout:10000})};
}
test('exact tree passes; ignored runtime files are outside the committed source tree',t=>{
  const f=fixture(t);fs.mkdirSync(path.join(f.root,'ignored'));fs.writeFileSync(path.join(f.root,'ignored','runtime'),'not source');
  const result=f.run();assert.equal(result.status,0,result.stderr);const report=JSON.parse(result.stdout);
  assert.equal(report.expectedTree,f.tree);assert.equal(report.actualTree,f.tree);assert.equal(report.files,2);assert.equal(report.passed,true);
});
test('tracked changes, deleted paths, new paths and executable mode changes fail without touching the index',t=>{
  const f=fixture(t),index=path.join(f.root,'.git','index'),originalIndex=fs.readFileSync(index);
  const file=path.join(f.root,'source.txt');
  for(const mutate of [()=>fs.writeFileSync(file,'different\n'),()=>fs.rmSync(file),()=>{fs.writeFileSync(file,'trusted\n');fs.writeFileSync(path.join(f.root,'untracked.txt'),'unexpected');},()=>{fs.rmSync(path.join(f.root,'untracked.txt'));fs.chmodSync(file,0o755);}]){
    mutate();const result=f.run();assert.equal(result.status,1,result.stderr);assert.equal(JSON.parse(result.stdout).passed,false);assert.deepEqual(fs.readFileSync(index),originalIndex);
  }
});
test('reject invalid expectations and staged changes do not conceal a changed working tree',t=>{
  const f=fixture(t);assert.notEqual(f.run('HEAD').status,0);
  fs.writeFileSync(path.join(f.root,'source.txt'),'staged change\n');f.git('add','source.txt');
  const staged=fs.readFileSync(path.join(f.root,'.git','index'));
  assert.equal(f.run().status,1);assert.deepEqual(fs.readFileSync(path.join(f.root,'.git','index')),staged);
});
