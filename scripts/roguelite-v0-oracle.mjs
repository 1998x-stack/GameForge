/** Trusted V0 behavior oracle: expected values are independent of candidate CONFIG. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
const idle={x:0,y:0,attack:false},attack={...idle,attack:true};
function closeEnemy(Core,{x=130,y=240,hp=100}={}){
  const game=new Core(7),s=game.snapshot();
  s.tick=10;s.player.hp=hp;s.enemies=[{id:1,kind:'chaser',fsm:'chase',x,y,vx:0,vy:0,hp:1}];s.nextId=2;
  game.restore(s);assert.equal(game.observe().enemies.length,1);assert.equal(game.observe().player.hp,hp);
  return game;
}
const checks={
  movement(Core){const g=new Core(1);g.step({x:1,y:0,attack:false},1);assert.equal(g.observe().player.x,163);},
  wall(Core){const g=new Core(19);g.step({x:1,y:0,attack:false},120);assert.equal(g.observe().player.x,230);},
  spawn(Core){const g=new Core(1);g.step(idle,1);assert.equal(g.observe().enemies.length,1);assert.equal(g.observe().enemies[0].kind,'chaser');},
  seed(Core){const a=new Core(1),b=new Core(2),c=new Core(1);for(const g of [a,b,c])g.step(idle,1);assert.deepEqual(a.observe(),c.observe());assert.notDeepEqual(a.observe().enemies,b.observe().enemies);},
  chase(Core){const g=closeEnemy(Core,{x:100});g.step(idle,1);assert.equal(g.observe().enemies[0].x,101);},
  attackScore(Core){const g=closeEnemy(Core);g.step(attack,1);assert.equal(g.observe().score,10);},
  attackRemove(Core){const g=closeEnemy(Core);g.step(attack,1);assert.equal(g.observe().enemies.length,0);},
  attackCooldown(Core){const g=new Core(1);g.step(attack,2);assert.equal(g.getEvents(0).events.filter(e=>e.kind==='attack').length,1);},
  damage(Core){const g=closeEnemy(Core,{x:150});g.step(idle,1);assert.equal(g.observe().player.hp,90);},
  damageCooldown(Core){const g=closeEnemy(Core,{x:150});g.step(idle,2);assert.equal(g.observe().player.hp,90);},
  terminal(Core){const g=closeEnemy(Core,{x:150,hp:10});g.step(idle,1);assert.equal(g.observe().terminal,'dead');const before=g.snapshot();g.step(attack,2);assert.deepEqual(g.snapshot(),before);},
  restart(Core){const g=closeEnemy(Core);g.step(attack,1);assert.equal(g.observe().score,10);g.reset(7);assert.equal(g.observe().score,0);assert.equal(g.observe().tick,0);assert.equal(g.observe().player.hp,100);assert.equal(g.getEvents(0).events.length,0);},
  eventSequence(Core){const g=new Core(1);g.step(attack,1);const e=g.getEvents(0);assert.equal(e.events.length,2);assert.deepEqual(e.events.map(x=>x.seq),[1,2]);assert.equal(e.cursor,2);},
  snapshotVersion(Core){const g=new Core(1);assert.throws(()=>g.restore({...g.snapshot(),schemaVersion:99}));},
  structuredAction(Core){const g=new Core(1);assert.throws(()=>g.step({...idle,unknown:true},1));assert.equal(g.observe().tick,0);},
  snapshotIsolation(Core){const g=new Core(1),snapshot=g.snapshot();snapshot.player.x=42;assert.equal(g.observe().player.x,160);},
};
export function verifyV0(Core){
  return Object.entries(checks).map(([id,fn])=>{
    try{fn(Core);return {id,status:'passed'};}
    catch(error){return {id,status:error.code==='ERR_ASSERTION'?'behavior-failed':'invalid',reason:String(error.message).slice(0,180)};}
  });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const candidate=process.argv[2];assert.ok(candidate,'Expected a local trusted synthetic fixture path');
  const {RogueliteCore}=await import(pathToFileURL(path.resolve(candidate)).href);
  console.log(JSON.stringify({checks:verifyV0(RogueliteCore)}));
}
