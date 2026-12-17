/** Trusted inert package and bounded isolated browser verification; no candidate imports on host. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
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
export async function runScopedVerification(store,lease,{signal}={}){
  if(signal?.aborted)throw Error('Scoped verification cancelled');
  if(!process.env.AI_GAME_DURABLE_ROOT)throw Error('Shared sandbox dispatch root required');
  const snapshot=store.read(lease),build=createScopedBuild(snapshot,{runId:lease.runId,projectId:lease.projectId,releaseSha:process.env.AI_GAME_RELEASE_SHA,image:process.env.AI_GAME_SANDBOX_IMAGE});
  const {sandboxDockerArgs,defaultSandboxAdapter}=await import('../sandbox/runner.ts');
  const attemptId=randomUUID(),name='ai-game-'+attemptId.replace(/-/g,'');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'forge-scoped-build-'));
  try{
    const staging=path.join(root,'input');fs.mkdirSync(staging,{mode:0o755});fs.chmodSync(staging,0o755);
    const job=JSON.stringify({attemptId,build});if(Buffer.byteLength(job)>2200000)throw Error('Scoped job size exceeded');
    fs.writeFileSync(path.join(staging,'job.json'),job,{flag:'wx',mode:0o644});
    const raw=await defaultSandboxAdapter.run([...sandboxDockerArgs(build.image,name,staging),'scoped-browser-v1'],name,signal);
    if(signal?.aborted)throw Error('Scoped verification cancelled');
    if(Buffer.byteLength(raw)>500000)throw Error('Scoped report size exceeded');
    const report=validateReport(JSON.parse(raw),build,attemptId),current=store.read(lease);
    if(current.revision!==build.revision||current.sha!==build.sourceSha)throw Error('Stale scoped verification');
    // 返回精确报告与制品；生产持久化证据和审批指针由后续可信命令层负责。
    return {build,report,reportSha:hash(report)};
  }finally{fs.rmSync(root,{recursive:true,force:true});}
}
