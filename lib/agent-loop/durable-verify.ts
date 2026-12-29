/** Trusted verify-only execution. Private snapshots and artifacts; no model calls. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { CONFIG } from '@/lib/config';
import { validateWorkspacePath } from '@/lib/security/validation';
import { buildGame } from '@/lib/build/packager';
import { readBuildDownload } from '@/lib/build/artifacts';
import { imageReference, runIsolatedQuality } from '@/lib/sandbox/runner';
import type { QualityReport } from '@/lib/runtime/quality-evaluator';
import { loadDesign } from './versions';
import type { LoopState, LoopPhase, RunSummary } from './state';
import { VerifyJobStore } from './durable-job-store.mjs';

const sha = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const within = (base: string, value: string) => value === base || value.startsWith(base + path.sep);
const protocol = 'forge-verify-v1';
function releaseReference() {
  const release=process.env.AI_GAME_RELEASE_SHA;
  if (!release || !/^[a-f0-9]{40}$/.test(release)) throw new Error('Set the immutable AI_GAME_RELEASE_SHA');
  return release;
}
type Entry = { name: string; bytes: number; sha256: string };
type InputFile = Entry & { content: Buffer };
interface Manifest {
  protocol: string; projectId: string; image: string; release: string; sourceSha: string;
  contractSha: string; seed: number; entries: Entry[];
}
export interface DurableRun {
  runId: string; projectId: string; phase: string; revision: number;
  createdAt: number; deadlineAt: number; inputSha: string; modelCalls: number;
  contractSha: string | null; buildId: string | null; htmlSha: string | null; artifactSha: string | null;
  reportId: string | null; reportSha: string | null; reportStatus: string | null;
}
export interface DurableLease extends DurableRun {
  jobId: string; owner: string; epoch: number; attempt: number;
  leaseUntil: number; step: 'planning' | 'building' | 'testing' | 'reviewing';
}
const checkId = (id: string) => { if (!uuid.test(id)) throw new Error('Invalid durable identifier'); return id; };
const checkDigest = (id: string) => { if (!digest.test(id)) throw new Error('Invalid durable digest'); return id; };

/** Explicit service-private volume, never inside a candidate or a static tree. */
export function privateVerifyRoot(): string {
  const configured = process.env.AI_GAME_DURABLE_ROOT;
  if (!configured || !path.isAbsolute(configured)) throw new Error('Set an absolute AI_GAME_DURABLE_ROOT');
  const root = path.resolve(configured), cwd = path.resolve(process.cwd());
  if (within(root,cwd) || within(cwd,root)) {
    throw new Error('Durable directory must be service-private');
  }
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  if (fs.realpathSync(root)!==root || !fs.lstatSync(root).isDirectory() || (fs.statSync(root).mode & 0o077)) throw new Error('Unsafe durable directory');
  return root;
}
export function openVerifyStore(root = privateVerifyRoot()) {
  return new VerifyJobStore(path.join(root,'queue.sqlite'), {maxConcurrent:CONFIG.sandbox.maxConcurrent,
    maxPending:CONFIG.sandbox.maxConcurrent+CONFIG.sandbox.maxQueued});
}
function safePath(root: string, relative: string) { return validateWorkspacePath(relative,root,true); }
function mkdir(root: string, relative: string) {
  const dir=safePath(root,relative);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  return dir;
}
function syncFile(file: string) {
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function syncTree(dir: string) {
  for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
    const file=path.join(dir,entry.name);
    if (entry.isDirectory()) syncTree(file);
    else if (entry.isFile()) syncFile(file);
    else throw new Error('Invalid artifact entry');
  }
  syncFile(dir);
}
function readBounded(root: string, name: string, limit: number): Buffer {
  const fd=fs.openSync(safePath(root,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const before=fs.fstatSync(fd);
    if (!before.isFile() || before.size>limit) throw new Error('Invalid durable input');
    const content=fs.readFileSync(fd), after=fs.fstatSync(fd);
    if (content.length!==before.size || before.size!==after.size || before.mtimeMs!==after.mtimeMs) throw new Error('Input changed during snapshot');
    return content;
  } finally { fs.closeSync(fd); }
}
function capture(root: string): InputFile[] {
  const files: InputFile[]=[];
  let total=0, assets=0;
  const add=(name:string,limit:number) => {
    const content=readBounded(root,name,limit);
    total+=content.length;
    if (name.startsWith('assets/')) assets+=content.length;
    if (files.length>=CONFIG.forge.durable.maxInputFiles || total>CONFIG.build.maxHtmlBytes || assets>CONFIG.build.maxTotalAssetBytes) throw new Error('Durable input budget exceeded');
    files.push({name,bytes:content.length,sha256:sha(content),content});
  };
  add('game.design.json',CONFIG.forge.maxDesignBytes);
  for (const folder of ['scripts','assets']) {
    const dir=safePath(root,folder);
    if (!fs.existsSync(dir) && folder==='assets') continue;
    for (const name of fs.readdirSync(dir).sort()) {
      if (folder==='scripts' && !name.endsWith('.js')) continue;
      const relative=folder+'/'+name;
      const stat=fs.lstatSync(safePath(root,relative));
      if (folder==='assets' && stat.isDirectory()) continue;
      add(relative,folder==='scripts'?CONFIG.build.maxScriptBytes:CONFIG.build.maxAssetBytes);
    }
  }
  if (!files.some(file=>file.name==='scripts/game.js'&&file.bytes>0)) throw new Error('Saved game.js required');
  return files;
}
const entries=(files:InputFile[]):Entry[] => files.map(({name,bytes,sha256})=>({name,bytes,sha256}));
function writeInputs(root:string,files:InputFile[]) {
  for (const name of ['scripts','assets','output']) fs.mkdirSync(path.join(root,name),{mode:0o700});
  for (const file of files) fs.writeFileSync(safePath(root,file.name),file.content,{flag:'wx',mode:0o600});
}
function snapshotPath(root:string,projectId:string,inputSha:string) {return safePath(root,'inputs/'+checkId(projectId)+'/'+checkDigest(inputSha));}
function manifestAt(root:string,projectId:string,inputSha:string):Manifest {
  const source=snapshotPath(root,projectId,inputSha);
  const raw=readBounded(source,'manifest.json',256000);
  if (sha(raw)!==inputSha) throw new Error('Snapshot manifest digest mismatch');
  const manifest=JSON.parse(raw.toString('utf8')) as Manifest;
  if (manifest.protocol!==protocol || manifest.projectId!==projectId || !digest.test(manifest.sourceSha) || !digest.test(manifest.contractSha)) throw new Error('Invalid snapshot manifest');
  return manifest;
}
function checkedSnapshot(root:string,projectId:string,inputSha:string) {
  const manifest=manifestAt(root,projectId,inputSha);
  if (imageReference(process.env.AI_GAME_SANDBOX_IMAGE)!==manifest.image || releaseReference()!==manifest.release) throw new Error('Worker image or release changed');
  const source=snapshotPath(root,projectId,inputSha), files=capture(source);
  if (JSON.stringify(entries(files))!==JSON.stringify(manifest.entries)) throw new Error('Snapshot input digest mismatch');
  const {contract}=loadDesign(source);
  if (sha(JSON.stringify(contract))!==manifest.contractSha || contract.seed!==manifest.seed) throw new Error('Snapshot contract changed');
  return {manifest,files,contract};
}
function checkLiveInputs(workspace:string,manifest:Manifest) {
  if (JSON.stringify(entries(capture(workspace)))!==JSON.stringify(manifest.entries)) throw new Error('Live input changed');
}
/** Freeze exactly the current packager inputs before enqueueing. Unreferenced snapshots stay private. */
export function freezeVerifyInputs(root:string,projectId:string,workspace:string) {
  checkId(projectId);
  const files=capture(workspace);
  const parent=mkdir(root,'inputs/'+projectId);
  const stage=fs.mkdtempSync(path.join(parent,'.stage-'));
  try {
    writeInputs(stage,files);
    const {contract}=loadDesign(stage);
    const manifest:Manifest={protocol,projectId,image:imageReference(process.env.AI_GAME_SANDBOX_IMAGE),release:releaseReference(),
      sourceSha:files.find(file=>file.name==='scripts/game.js')!.sha256,
      contractSha:sha(JSON.stringify(contract)),seed:contract.seed,entries:entries(files)};
    checkLiveInputs(workspace,manifest);
    const raw=JSON.stringify(manifest), inputSha=sha(raw);
    fs.writeFileSync(path.join(stage,'manifest.json'),raw,{flag:'wx',mode:0o600});
    syncTree(stage);
    const destination=snapshotPath(root,projectId,inputSha);
    try { fs.renameSync(stage,destination); syncFile(parent); }
    catch (error) { if (!fs.existsSync(destination)) throw error; }
    checkedSnapshot(root,projectId,inputSha);
    return {inputSha,manifest};
  } finally { fs.rmSync(stage,{recursive:true,force:true}); }
}
export function enqueueDurableVerify(projectId:string,workspace:string,commandId:string,expectedRunId:string|null,expectedRevision:number|null) {
  const root=privateVerifyRoot();
  const store=openVerifyStore(root);
  try {
    if (store.controlStatus().paused) throw new Error('Durable Verify queue is paused');
    const {inputSha}=freezeVerifyInputs(root,projectId,workspace);
    return store.createVerify({projectId,commandId,inputSha,durationMs:300000,expectedRunId,expectedRevision});
  }
  finally { store.close(); }
}
function buildRoot(root:string,run:DurableRun) {
  return safePath(root,'builds/'+checkId(run.projectId)+'/'+checkId(run.runId)+'/'+checkId(run.buildId||''));
}
/** Bind the exact exported bytes, not a checksum stored beside mutable bytes. */
function artifactIdentity(root:string,buildId:string,html=readBuildDownload(root,buildId,'html')) {
  const zip=readBuildDownload(root,buildId,'zip');
  const prefix='output/builds/'+checkId(buildId)+'/';
  const files:[string,Buffer][]=[['index.html',html.content],['game.zip',zip.content],
    ['manifest.json',readBounded(root,prefix+'manifest.json',64000)],
    ['game.zip.sha256',readBounded(root,prefix+'game.zip.sha256',128)]];
  const artifactSha=sha(JSON.stringify({schemaVersion:1,buildId,entries:files.map(([name,content])=>({name,bytes:content.length,sha256:sha(content)}))}));
  return {html,zip,artifactSha};
}
function checkedBuild(root:string,run:DurableRun,allowHistoricalHtml=false) {
  const location=buildRoot(root,run),html=readBuildDownload(location,run.buildId!,'html');
  if (sha(html.content)!==run.htmlSha) throw new Error('Candidate HTML digest mismatch');
  if (!run.artifactSha) {
    // A v2 archive retains its independently anchored HTML, not a trusted ZIP.
    if (!allowHistoricalHtml) throw new Error('Candidate lacks trusted artifact digest; verify again');
    return {html,zip:null};
  }
  const artifact=artifactIdentity(location,run.buildId!,html);
  if (artifact.artifactSha!==run.artifactSha) throw new Error('Candidate artifact digest mismatch');
  return artifact;
}
function reportRelative(run:DurableRun) {return 'reports/'+checkId(run.projectId)+'/'+checkId(run.runId)+'/'+checkId(run.reportId||'')+'.json';}
function checkedReport(root:string,run:DurableRun):QualityReport {
  const raw=readBounded(root,reportRelative(run),CONFIG.forge.maxReportBytes);
  if (sha(raw)!==run.reportSha) throw new Error('Report digest mismatch');
  const report=JSON.parse(raw.toString('utf8')) as QualityReport;
  if (report.runId!==run.reportId || report.gameSha256!==run.htmlSha || report.contractSha256!==run.contractSha || report.status!==run.reportStatus) throw new Error('Report identity mismatch');
  return report;
}
function attemptRoot(root:string,lease:DurableLease) {
  const parent=mkdir(root,'attempts/'+checkId(lease.runId));
  return fs.mkdtempSync(path.join(parent,lease.step+'-'+lease.epoch+'-'));
}
export function completionIdentity(lease:DurableLease) {
  return {jobId:lease.jobId,owner:lease.owner,epoch:lease.epoch,expectedRevision:lease.revision,inputSha:lease.inputSha};
}
/** The worker never writes to editable project files, shared preview, or accepted pointers. */
export async function executeVerifyJob(root:string,store:VerifyJobStore,lease:DurableLease,signal:AbortSignal,workspace:string) {
  const identity=completionIdentity(lease);
  const {manifest,files,contract}=checkedSnapshot(root,lease.projectId,lease.inputSha);
  checkLiveInputs(workspace,manifest);
  if (signal.aborted) throw new Error('Worker interrupted');
  let result:Record<string,unknown>={};
  switch(lease.step) {
    case 'planning': result={contractSha:manifest.contractSha}; break;
    case 'building': {
      const stage=attemptRoot(root,lease);
      writeInputs(stage,files);
      const build=buildGame(stage);
      if (!build.success || !build.buildId) throw new Error('Candidate build failed');
      const htmlSha=sha(build.html);
      const artifact=artifactIdentity(stage,build.buildId);
      if (sha(artifact.html.content)!==htmlSha) throw new Error('Candidate build digest mismatch');
      syncTree(stage);
      const parent=mkdir(root,'builds/'+lease.projectId+'/'+lease.runId);
      fs.renameSync(stage,path.join(parent,checkId(build.buildId))); syncFile(parent);
      result={buildId:build.buildId,htmlSha,artifactSha:artifact.artifactSha}; break;
    }
    case 'testing': {
      if (lease.contractSha!==manifest.contractSha) throw new Error('Contract identity mismatch');
      const html=checkedBuild(root,lease).html.content.toString('utf8'), stage=attemptRoot(root,lease);
      const {report}=await runIsolatedQuality({workspaceRoot:stage,html,contract,signal,forceIsolation:true});
      if (report.gameSha256!==lease.htmlSha || report.contractSha256!==lease.contractSha) throw new Error('Worker evidence mismatch');
      const raw=JSON.stringify(report,null,2), reportSha=sha(raw);
      if (Buffer.byteLength(raw)>CONFIG.forge.maxReportBytes) throw new Error('Report exceeds budget');
      const parent=mkdir(root,'reports/'+lease.projectId+'/'+lease.runId);
      const file=path.join(parent,checkId(report.runId)+'.json');
      fs.writeFileSync(file,raw,{flag:'wx',mode:0o600}); syncFile(file); syncFile(parent);
      result={reportId:report.runId,reportSha,reportStatus:report.status}; break;
    }
    case 'reviewing': checkedBuild(root,lease); checkedReport(root,lease); break;
    default: throw new Error('Unsupported verify job');
  }
  if (signal.aborted) throw new Error('Worker interrupted');
  checkLiveInputs(workspace,manifest);
  return store.complete({...identity,...result});
}
export function durableVerifyEnabled() { return process.env.AI_GAME_DURABLE_VERIFY==='1'; }
export function durableQueuePaused() {
  if (!process.env.AI_GAME_DURABLE_ROOT) return false;
  const store=openVerifyStore();
  try {return store.controlStatus().paused;}
  finally {store.close();}
}
export function durableMetadata(projectId:string) {
  if (!process.env.AI_GAME_DURABLE_ROOT) return null;
  const store=openVerifyStore();
  try {
    const run=store.latestRun(projectId) as DurableRun|null;
    if (!run) return null;
    return {run,accepted:store.acceptedRun(projectId) as DurableRun|null};
  } finally {store.close();}
}
export function durableOwnsWorkspace(workspace:string) {
  return Boolean(durableMetadata(path.basename(workspace)));
}
const activeSteps=new Set(['planning','building','testing','reviewing']);
function summary(run:DurableRun):RunSummary {
  return {id:run.runId,phase:run.phase as LoopPhase,goal:'Verify current saved game',
    createdAt:new Date(run.createdAt).toISOString(),buildId:run.buildId??undefined,
    tests:run.reportId&&run.buildId?[{reportId:run.reportId,buildId:run.buildId,status:run.reportStatus||'incomplete'}]:[]};
}
export function readDurableProject(projectId:string) {
  if (!process.env.AI_GAME_DURABLE_ROOT) return null;
  const root=privateVerifyRoot(), store=openVerifyStore(root);
  try {
    const run=store.latestRun(projectId) as DurableRun|null;
    if (!run) return null;
    const manifest=manifestAt(root,projectId,run.inputSha);
    const report=run.reportId?checkedReport(root,run):null;
    const events=store.events(run.runId) as {at:number;kind:string;detail:unknown}[];
    const state:LoopState & {durable:true;revision:number}={
      ...summary(run),acceptedBuildId:store.acceptedRun(projectId)?.buildId ?? undefined,schemaVersion:1,durable:true,revision:run.revision,verifyOnly:true,
      deadlineAt:new Date(run.deadlineAt).toISOString(),attempt:0,maxAttempts:1,modelCalls:0,maxModelCalls:0,
      tokensUsed:0,tokenBudget:20000,baselineSha:manifest.sourceSha,activeSha:manifest.sourceSha,
      inputsSha:run.inputSha,htmlSha:run.htmlSha??undefined,contractSha:run.contractSha??undefined,
      reportId:run.reportId??undefined,reportSha:run.reportSha??undefined,
      lastFailure:run.phase==='needs-human'?'Verification stopped. Inspect immutable evidence or verify again.':undefined,
      events:events.slice(-40).map(event=>({at:new Date(event.at).toISOString(),phase:run.phase as LoopPhase,
        detail:(event.kind+' '+JSON.stringify(event.detail)).slice(0,240)})),
    };
    const history=(store.runsForProject(projectId,CONFIG.forge.historyLimit+1) as DurableRun[]).filter(item=>item.runId!==run.runId).map(summary);
    return {state,running:activeSteps.has(run.phase),report,history};
  } finally {store.close();}
}
export function durableReport(projectId:string,reportId:string) {
  if (!process.env.AI_GAME_DURABLE_ROOT) return null;
  const root=privateVerifyRoot(),store=openVerifyStore(root);
  try {const run=store.runForReport(projectId,reportId) as DurableRun|null;return run?checkedReport(root,run):null;}
  finally {store.close();}
}
export function durableBuildDownload(projectId:string,buildId:string,format:'html'|'zip') {
  if (!process.env.AI_GAME_DURABLE_ROOT) return null;
  const root=privateVerifyRoot(),store=openVerifyStore(root);
  try {
    const run=store.runForBuild(projectId,buildId) as DurableRun|null;
    if (!run) return null;
    const artifact=checkedBuild(root,run,format==='html');
    if (format==='zip'&&!artifact.zip) throw new Error('Historical ZIP lacks trusted artifact digest');
    return format==='html'?artifact.html:artifact.zip;
  } finally {store.close();}
}
export function visibleDurableBuild(projectId: string) {
  const data=durableMetadata(projectId);
  if (!data) return null;
  return ['awaiting-approval', 'accepted'].includes(data.run.phase) ? data.run : data.accepted;
}
export function durablePreview(projectId:string) {
  const visible = visibleDurableBuild(projectId);
  return visible?checkedBuild(privateVerifyRoot(),visible,visible.phase==='accepted').html.content.toString('utf8'):null;
}
export function approveDurableVerify(projectId:string,workspace:string,input:{commandId:string;runId:string;expectedRevision:number;candidateBuildId:string;reportId:string;reviewed:boolean}) {
  const root=privateVerifyRoot(),store=openVerifyStore(root);
  try {
    const run=store.getRun(input.runId) as DurableRun|null;
    if (!run || run.projectId!==projectId || input.candidateBuildId!==run.buildId || input.reportId!==run.reportId || !run.htmlSha || !run.reportSha) throw new Error('Candidate identity changed');
    if (run.phase!=='accepted') {
      const {manifest}=checkedSnapshot(root,projectId,run.inputSha);
      checkLiveInputs(workspace,manifest); checkedBuild(root,run); checkedReport(root,run);
    }
    return store.approve({projectId,commandId:input.commandId,runId:run.runId,expectedRevision:input.expectedRevision,
      buildId:input.candidateBuildId,reportId:input.reportId,inputSha:run.inputSha,htmlSha:run.htmlSha,artifactSha:run.artifactSha,reportSha:run.reportSha,reviewed:input.reviewed});
  } finally {store.close();}
}
export function cancelDurableVerify(projectId:string,input:{commandId:string;runId:string;expectedRevision:number}) {
  const store=openVerifyStore();
  try {return store.cancel({projectId,commandId:input.commandId,runId:input.runId,expectedRevision:input.expectedRevision});}
  finally {store.close();}
}
