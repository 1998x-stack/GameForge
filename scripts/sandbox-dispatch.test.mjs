import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as nodeTest } from 'node:test';
import { SandboxDispatchStore } from '../lib/sandbox/dispatch-store.mjs';

// The opt-in production dispatcher uses Linux /proc process identities.
// All tests run on Linux CI; unsupported development hosts retain legacy mode.
const test=(name,fn)=>nodeTest(name,{skip:process.platform!=='linux'},fn);

function fixture(t, maxConcurrent=2, maxQueued=3) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'sandbox-dispatch-'));
  const store=new SandboxDispatchStore(root,{maxConcurrent,maxQueued});
  t.after(()=>{store.close();fs.rmSync(root,{recursive:true,force:true});});
  return {root,store,maxConcurrent,maxQueued};
}
function child(t, fixture) {
  const process= fork(new URL('./sandbox-dispatch-worker.mjs',import.meta.url),[fixture.root,String(fixture.maxConcurrent),String(fixture.maxQueued)],{stdio:['ignore','ignore','inherit','ipc'],execArgv:[]});
  t.after(async()=>{if(process.exitCode===null&&!process.signalCode){const exit=once(process,'exit');process.kill('SIGKILL');await exit;}});
  return {
    async call(action,ticket){const result=once(process,'message');process.send({action,ticket});const [value]=await result;return value;},
    async kill(){const exit=once(process,'exit');process.kill('SIGKILL');assert.deepEqual(await exit,[null,'SIGKILL']);},
  };
}

test('all processes share FIFO admission, two slots and a bounded queue',async t=>{
  const f=fixture(t), workers=[child(t,f),child(t,f),child(t,f),child(t,f)];
  const tickets=workers.map(()=>randomUUID());
  for(let i=0;i<3;i++)assert.deepEqual(await workers[i].call('register',tickets[i]),{ok:true});
  assert.match((await workers[3].call('register',tickets[3])).error,/queue capacity/i);
  assert.equal((await workers[1].call('claim',tickets[1])).value,null,'FIFO cannot be bypassed');
  const a=(await workers[0].call('claim',tickets[0])).value;
  const b=(await workers[1].call('claim',tickets[1])).value;
  assert.ok(a&&b&&a.name!==b.name);
  assert.equal((await workers[2].call('claim',tickets[2])).value,null);
  assert.match((await workers[3].call('release',tickets[0])).error,/owner/i);
  assert.deepEqual(await workers[0].call('release',tickets[0]),{ok:true});
  const c=(await workers[2].call('claim',tickets[2])).value;
  assert.equal(c.name,a.name);
  assert.equal(c.recovered,false);
});

test('killed slot owner is reclaimed with the exact same container name, not a new slot',async t=>{
  const f=fixture(t,1), old=child(t,f), replacement=child(t,f);
  const ticket=randomUUID(), next=randomUUID();
  await old.call('register',ticket);
  const reserved=(await old.call('claim',ticket)).value;
  await replacement.call('register',next);
  assert.equal((await replacement.call('claim',next)).value,null);
  await old.kill();
  const reclaimed=(await replacement.call('claim',next)).value;
  assert.equal(reclaimed.name,reserved.name);
  assert.equal(reclaimed.recovered,true);
  assert.match((await replacement.call('release',ticket)).error,/owner/i);
  assert.deepEqual(await replacement.call('release',next),{ok:true});
});

test('dead and cancelled waiters cannot clog queue; incompatible limits fail closed',async t=>{
  const f=fixture(t,1,1), waiter=child(t,f), first=randomUUID(), second=randomUUID();
  await waiter.call('register',first);
  assert.throws(()=>f.store.register(second),/queue capacity/i);
  await waiter.kill();
  f.store.register(second);
  f.store.withdraw(second);
  assert.equal(f.store.claim(second),null);
  assert.throws(()=>new SandboxDispatchStore(f.root,{maxConcurrent:2,maxQueued:1}),/configuration mismatch/i);
  f.store.register(first);
  assert.ok(f.store.claim(first));
  f.store.release(first);
});

test('orphaned slot is preferred over unused capacity for reconciliation',async t=>{
  const f=fixture(t,2), old=child(t,f), next=child(t,f);
  const first=randomUUID(),second=randomUUID(),third=randomUUID();
  f.store.register(first);const occupied=f.store.claim(first);
  await old.call('register',second);const orphan=(await old.call('claim',second)).value;
  assert.notEqual(occupied.name,orphan.name);
  await old.kill();f.store.release(first);
  await next.call('register',third);const recovered=(await next.call('claim',third)).value;
  assert.equal(recovered.name,orphan.name);assert.equal(recovered.recovered,true);
  await next.call('release',third);
});
