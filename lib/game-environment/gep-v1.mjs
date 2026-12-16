/** GEP v1 reference adapter: bounded data-only actions and versioned replay. */
import { CORE_VERSION, CONFIG, RogueliteCore, validateAction } from '../../workspace/reference-games/roguelite/core.mjs';
export const PROTOCOL_VERSION=1;
const BUILD_VERSION='reference-roguelite-v0.1';
const require=(condition,message)=>{if(!condition)throw new Error(message);};
function canonical(value){
  if(value===null||typeof value==='boolean'||typeof value==='string')return JSON.stringify(value);
  if(typeof value==='number'){require(Number.isFinite(value),'Non-finite number');return JSON.stringify(value);}
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  require(typeof value==='object'&&value!==null,'Unsupported value');
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
}
export async function stateDigest(state){const bytes=new TextEncoder().encode(canonical(state));require(bytes.length<=1024*1024,'Digest input exceeds budget');return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');}
function validateActions(actions){
  require(Array.isArray(actions)&&actions.length<=1200,'Invalid trace length');
  let total=0;
  for(const item of actions){require(item&&Object.keys(item).length===2&&Number.isInteger(item.ticks)&&item.ticks>=1&&item.ticks<=120,'Invalid trace step');validateAction(item.action);total+=item.ticks;}
  require(total<=CONFIG.maxTicks,'Trace tick budget exceeded');
}
export function createEnvironment(seed=1,config=CONFIG){
  const core=new RogueliteCore(seed,config);
  return {reset:(...args)=>core.reset(...args),step:(...args)=>core.step(...args),observe:()=>core.observe(),snapshot:()=>core.snapshot(),restore:s=>core.restore(s),getEvents:c=>core.getEvents(c),
    async replay(trace){
      require(trace?.protocolVersion===PROTOCOL_VERSION&&trace.coreVersion===CORE_VERSION&&trace.buildVersion===BUILD_VERSION,'Unknown trace version');
      validateActions(trace.actions);
      require(Array.isArray(trace.checkpoints)&&trace.checkpoints.length===trace.actions.length&&trace.configDigest===await stateDigest(CONFIG),'Invalid trace metadata');
      // 重放使用独立实例，任何摘要不符均不修改现有会话。
      const candidate=new RogueliteCore(trace.seed);
      require(await stateDigest(candidate.snapshot())===trace.initialDigest,'Initial digest mismatch');
      let cursor=0;
      for(const [i,item] of trace.actions.entries()){
        candidate.step(item.action,item.ticks);const checkpoint=trace.checkpoints[i], delta=candidate.getEvents(cursor);cursor=delta.cursor;
        require(checkpoint?.tick===candidate.observe().tick&&checkpoint.digest===await stateDigest(candidate.snapshot())&&Array.isArray(checkpoint.events)&&checkpoint.events.length<=CONFIG.eventLimit&&canonical(checkpoint.events)===canonical(delta.events),'Replay checkpoint mismatch');
      }
      const result=candidate.snapshot();require(await stateDigest(result)===trace.finalDigest&&result.terminal===trace.terminal,'Replay final mismatch');
      core.restore(result);return result;
    }};
}
export async function recordTrace(seed,actions,env=createEnvironment(seed)){
  validateActions(actions);env.reset(seed);
  const initialDigest=await stateDigest(env.snapshot()),checkpoints=[];let cursor=0;
  for(const item of actions){env.step(item.action,item.ticks);const delta=env.getEvents(cursor);cursor=delta.cursor;checkpoints.push({tick:env.observe().tick,digest:await stateDigest(env.snapshot()),events:delta.events});}
  const final=env.snapshot();
  return {protocolVersion:PROTOCOL_VERSION,coreVersion:CORE_VERSION,buildVersion:BUILD_VERSION,seed,configDigest:await stateDigest(CONFIG),initialDigest,actions:JSON.parse(JSON.stringify(actions)),checkpoints,finalDigest:await stateDigest(final),terminal:final.terminal};
}
