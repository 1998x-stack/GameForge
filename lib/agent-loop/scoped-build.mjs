/** Trusted inert package and bounded isolated browser verification; no candidate imports on host. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'acorn';
import protocol from '../../sandbox/scoped-protocol.cjs';
const {PREFIX,GEP,hash,bytesHash,validPath,validateBuild,validateReport}=protocol;

/** 固定虚拟文件树、逐文件摘要、可信 GEP，候选模块只解析语法，不执行。 */
export function createScopedBuild(snapshot,identity){
  if(!Array.isArray(snapshot.files)||snapshot.files.some(f=>!validPath(f.path))||new Set(snapshot.files.map(f=>f.path.toLowerCase())).size!==snapshot.files.length)throw Error('Invalid candidate path');
  const files=snapshot.files.map(f=>({path:PREFIX+f.path,text:f.text,sha:bytesHash(f.text)}));
  const gep=fs.readFileSync(new URL('../game-environment/gep-v1.mjs',import.meta.url),'utf8');
  files.push({path:GEP,text:gep,sha:bytesHash(gep)});
  const payload={schemaVersion:1,runId:identity.runId,projectId:identity.projectId,releaseSha:identity.releaseSha,image:identity.image,revision:snapshot.revision,sourceSha:snapshot.sha,files};
  const build=validateBuild({...payload,buildSha:hash(payload)}),paths=new Set(files.map(f=>f.path));
  for(const file of files.filter(f=>/\.m?js$/.test(f.path))){
    let ast;try{ast=parse(file.text,{ecmaVersion:'latest',sourceType:'module'});}catch{throw Error('Invalid candidate module syntax');}
    for(const node of ast.body){
      if(!['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration'].includes(node.type)||!node.source)continue;
      const specifier=node.source.value;
      if(typeof specifier!=='string'||!/^\.\.?\//.test(specifier)||/[\\?#%]/.test(specifier)||!paths.has(path.posix.resolve(path.posix.dirname(file.path),specifier)))throw Error('Denied candidate module import');
    }
  }
  return build;
}
export const validateScopedReport=validateReport;

/** 使用与原 Forge 共用的真实 Docker adapter；无非隔离 fallback 或 agent 注入执行器。 */
export async function executeScopedBrowser(store,lease,attemptId,{signal}={}){
  const snapshot=store.read(lease),build=createScopedBuild(snapshot,{runId:lease.runId,projectId:lease.projectId,releaseSha:process.env.AI_GAME_RELEASE_SHA,image:process.env.AI_GAME_SANDBOX_IMAGE});
  const result=await dispatchBuild(build,attemptId,signal);
  const current=store.read(lease);
  if(current.revision!==build.revision||current.sha!==build.sourceSha)throw Error('Stale scoped verification');
  return result;
}

// Independent verifier entry. Only fixed, data-only probes enter the container.
export async function observeScopedBuild(snapshot,identity,attemptId,probes){
  const build=createScopedBuild(snapshot,{...identity,releaseSha:process.env.AI_GAME_RELEASE_SHA,image:process.env.AI_GAME_SANDBOX_IMAGE});
  return dispatchBuild(build,attemptId,undefined,probes);
}
async function dispatchBuild(build,attemptId,signal,probes){
  if(typeof attemptId!=='string'||!/^([a-f0-9]{8}-)([a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(attemptId))throw Error('Invalid attempt');
  if(signal?.aborted)throw Error('Scoped verification cancelled');
  if(!process.env.AI_GAME_DURABLE_ROOT)throw Error('Shared sandbox dispatch root required');
  const {sandboxDockerArgs,defaultSandboxAdapter}=await import('../sandbox/runner.ts');
  const name='ai-game-'+attemptId.replace(/-/g,'');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'forge-scoped-build-'));
  try{
    const staging=path.join(root,'input');fs.mkdirSync(staging,{mode:0o755});fs.chmodSync(staging,0o755);
    const job=JSON.stringify({attemptId,build,probes});if(Buffer.byteLength(job)>2200000)throw Error('Scoped job size exceeded');
    fs.writeFileSync(path.join(staging,'job.json'),job,{flag:'wx',mode:0o644});
    const raw=await defaultSandboxAdapter.run([...sandboxDockerArgs(build.image,name,staging),'scoped-browser-v1'],name,signal);
    if(signal?.aborted)throw Error('Scoped verification cancelled');
    if(Buffer.byteLength(raw)>500000)throw Error('Scoped report size exceeded');
    const decoded=JSON.parse(raw);
    const report=validateReport(probes?decoded.report:decoded,build,attemptId);
    const result={build,report,reportSha:hash(report)};
    if(probes){
      const traces=decoded.traces;
      if(!Array.isArray(traces)||traces.length!==probes.length||traces.some((t,i)=>
        !['initial-restore','checkpoint-restore','replay-divergence'].includes(t)&&(
        !Array.isArray(t)||t.length!==probes[i].ticks||t.some(frame=>
          !Array.isArray(frame)||frame.length!==6||!frame.every(Number.isSafeInteger)))))throw Error('Invalid observation traces');
      return {...result,traces,traceSha:hash([attemptId,build.buildSha,probes,traces])};
    }
    return result;
  }finally{fs.rmSync(root,{recursive:true,force:true});}
}


export function runScopedVerification(store,lease,options){
  return store.verify(lease,options);
}
