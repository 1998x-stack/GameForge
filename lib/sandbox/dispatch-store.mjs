/** Single-host admission and container-slot ownership. SQLite is never agent-visible. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const validTicket = ticket => { if (typeof ticket !== 'string' || !UUID.test(ticket)) throw new Error('Invalid dispatch ticket'); };
const bound = (value,min,max) => { if (!Number.isSafeInteger(value)||value<min||value>max) throw new Error('Invalid sandbox capacity'); };
const bootId = () => fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();
function processStart(pid) {
  try {
    const stat=fs.readFileSync('/proc/'+pid+'/stat','utf8');
    const fields=stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/);
    if (['Z','X'].includes(fields[0])) return null;
    if (!/^\d+$/.test(fields[19]??'')) throw new Error('Invalid process identity');
    return fields[19];
  } catch(error) { if (error.code==='ENOENT'||error.code==='ESRCH') return null; throw error; }
}
const within=(base,value)=>value===base||value.startsWith(base+path.sep);
export function sandboxDispatchRoot(configured) {
  if (process.platform!=='linux'||typeof configured!=='string'||!path.isAbsolute(configured)) throw new Error('Sandbox dispatch requires a private Linux volume');
  const root=path.resolve(configured),cwd=path.resolve(process.cwd());
  if(within(root,cwd)||within(cwd,root)) throw new Error('Sandbox dispatch volume must be outside the application');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const stat=fs.lstatSync(root);
  if(fs.realpathSync(root)!==root||!stat.isDirectory()||(stat.mode&0o077)||stat.uid!==process.getuid())throw new Error('Unsafe sandbox dispatch volume');
  return root;
}
const schema=`
CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1), max_concurrent INTEGER NOT NULL, max_queued INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS waiters(seq INTEGER PRIMARY KEY AUTOINCREMENT, ticket TEXT UNIQUE NOT NULL, pid INTEGER NOT NULL, boot TEXT NOT NULL, start TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS slots(slot INTEGER PRIMARY KEY, ticket TEXT UNIQUE NOT NULL, pid INTEGER NOT NULL, boot TEXT NOT NULL, start TEXT NOT NULL);
`;
/** A slot retains its deterministic Docker name across crashes. No TTL-based release. */
export class SandboxDispatchStore {
  #db; #root; #capacity; #queue; #identity;
  constructor(configured,{maxConcurrent,maxQueued}) {
    bound(maxConcurrent,1,128);bound(maxQueued,1,1000);
    this.#root=sandboxDispatchRoot(configured);this.#capacity=maxConcurrent;this.#queue=maxQueued;
    this.#identity={pid:process.pid,boot:bootId(),start:processStart(process.pid)};
    if(!this.#identity.start)throw new Error('Cannot establish process identity');
    const filename=path.join(this.#root,'sandbox-dispatch.sqlite');
    try{fs.closeSync(fs.openSync(filename,'wx',0o600));}catch(error){if(error.code!=='EEXIST')throw error;}
    const stat=fs.lstatSync(filename);
    if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077)||stat.uid!==process.getuid())throw new Error('Unsafe sandbox dispatch database');
    const DatabaseSync=process.getBuiltinModule?.('node:sqlite')?.DatabaseSync;
    if(!DatabaseSync)throw new Error('Sandbox dispatch requires Node 22.16+');
    this.#db=new DatabaseSync(filename);
    try{
      this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      this.#transaction(()=>{
        this.#db.exec(schema);
        this.#db.prepare('INSERT OR IGNORE INTO settings VALUES(1,?,?)').run(maxConcurrent,maxQueued);
        const settings=this.#db.prepare('SELECT * FROM settings WHERE id=1').get();
        if(settings.max_concurrent!==maxConcurrent||settings.max_queued!==maxQueued)throw new Error('Sandbox capacity configuration mismatch');
      });
    }catch(error){this.#db.close();throw error;}
  }
  close(){this.#db.close();}
  #transaction(fn){this.#db.exec('BEGIN IMMEDIATE');try{const result=fn();this.#db.exec('COMMIT');return result;}catch(error){this.#db.exec('ROLLBACK');throw error;}}
  #alive(row){return row.boot===this.#identity.boot&&processStart(row.pid)===row.start;}
  #owner(row){return row&&row.pid===this.#identity.pid&&row.boot===this.#identity.boot&&row.start===this.#identity.start;}
  #prune(){for(const row of this.#db.prepare('SELECT * FROM waiters').all())if(!this.#alive(row))this.#db.prepare('DELETE FROM waiters WHERE ticket=?').run(row.ticket);}
  #name(slot){return 'ai-game-'+createHash('sha256').update(this.#root+':'+slot).digest('hex').slice(0,32);}
  register(ticket){
    validTicket(ticket);
    this.#transaction(()=>{
      this.#prune();
      if(this.#db.prepare('SELECT COUNT(*) AS n FROM waiters').get().n>=this.#queue)throw new Error('Sandbox dispatch queue capacity exceeded');
      this.#db.prepare('INSERT INTO waiters(ticket,pid,boot,start) VALUES(?,?,?,?)').run(ticket,this.#identity.pid,this.#identity.boot,this.#identity.start);
    });
  }
  claim(ticket){
    validTicket(ticket);
    return this.#transaction(()=>{
      this.#prune();
      const waiting=this.#db.prepare('SELECT * FROM waiters WHERE ticket=?').get(ticket);
      if(!waiting)return null;
      if(!this.#owner(waiting))throw new Error('Dispatch ticket owner mismatch');
      if(this.#db.prepare('SELECT ticket FROM waiters ORDER BY seq LIMIT 1').get()?.ticket!==ticket)return null;
      const rows=new Map(this.#db.prepare('SELECT * FROM slots').all().map(row=>[row.slot,row]));
      // Prefer orphaned slots to unused capacity so a recovering task cleans up
      // the previous container even when another slot is free.
      const stale=[],unused=[];
      for(let slot=1;slot<=this.#capacity;slot++){
        const row=rows.get(slot);
        if(!row)unused.push(slot);
        else if(!this.#alive(row))stale.push(slot);
      }
      for(const slot of [...stale,...unused]){
        const previous=rows.get(slot);
        this.#db.prepare('INSERT INTO slots VALUES(?,?,?,?,?) ON CONFLICT(slot) DO UPDATE SET ticket=excluded.ticket,pid=excluded.pid,boot=excluded.boot,start=excluded.start').run(slot,ticket,this.#identity.pid,this.#identity.boot,this.#identity.start);
        this.#db.prepare('DELETE FROM waiters WHERE ticket=?').run(ticket);
        return {slot,name:this.#name(slot),recovered:Boolean(previous)};
      }
      return null;
    });
  }
  withdraw(ticket){validTicket(ticket);this.#transaction(()=>{const row=this.#db.prepare('SELECT * FROM waiters WHERE ticket=?').get(ticket);if(row&&!this.#owner(row))throw new Error('Dispatch ticket owner mismatch');this.#db.prepare('DELETE FROM waiters WHERE ticket=?').run(ticket);});}
  /** Trusted caller releases only after the daemon confirms that its slot is empty. */
  release(ticket){validTicket(ticket);this.#transaction(()=>{const row=this.#db.prepare('SELECT * FROM slots WHERE ticket=?').get(ticket);if(!this.#owner(row))throw new Error('Dispatch slot owner mismatch');this.#db.prepare('DELETE FROM slots WHERE ticket=?').run(ticket);});}
}
