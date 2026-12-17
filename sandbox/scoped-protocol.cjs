'use strict';
// Trusted protocol shared by host and isolated worker. Never executes candidate source.
const {createHash}=require('node:crypto');
const SHA=/^[a-f0-9]{64}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const PREFIX='/workspace/reference-games/roguelite/',GEP='/lib/game-environment/gep-v1.mjs';
const ENTRY=PREFIX+'index.html',ORIGIN='http://scoped-game.localhost';
const CHECKS=Object.freeze(['startup','movement','pixels','pause','restart']);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bytesHash=value=>createHash('sha256').update(value).digest('hex');
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const bounded=(value,max)=>Number.isSafeInteger(value)&&value>=0&&value<=max;
const validPath=value=>typeof value==='string'&&/^(?:core\.mjs|browser\.mjs|index\.html|scripts\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.m?js)$/.test(value)&&!/[\r\n]/.test(value);
function validateBuild(build){
  if(!exact(build,['schemaVersion','runId','projectId','releaseSha','image','revision','sourceSha','files','buildSha'])||build.schemaVersion!==1||
    !UUID.test(build.runId)||!UUID.test(build.projectId)||!/^[a-f0-9]{40}$/.test(build.releaseSha)||!/^sha256:[a-f0-9]{64}$/.test(build.image)||
    !bounded(build.revision,24)||!SHA.test(build.sourceSha)||!SHA.test(build.buildSha)||!Array.isArray(build.files)||build.files.length<4||build.files.length>65)throw Error('Invalid scoped build identity');
  let total=0;const paths=new Set(),source=[];
  for(const file of build.files){
    if(!exact(file,['path','text','sha'])||typeof file.path!=='string'||(file.path!==GEP&&(!file.path.startsWith(PREFIX)||!validPath(file.path.slice(PREFIX.length))))||paths.has(file.path.toLowerCase()))throw Error('Invalid scoped build path');
    if(typeof file.text!=='string'||file.text.includes('\0')||Buffer.from(file.text).toString('utf8')!==file.text||Buffer.byteLength(file.text)>262144||bytesHash(file.text)!==file.sha)throw Error('Invalid scoped build file digest');
    paths.add(file.path.toLowerCase());total+=Buffer.byteLength(file.text);
    if(file.path!==GEP)source.push({path:file.path.slice(PREFIX.length),text:file.text});
  }
  if(total>1020000||!paths.has(GEP)||![ENTRY,PREFIX+'core.mjs',PREFIX+'browser.mjs'].every(p=>paths.has(p))||hash(source)!==build.sourceSha)throw Error('Invalid scoped source digest');
  const {buildSha,...payload}=build;if(hash(payload)!==buildSha)throw Error('Invalid scoped build digest');
  return build;
}
function validateReport(report,build,attemptId){
  if(!exact(report,['protocol','attemptId','buildSha','checks','status','screenshots','blockedRequests','pageErrors'])||report.protocol!==1||!UUID.test(attemptId)||report.attemptId!==attemptId||report.buildSha!==build.buildSha||!Array.isArray(report.checks)||report.checks.length!==CHECKS.length||!bounded(report.blockedRequests,1000000)||!bounded(report.pageErrors,1000000)||!Array.isArray(report.screenshots)||report.screenshots.length>2)throw Error('Invalid scoped worker report identity');
  if(report.checks.some((c,i)=>!exact(c,['id','passed'])||c.id!==CHECKS[i]||typeof c.passed!=='boolean'))throw Error('Invalid scoped report checks');
  for(const [i,s] of report.screenshots.entries()){
    if(!exact(s,['id','png','sha'])||s.id!==['before','after'][i]||typeof s.png!=='string'||s.png.length>160000||!SHA.test(s.sha))throw Error('Invalid scoped screenshot report');
    const png=Buffer.from(s.png,'base64');if(png.length<24||png.length>120000||png.toString('base64')!==s.png||png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytesHash(png)!==s.sha)throw Error('Invalid scoped screenshot report digest');
  }
  const passed=report.checks.every(c=>c.passed)&&report.blockedRequests===0&&report.pageErrors===0&&report.screenshots.length===2&&report.screenshots[0].sha!==report.screenshots[1].sha;
  if(report.status!==(passed?'passed':'failed'))throw Error('Inconsistent scoped report status');
  return report;
}
module.exports={PREFIX,GEP,ENTRY,ORIGIN,CHECKS,hash,bytesHash,validPath,validateBuild,validateReport};
