/** Deterministic, integer-coordinate reference core. No clock, DOM or external I/O. */
export const CORE_VERSION='roguelite-v0.1';
export const TICK_HZ=60;
export const CONFIG=Object.freeze({width:640,height:480,playerRadius:10,enemyRadius:8,maxHp:100,
  playerSpeed:3,enemySpeed:1,attackRange:54,attackCooldown:20,damageCooldown:30,damage:10,
  spawnEvery:90,maxEnemies:32,maxTicks:36000,eventLimit:256,
  obstacles:Object.freeze([Object.freeze({x:240,y:170,w:35,h:140}),Object.freeze({x:400,y:70,w:100,h:35}),Object.freeze({x:400,y:345,w:100,h:35})])});
const clone=value=>JSON.parse(JSON.stringify(value));
const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const exact=(o,keys)=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const require=(condition,message)=>{if(!condition)throw new Error(message);};
const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
function overlaps(x,y,r,wall){return x+r>wall.x&&x-r<wall.x+wall.w&&y+r>wall.y&&y-r<wall.y+wall.h;}
function legal(x,y,r){return integer(x,r,CONFIG.width-r)&&integer(y,r,CONFIG.height-r)&&!CONFIG.obstacles.some(o=>overlaps(x,y,r,o));}
function move(entity,x,y,r){
  const startX=entity.x,startY=entity.y;
  // 每次移动一个整数像素，禁止高速跨越障碍。
  for(let i=0;i<Math.abs(x);i++){const next=clamp(entity.x+Math.sign(x),r,CONFIG.width-r);if(legal(next,entity.y,r))entity.x=next;}
  for(let i=0;i<Math.abs(y);i++){const next=clamp(entity.y+Math.sign(y),r,CONFIG.height-r);if(legal(entity.x,next,r))entity.y=next;}
  entity.vx=entity.x-startX;entity.vy=entity.y-startY;
}
function event(state,kind,entityId){
  state.events.push({seq:state.nextEvent++,tick:state.tick,kind,entityId});
  if(state.events.length>CONFIG.eventLimit)state.events.shift();
}
function random(state){let x=state.rng;x^=x<<13;x^=x>>>17;x^=x<<5;state.rng=x>>>0;return state.rng;}
function spawn(state){
  if(state.enemies.length>=CONFIG.maxEnemies)return;
  const edge=random(state)%4, radius=CONFIG.enemyRadius, offset=random(state);
  const x=edge<2?(edge===0?radius:CONFIG.width-radius):radius+offset%(CONFIG.width-2*radius+1);
  const y=edge>=2?(edge===2?radius:CONFIG.height-radius):radius+offset%(CONFIG.height-2*radius+1);
  const enemy={id:state.nextId++,kind:'chaser',fsm:'chase',x,y,vx:0,vy:0,hp:1};
  state.enemies.push(enemy);event(state,'spawn',enemy.id);
}
function distanceSq(a,b){return (a.x-b.x)**2+(a.y-b.y)**2;}
function tick(state,action){
  if(state.terminal)return;
  state.tick++;
  const speed=action.x&&action.y?2:CONFIG.playerSpeed;
  move(state.player,action.x*speed,action.y*speed,CONFIG.playerRadius);
  if(state.tick%CONFIG.spawnEvery===1)spawn(state);
  if(action.attack&&state.tick>=state.attackReady){
    state.attackReady=state.tick+CONFIG.attackCooldown;event(state,'attack',0);
    state.enemies=state.enemies.filter(enemy=>{
      if(distanceSq(state.player,enemy)>CONFIG.attackRange**2)return true;
      state.score+=10;event(state,'kill',enemy.id);return false;
    });
  }
  for(const enemy of state.enemies){
    move(enemy,Math.sign(state.player.x-enemy.x)*CONFIG.enemySpeed,Math.sign(state.player.y-enemy.y)*CONFIG.enemySpeed,CONFIG.enemyRadius);
    if(state.tick>=state.damageReady&&distanceSq(state.player,enemy)<=(CONFIG.playerRadius+CONFIG.enemyRadius)**2){
      state.player.hp=Math.max(0,state.player.hp-CONFIG.damage);state.damageReady=state.tick+CONFIG.damageCooldown;event(state,'damage',enemy.id);
      if(!state.player.hp){state.terminal='dead';event(state,'dead',0);break;}
    }
  }
  if(!state.terminal&&state.tick>=CONFIG.maxTicks){state.terminal='survived';event(state,'survived',0);}
}
const stateKeys=['schemaVersion','coreVersion','seed','rng','tick','player','enemies','score','attackReady','damageReady','nextId','nextEvent','events','terminal'];
const actorKeys=['id','x','y','vx','vy','hp'];
function validateSnapshot(s){
  require(exact(s,stateKeys)&&s.schemaVersion===1&&s.coreVersion===CORE_VERSION,'Invalid snapshot version or shape');
  require(integer(s.seed,0,0xffffffff)&&integer(s.rng,1,0xffffffff)&&integer(s.tick,0,CONFIG.maxTicks),'Invalid seed or tick');
  require(exact(s.player,actorKeys)&&s.player.id===0&&legal(s.player.x,s.player.y,CONFIG.playerRadius)&&integer(s.player.hp,0,CONFIG.maxHp)&&integer(s.player.vx,-3,3)&&integer(s.player.vy,-3,3),'Invalid player');
  require(Array.isArray(s.enemies)&&s.enemies.length<=CONFIG.maxEnemies&&integer(s.nextId,1,CONFIG.maxTicks+2),'Invalid enemies');
  let prior=0;
  for(const e of s.enemies){require(exact(e,[...actorKeys,'kind','fsm'])&&integer(e.id,prior+1,s.nextId-1)&&e.kind==='chaser'&&e.fsm==='chase'&&e.hp===1&&legal(e.x,e.y,CONFIG.enemyRadius)&&integer(e.vx,-1,1)&&integer(e.vy,-1,1),'Invalid enemy');prior=e.id;}
  require(integer(s.score,0,CONFIG.maxTicks*10)&&s.score%10===0&&integer(s.attackReady,0,s.tick+CONFIG.attackCooldown)&&integer(s.damageReady,0,s.tick+CONFIG.damageCooldown),'Invalid timers or score');
  require([null,'dead','survived'].includes(s.terminal)&&(s.player.hp===0)===(s.terminal==='dead')&&(s.terminal!=='survived'||s.tick===CONFIG.maxTicks)&&(s.tick<CONFIG.maxTicks||s.terminal!==null),'Invalid terminal state');
  require(Array.isArray(s.events)&&s.events.length<=CONFIG.eventLimit&&integer(s.nextEvent,1,CONFIG.maxTicks*(CONFIG.maxEnemies+4)+1),'Invalid event cursor');
  require(s.events.length===Math.min(s.nextEvent-1,CONFIG.eventLimit),'Invalid event history length');
  let seq=s.nextEvent-s.events.length,prevTick=0;
  for(const e of s.events){require(exact(e,['seq','tick','kind','entityId'])&&e.seq===seq++&&integer(e.tick,prevTick,s.tick)&&['spawn','attack','kill','damage','dead','survived'].includes(e.kind)&&integer(e.entityId,0,s.nextId-1),'Invalid event');prevTick=e.tick;}
}
export function validateAction(action){require(exact(action,['x','y','attack'])&&integer(action.x,-1,1)&&integer(action.y,-1,1)&&typeof action.attack==='boolean','Invalid structured action');}
export class RogueliteCore {
  #state;
  constructor(seed=1,config=CONFIG){this.reset(seed,config);}
  reset(seed,config=CONFIG){
    require(integer(seed,0,0xffffffff),'Invalid seed');
    require(JSON.stringify(config)===JSON.stringify(CONFIG),'Unsupported V0 configuration');
    this.#state={schemaVersion:1,coreVersion:CORE_VERSION,seed,rng:seed||0x9e3779b9,tick:0,player:{id:0,x:160,y:240,vx:0,vy:0,hp:CONFIG.maxHp},enemies:[],score:0,attackReady:0,damageReady:0,nextId:1,nextEvent:1,events:[],terminal:null};
    return this.observe();
  }
  step(action,ticks=1){validateAction(action);require(integer(ticks,1,120),'Invalid tick count');for(let i=0;i<ticks&&!this.#state.terminal;i++)tick(this.#state,action);return this.observe();}
  observe(){const {rng,nextId,nextEvent,events,...visible}=this.#state;return clone({...visible,events:events.slice(-16),eventCursor:nextEvent-1});}
  snapshot(){return clone(this.#state);}
  restore(snapshot){validateSnapshot(snapshot);this.#state=clone(snapshot);return this.observe();}
  getEvents(cursor){const s=this.#state;require(integer(cursor,Math.max(0,s.nextEvent-s.events.length-1),s.nextEvent-1),'Invalid or expired event cursor');return clone({cursor:s.nextEvent-1,events:s.events.filter(e=>e.seq>cursor)});}
}
