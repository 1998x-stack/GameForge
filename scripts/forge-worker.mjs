import './forge-worker-loader.mjs';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
const { CONFIG } = await import('../lib/config.ts');
const { existingWorkspaceRoot } = await import('../lib/workspace/projects.ts');
const { privateVerifyRoot, openVerifyStore, completionIdentity, executeVerifyJob } = await import('../lib/agent-loop/durable-verify.ts');
if (process.env.AI_GAME_DURABLE_VERIFY!=='1') throw new Error('Durable Verify worker requires explicit opt-in');
const root=privateVerifyRoot(), store=openVerifyStore(root);
const owner='verify-'+randomUUID();
const stop=new AbortController();
process.once('SIGTERM',()=>stop.abort());
process.once('SIGINT',()=>stop.abort());
try {
  do {
    const lease=store.claim(owner,CONFIG.forge.durable.leaseMs);
    if (!lease) {
      if (process.argv.includes('--once')) break;
      await delay(CONFIG.forge.durable.pollMs);
      continue;
    }
    const active=new AbortController();
    const abort=()=>active.abort();
    stop.signal.addEventListener('abort',abort,{once:true});
    if (stop.signal.aborted) active.abort();
    const identity=completionIdentity(lease);
    const heartbeat=setInterval(()=>{
      try {store.heartbeat(identity,CONFIG.forge.durable.leaseMs);}
      catch {active.abort();}
    },CONFIG.forge.durable.heartbeatMs);
    try {
      const workspace=existingWorkspaceRoot(lease.projectId);
      if (!workspace) throw new Error('Project unavailable');
      await executeVerifyJob(root,store,lease,active.signal,workspace);
    }
    catch (error) {
      // A stale or interrupted worker leaves its job for takeover; no public writes.
      if (!active.signal.aborted) {
        try {store.fail(identity, /input changed/i.test(error.message)?'input-changed':'execution-failed');}
        catch { /* stale owner cannot publish failure either */ }
      }
    } finally {clearInterval(heartbeat);stop.signal.removeEventListener('abort',abort);}
    if (process.argv.includes('--once')) break;
  } while (!stop.signal.aborted);
} finally {store.close();}
