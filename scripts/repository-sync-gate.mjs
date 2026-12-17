/** Verify a local source snapshot against an independently obtained remote Git tree. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA=/^[a-f0-9]{40}$/;
const gitEnv={...process.env};
// 不继承可能将操作重定向到其他仓库或用户暂存区的环境变量。
for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_COMMON_DIR','GIT_PREFIX']) delete gitEnv[key];
function git(cwd,args,env=gitEnv){
  const result=spawnSync('git',['-c','core.filemode=true','-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','core.autocrlf=false',...args],{cwd,env,maxBuffer:32*1024*1024,timeout:120000});
  if(result.status!==0||result.error)throw new Error('Git source verification failed: '+args[0]);
  return result.stdout;
}
function readTree(root,tree,env){
  return git(root,['ls-tree','-rz',tree],env).toString('utf8').split('\0').filter(Boolean).map(entry=>{
    const tab=entry.indexOf('\t');
    const [mode,type,sha]=entry.slice(0,tab).split(' ');
    const relative=entry.slice(tab+1);
    if(tab<0||type!=='blob'||!['100644','100755','120000'].includes(mode)||!SHA.test(sha))throw new Error('Unsupported tracked object');
    if(!relative||path.isAbsolute(relative)||relative.split('/').some(part=>!part||part==='.'||part==='..'))throw new Error('Unsafe tracked path');
    return {mode,sha,relative};
  });
}
function verifyBytes(root,entries){
  let mismatches=0;
  for(const {mode,sha,relative} of entries){
    const file=path.join(root,relative),stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat){mismatches++;continue;}
    const symlink=mode==='120000';
    if(symlink?!stat.isSymbolicLink():!stat.isFile()||Boolean(stat.mode&0o100)!==(mode==='100755')){mismatches++;continue;}
    const content=symlink?fs.readlinkSync(file,{encoding:'buffer'}):fs.readFileSync(file);
    const digest=createHash('sha1').update('blob '+content.length+'\0').update(content).digest('hex');
    if(digest!==sha)mismatches++;
  }
  return mismatches;
}
/** The expected tree is trusted only when acquired separately from the remote commit. */
export function verifyRepositoryTree(expectedTree,cwd=process.cwd()){
  if(typeof expectedTree!=='string'||!SHA.test(expectedTree))throw new Error('Expected an immutable 40-character Git tree SHA');
  const root=git(cwd,['rev-parse','--show-toplevel']).toString('utf8').trim();
  const objects=git(root,['rev-parse','--path-format=absolute','--git-path','objects']).toString('utf8').trim();
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'forge-source-check-'));
  try{
    // 临时对象库和暂存区均独立，避免修改开发者的索引或在仓库中保留临时文件对象。
    const isolatedObjects=path.join(temporary,'objects');fs.mkdirSync(isolatedObjects,{mode:0o700});
    const env={...gitEnv,GIT_INDEX_FILE:path.join(temporary,'index'),GIT_OBJECT_DIRECTORY:isolatedObjects,GIT_ALTERNATE_OBJECT_DIRECTORIES:objects};
    git(root,['read-tree','HEAD'],env);
    git(root,['add','-A','--','.'],env);
    const actualTree=git(root,['write-tree'],env).toString('utf8').trim();
    const entries=readTree(root,actualTree,env);
    // Git clean filters may normalize bytes. A matching tree alone is insufficient
    // when the actual working copy contains different raw data.
    const rawMismatches=verifyBytes(root,entries);
    return {schemaVersion:1,expectedTree,actualTree,files:entries.length,rawMismatches,passed:actualTree===expectedTree&&rawMismatches===0};
  }finally{fs.rmSync(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    if(process.argv.length!==3)throw new Error('Usage: node scripts/repository-sync-gate.mjs <expected-tree-sha>');
    const report=verifyRepositoryTree(process.argv[2]);console.log(JSON.stringify(report));
    if(!report.passed)process.exitCode=1;
  }catch(error){console.error(error.message);process.exitCode=2;}
}
