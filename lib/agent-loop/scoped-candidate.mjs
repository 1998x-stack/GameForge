/** Trusted candidate storage. Agent input is data, never filesystem paths or commands. */
import fs from 'node:fs';
import path from 'node:path';
import { executeScopedBrowser } from './scoped-build.mjs';
import protocol from '../../sandbox/scoped-protocol.cjs';
import { createHash, randomUUID } from 'node:crypto';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
const FILE = /^(?:core\.mjs|browser\.mjs|index\.html|scripts\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.m?js)$/;
const LIMIT = Object.freeze({attempts:5,files:64,fileBytes:262144,totalBytes:1000000,edits:16,revisions:24,read:16000,runMs:3600000});
const digest = text => createHash('sha256').update(text).digest('hex');
const hash = value => digest(JSON.stringify(value));
const validId = value => { if(typeof value!=='string'||!UUID.test(value))throw new Error('Invalid candidate identifier'); };
const validSha = value => { if(typeof value!=='string'||!SHA.test(value))throw new Error('Invalid candidate digest'); };
const bounded = (value,min,max) => { if(!Number.isSafeInteger(value)||value<min||value>max)throw new Error('Candidate numeric bound exceeded'); };
const validPath = value => { if(typeof value!=='string'||!FILE.test(value)||value.includes('\n')||value.includes('\r'))throw new Error('Denied candidate path'); };
function fields(value,required,optional=[]){
  if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||
    required.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>![...required,...optional].includes(k)))throw new Error('Invalid candidate tool fields');
}
function validText(text){
  if(typeof text!=='string'||text.includes('\0')||Buffer.byteLength(text)>LIMIT.fileBytes||Buffer.from(text,'utf8').toString('utf8')!==text)throw new Error('Candidate file size or encoding invalid');
}
function normalizeFiles(files){
  if(!Array.isArray(files)||files.length<1||files.length>LIMIT.files)throw new Error('Candidate file count bound exceeded');
  const paths=new Set();let bytes=0;
  const result=files.map(file=>{
    fields(file,['path','text']);validPath(file.path);validText(file.text);
    // 大小写冲突也拒绝，避免 Windows/macOS 导出时覆盖另一个文件。
    const key=file.path.toLowerCase();if(paths.has(key))throw new Error('Duplicate candidate path');paths.add(key);
    bytes+=Buffer.byteLength(file.text);return {path:file.path,text:file.text};
  });
  if(bytes>LIMIT.totalBytes)throw new Error('Candidate total size exceeded');
  return result.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
function normalizePatch(input){
  fields(input,['baseRevision','baseSha','edits']);bounded(input.baseRevision,0,LIMIT.revisions);validSha(input.baseSha);
  if(!Array.isArray(input.edits)||input.edits.length<1||input.edits.length>LIMIT.edits)throw new Error('Candidate edit count bound exceeded');
  const seen=new Set();let bytes=0;
  const edits=input.edits.map(edit=>{
    fields(edit,['path','beforeSha','text']);validPath(edit.path);validText(edit.text);
    if(edit.beforeSha!==null)validSha(edit.beforeSha);
    const key=edit.path.toLowerCase();if(seen.has(key))throw new Error('Duplicate candidate edit');seen.add(key);
    bytes+=Buffer.byteLength(edit.text);return {path:edit.path,beforeSha:edit.beforeSha,text:edit.text};
  });
  if(bytes>LIMIT.totalBytes)throw new Error('Candidate patch size exceeded');
  return {baseRevision:input.baseRevision,baseSha:input.baseSha,edits};
}
const schema = `
CREATE TABLE candidate_runs(run_id TEXT PRIMARY KEY,project_id TEXT NOT NULL,deadline_at INTEGER NOT NULL,
 policy TEXT NOT NULL,identity_sha TEXT NOT NULL,revision INTEGER NOT NULL,head_sha TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('active','cancelled')),owner TEXT,epoch INTEGER NOT NULL,lease_until INTEGER NOT NULL);
CREATE UNIQUE INDEX candidate_active_project ON candidate_runs(project_id) WHERE status='active';
CREATE TABLE candidate_versions(run_id TEXT NOT NULL REFERENCES candidate_runs(run_id),revision INTEGER NOT NULL,
 sha TEXT NOT NULL,files TEXT NOT NULL,PRIMARY KEY(run_id,revision));
CREATE TABLE candidate_commands(run_id TEXT NOT NULL REFERENCES candidate_runs(run_id),command_id TEXT NOT NULL,
 payload_sha TEXT NOT NULL,receipt TEXT NOT NULL,receipt_sha TEXT NOT NULL,PRIMARY KEY(run_id,command_id));
PRAGMA user_version=1;`;
const within=(root,file)=>file===root||file.startsWith(root+path.sep);
function privateRoot(configured){
  if(typeof configured!=='string'||!path.isAbsolute(configured))throw new Error('Private candidate root required');
  const root=path.resolve(configured),cwd=fs.realpathSync(process.cwd());
  if(within(root,cwd)||within(cwd,root))throw new Error('Private candidate root must be outside the application');
  fs.mkdirSync(root,{recursive:true,mode:0o700});const stat=fs.lstatSync(root);
  if(fs.realpathSync(root)!==root||!stat.isDirectory()||(stat.mode&0o077)||(process.getuid&&stat.uid!==process.getuid()))throw new Error('Unsafe private candidate root');
  return root;
}
function syncDir(directory){const fd=fs.openSync(directory,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}

/**
 * 服务私有 SQLite 保存完整不可变文本版本及提交回执。
 * Agent 永远不持有 store、lease、真实文件路径或数据库句柄；只接收 scopedTools 的有限接口。
 * 此处租约属于候选试验模块，尚非生产 Forge VerifyJobStore 的租约。
 */
export class ScopedCandidateStore {
  #db;#root;
  constructor(root){
    this.#root=privateRoot(root);const file=path.join(this.#root,'scoped-candidates.sqlite');
    try{fs.closeSync(fs.openSync(file,'wx',0o600));}catch(error){if(error.code!=='EEXIST')throw error;}
    for(const name of [file,file+'-wal',file+'-shm']){
      const stat=fs.lstatSync(name,{throwIfNoEntry:false});
      if(stat&&(!stat.isFile()||stat.nlink!==1||(stat.mode&0o077)||(process.getuid&&stat.uid!==process.getuid())))throw new Error('Unsafe private candidate database');
    }
    const DatabaseSync=process.getBuiltinModule?.('node:sqlite')?.DatabaseSync;
    if(!DatabaseSync)throw new Error('Scoped candidate store requires Node 22.16+');
    this.#db=new DatabaseSync(file);
    try{
      this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      this.#tx(()=>{const v=this.#db.prepare('PRAGMA user_version').get().user_version;if(v===0)this.#db.exec(schema);
        if(v<=1)this.#db.exec(`CREATE TABLE candidate_verifications(
          attempt_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, revision INTEGER NOT NULL,
          started_at INTEGER NOT NULL, ended_at INTEGER, evidence TEXT, evidence_sha TEXT,
          FOREIGN KEY(run_id,revision) REFERENCES candidate_versions(run_id,revision)
        );
        CREATE INDEX verification_history ON candidate_verifications(run_id);
        PRAGMA user_version=2;`);
        else if(v!==2)throw new Error('Unsupported candidate schema');});
    }catch(error){this.#db.close();throw error;}
  }
  close(){this.#db.close();}
  #tx(fn){this.#db.exec('BEGIN IMMEDIATE');try{const value=fn();this.#db.exec('COMMIT');return value;}catch(error){this.#db.exec('ROLLBACK');throw error;}}
  #now(){return this.#db.prepare("SELECT CAST(unixepoch('subsec')*1000 AS INTEGER) AS n").get().n;}
  #run(runId,projectId){validId(runId);validId(projectId);const row=this.#db.prepare('SELECT * FROM candidate_runs WHERE run_id=?').get(runId);if(!row||row.project_id!==projectId)throw new Error('Candidate project identity mismatch');return row;}
  #lease(lease){
    validId(lease.owner);bounded(lease.epoch,1,Number.MAX_SAFE_INTEGER);
    const row=this.#run(lease.runId,lease.projectId),now=this.#now();
    if(row.status!=='active'||row.owner!==lease.owner||row.epoch!==lease.epoch||row.lease_until<=now||row.deadline_at<=now)throw new Error('Candidate lease is stale, expired or inactive');
    return row;
  }
  #version(runId,revision,expectedSha){
    const row=this.#db.prepare('SELECT * FROM candidate_versions WHERE run_id=? AND revision=?').get(runId,revision);
    if(!row||row.sha!==expectedSha)throw new Error('Candidate version identity mismatch');
    const files=normalizeFiles(JSON.parse(row.files));if(hash(files)!==row.sha)throw new Error('Candidate version digest mismatch');
    return {revision,sha:row.sha,files};
  }
  #current(row){return this.#version(row.run_id,row.revision,row.head_sha);}
  #policy(row){
    const initial=this.#db.prepare('SELECT sha FROM candidate_versions WHERE run_id=? AND revision=0').get(row.run_id);
    if(!initial)throw new Error('Missing candidate baseline');
    this.#version(row.run_id,0,initial.sha);
    const policy=JSON.parse(row.policy);
    if(!Array.isArray(policy)||policy.length<1||policy.length>LIMIT.files||policy.some(p=>typeof p!=='string'||!FILE.test(p)||p.includes('\n')||p.includes('\r'))||
      hash([row.run_id,row.project_id,row.deadline_at,initial.sha,policy])!==row.identity_sha)throw new Error('Candidate policy digest mismatch');
    return new Set(policy);
  }
  createRun(input){
    fields(input,['runId','projectId','deadlineAt','files','writePaths']);const {runId,projectId,deadlineAt}=input;
    validId(runId);validId(projectId);bounded(deadlineAt,1,Number.MAX_SAFE_INTEGER);
    const files=normalizeFiles(input.files);
    if(!Array.isArray(input.writePaths)||input.writePaths.length<1||input.writePaths.length>LIMIT.files)throw new Error('Invalid candidate write scope');
    for(const p of input.writePaths)validPath(p);
    const policy=[...input.writePaths].sort();if(new Set(policy.map(p=>p.toLowerCase())).size!==policy.length)throw new Error('Duplicate write scope path');
    const sha=hash(files),identity=hash([runId,projectId,deadlineAt,sha,policy]);
    return this.#tx(()=>{
      const prior=this.#db.prepare('SELECT identity_sha FROM candidate_runs WHERE run_id=?').get(runId);
      if(prior){if(prior.identity_sha!==identity)throw new Error('Candidate run identity mismatch');return {runId,projectId,baseSha:sha};}
      const now=this.#now();if(deadlineAt<=now||deadlineAt-now>LIMIT.runMs)throw new Error('Invalid candidate deadline');
      this.#db.prepare("INSERT INTO candidate_runs VALUES(?,?,?,?,?,0,?,'active',NULL,0,0)").run(runId,projectId,deadlineAt,JSON.stringify(policy),identity,sha);
      this.#db.prepare('INSERT INTO candidate_versions VALUES(?,0,?,?)').run(runId,sha,JSON.stringify(files));return {runId,projectId,baseSha:sha};
    });
  }
  claim(runId,projectId,owner,leaseMs){
    validId(owner);bounded(leaseMs,100,30000);return this.#tx(()=>{
      const row=this.#run(runId,projectId),now=this.#now();
      if(row.status!=='active'||row.deadline_at<=now)throw new Error('Inactive candidate run');
      if(row.lease_until>now)throw new Error('Candidate lease already held');
      const epoch=row.epoch+1;this.#db.prepare('UPDATE candidate_runs SET owner=?,epoch=?,lease_until=? WHERE run_id=?').run(owner,epoch,Math.min(now+leaseMs,row.deadline_at),runId);return {runId,projectId,owner,epoch};
    });
  }
  renew(lease,leaseMs){bounded(leaseMs,100,30000);return this.#tx(()=>{const row=this.#lease(lease);this.#db.prepare('UPDATE candidate_runs SET lease_until=? WHERE run_id=?').run(Math.min(this.#now()+leaseMs,row.deadline_at),row.run_id);});}
  cancel(runId,projectId,expectedRevision){bounded(expectedRevision,0,LIMIT.revisions);return this.#tx(()=>{const row=this.#run(runId,projectId);if(row.revision!==expectedRevision)throw new Error('Stale candidate revision');this.#db.prepare("UPDATE candidate_runs SET status='cancelled',owner=NULL,lease_until=0 WHERE run_id=?").run(runId);});}
  read(lease){return this.#tx(()=>{const row=this.#lease(lease),writePaths=[...this.#policy(row)];return {...this.#current(row),deadlineAt:row.deadline_at,writePaths};});}
  // Reserve before Docker dispatch. Interrupted attempts remain visible and
  // consume budget across restarts. No candidate-facing report submission.
  async verify(lease,options={}){
    fields(options,[],['signal']);
    if(options.signal?.aborted)throw Error('Scoped verification cancelled');
    const identity=Object.freeze({...lease}),attemptId=randomUUID();
    const revision=this.#tx(()=>{
      const row=this.#lease(identity);
      this.#policy(row);
      const count=this.#db.prepare('SELECT count(*) AS n FROM candidate_verifications WHERE run_id=?').get(row.run_id);
      if(count.n>=LIMIT.attempts)throw Error('Verification budget exhausted');
      this.#db.prepare('INSERT INTO candidate_verifications(attempt_id,run_id,revision,started_at) VALUES(?,?,?,?)')
        .run(attemptId,row.run_id,row.revision,this.#now());
      return row.revision;
    });
    let result;
    try{
      const remaining=this.read(identity).deadlineAt-this.#now();
      const timeout=AbortSignal.timeout(Math.max(0,remaining));
      const signal=options.signal?AbortSignal.any([timeout,options.signal]):timeout;
      result=await executeScopedBrowser(this,identity,attemptId,{signal});
    }catch(error){
      // A finished attempt without evidence is an execution failure. A missing
      // end time means interruption or ownership loss, never success.
      this.#tx(()=>{
        this.#lease(identity);
        this.#db.prepare('UPDATE candidate_verifications SET ended_at=? WHERE attempt_id=? AND ended_at IS NULL')
          .run(this.#now(),attemptId);
      });
      throw error;
    }
    const evidence=JSON.stringify(result),evidenceSha=digest(evidence);
    return this.#tx(()=>{
      const row=this.#lease(identity);
      if(options.signal?.aborted||revision!==row.revision||result.build.sourceSha!==row.head_sha)
        throw Error('Stale scoped verification');
      const update=this.#db.prepare(`UPDATE candidate_verifications SET ended_at=?, evidence=?, evidence_sha=?
        WHERE attempt_id=? AND run_id=? AND revision=? AND ended_at IS NULL`)
        .run(this.#now(),evidence,evidenceSha,attemptId,row.run_id,revision);
      if(update.changes!==1)throw Error('Verification attempt conflict');
      this.#lease(identity);
      return {...result,evidenceSha};
    });
  }
  verifications(runId,projectId){
    this.#run(runId,projectId);
    return this.#db.prepare(`SELECT attempt_id AS attemptId,revision,started_at AS startedAt,
      ended_at AS endedAt,evidence_sha AS evidenceSha FROM candidate_verifications
      WHERE run_id=? ORDER BY rowid`).all(runId).map(row=>({...row}));
  }
  inspectEvidence(runId,projectId,attemptId,evidenceSha){
    validId(attemptId);validSha(evidenceSha);
    this.#run(runId,projectId);
    const row=this.#db.prepare('SELECT * FROM candidate_verifications WHERE run_id=? AND attempt_id=?').get(runId,attemptId);
    if(!row||!row.ended_at||row.evidence_sha!==evidenceSha||digest(row.evidence)!==evidenceSha)
      throw Error('Verification evidence digest mismatch');
    const {build,report,reportSha}=JSON.parse(row.evidence);
    protocol.validateBuild(build);
    protocol.validateReport(report,build,attemptId);
    if(build.runId!==runId||build.projectId!==projectId||build.revision!==row.revision||hash(report)!==reportSha)
      throw Error('Verification evidence identity mismatch');
    this.#version(runId,row.revision,build.sourceSha);
    return {build,report,reportSha,evidenceSha};
  }
  #receipt(row,commandId,stored){
    const receipt=JSON.parse(stored.receipt);if(hash(receipt)!==stored.receipt_sha||receipt.runId!==row.run_id||receipt.projectId!==row.project_id||receipt.commandId!==commandId||receipt.payloadSha!==stored.payload_sha)throw new Error('Candidate receipt digest mismatch');
    this.#version(row.run_id,receipt.revision,receipt.sha);return {...receipt,receiptSha:stored.receipt_sha};
  }
  receipt(lease,commandId){validId(commandId);return this.#tx(()=>{const row=this.#lease(lease);this.#policy(row);const stored=this.#db.prepare('SELECT * FROM candidate_commands WHERE run_id=? AND command_id=?').get(row.run_id,commandId);if(!stored)throw new Error('Missing candidate receipt');return this.#receipt(row,commandId,stored);});}
  applyPatch(lease,commandId,input,resultSha=null){
    validId(commandId);if(resultSha!==null)validSha(resultSha);const proposal=normalizePatch(input),payloadSha=hash([proposal,resultSha]);
    return this.#tx(()=>{
      const row=this.#lease(lease),allowed=this.#policy(row),prior=this.#db.prepare('SELECT * FROM candidate_commands WHERE run_id=? AND command_id=?').get(row.run_id,commandId);
      if(prior){if(prior.payload_sha!==payloadSha)throw new Error('Candidate command identity mismatch');return this.#receipt(row,commandId,prior);}
      if(row.revision!==proposal.baseRevision||row.head_sha!==proposal.baseSha)throw new Error('Stale candidate revision');
      bounded(row.revision+1,1,LIMIT.revisions);
      const current=this.#current(row),files=new Map(current.files.map(f=>[f.path,f.text]));
      for(const edit of proposal.edits){
        if(!allowed.has(edit.path))throw new Error('Denied candidate write scope');
        const before=files.has(edit.path)?digest(files.get(edit.path)):null;
        if(before!==edit.beforeSha)throw new Error('Candidate file precondition mismatch');
        files.set(edit.path,edit.text);
      }
      const next=normalizeFiles([...files].map(([path,text])=>({path,text}))),sha=hash(next),revision=row.revision+1;
      if(sha===row.head_sha)throw new Error('Candidate patch has no changes');
      const receipt={runId:row.run_id,projectId:row.project_id,commandId,baseRevision:row.revision,baseSha:row.head_sha,revision,sha,resultSha,payloadSha};
      const receiptSha=hash(receipt);
      // 单一事务提交全部文件、版本指针和命令回执；没有逐文件半成功状态。
      this.#db.prepare('INSERT INTO candidate_versions VALUES(?,?,?,?)').run(row.run_id,revision,sha,JSON.stringify(next));
      this.#db.prepare('INSERT INTO candidate_commands VALUES(?,?,?,?,?)').run(row.run_id,commandId,payloadSha,JSON.stringify(receipt),receiptSha);
      this.#db.prepare('UPDATE candidate_runs SET revision=?,head_sha=? WHERE run_id=?').run(revision,sha,row.run_id);
      // 提交前再次检查数据库时钟；长事务越过原租约或截止时间时回滚。
      this.#lease(lease);
      return {...receipt,receiptSha};
    });
  }
  /** 仅可信构建者导出新私有目录；不接受 agent 路径，不更新共享预览。 */
  exportCandidate(lease){
    const snapshot=this.read(lease),directory=fs.mkdtempSync(path.join(this.#root,'candidate-export-'));
    fs.chmodSync(directory,0o700);
    if(snapshot.files.some(file=>file.path.startsWith('scripts/')))fs.mkdirSync(path.join(directory,'scripts'),{mode:0o700});
    for(const file of snapshot.files){
      const target=path.join(directory,file.path),fd=fs.openSync(target,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
      try{fs.writeFileSync(fd,file.text,'utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      if(digest(fs.readFileSync(target))!==digest(file.text))throw new Error('Exported candidate digest mismatch');
    }
    if(fs.existsSync(path.join(directory,'scripts')))syncDir(path.join(directory,'scripts'));
    syncDir(directory);syncDir(this.#root);
    const latest=this.read(lease);if(latest.sha!==snapshot.sha||latest.revision!==snapshot.revision)throw new Error('Stale candidate export');
    return {directory,revision:snapshot.revision,sha:snapshot.sha};
  }
}

/** Tool input is bounded structured data. No arbitrary command, network, build or approval tool. */
export function scopedTools(store,lease){
  const identity=Object.freeze({...lease});
  return (name,args,commandId)=>{
    if(!['list','read','search','apply_patch'].includes(name))throw new Error('Denied candidate capability');
    if(name==='apply_patch')return store.applyPatch(identity,commandId,args);
    const snapshot=store.read(identity);
    if(name==='list'){fields(args,[]);return {revision:snapshot.revision,sha:snapshot.sha,files:snapshot.files.map(f=>({path:f.path,sha:digest(f.text),bytes:Buffer.byteLength(f.text)}))};}
    if(name==='read'){
      fields(args,['path'],['offset','limit']);validPath(args.path);const file=snapshot.files.find(f=>f.path===args.path);
      if(!file)throw new Error('Denied candidate path');const offset=args.offset??0,limit=args.limit??LIMIT.read;
      bounded(offset,0,file.text.length);bounded(limit,1,LIMIT.read);
      return {path:file.path,sha:digest(file.text),offset,text:file.text.slice(offset,offset+limit),nextOffset:offset+limit<file.text.length?offset+limit:null};
    }
    fields(args,['query']);if(typeof args.query!=='string'||args.query.length<1||args.query.length>128||args.query.includes('\n'))throw new Error('Candidate search query bound exceeded');
    const hits=[];for(const file of snapshot.files){let offset=0;while(hits.length<20){const index=file.text.indexOf(args.query,offset);if(index<0)break;hits.push({path:file.path,offset:index,excerpt:file.text.slice(Math.max(0,index-40),index+160)});offset=index+args.query.length;}if(hits.length===20)break;}
    return {hits};
  };
}

/** Reconcile an already recorded model result; never sends or retries a provider request. */
export function applyRecordedPatch(store,lease,ledger,operation,decode=value=>value){
  if(operation.runId!==lease.runId)throw new Error('Model candidate run identity mismatch');
  const candidate=store.read(lease),model=ledger.status(operation.runId);
  if(model.projectId!==lease.projectId||model.deadlineAt!==candidate.deadlineAt)throw new Error('Model candidate project or deadline mismatch');
  const recovered=ledger.recover(operation);
  if(recovered.action==='applied'){
    const receipt=store.receipt(lease,operation.operationId);
    if(receipt.resultSha!==recovered.resultSha||receipt.receiptSha!==recovered.applicationSha)throw new Error('Model candidate receipt identity mismatch');
    return receipt;
  }
  if(recovered.action!=='reuse')throw new Error('Model result is not reusable');
  let proposal;try{proposal=decode(JSON.parse(recovered.output));}catch{throw new Error('Invalid recorded candidate patch JSON');}
  const receipt=store.applyPatch(lease,operation.operationId,proposal,recovered.resultSha);
  // 跨库提交后若崩溃，以同一 operationId 重放已存在的候选回执，再登记账本。
  store.receipt(lease,operation.operationId);
  ledger.acknowledge({...operation,resultSha:recovered.resultSha,applicationSha:receipt.receiptSha});
  return receipt;
}
