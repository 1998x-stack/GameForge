import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEnvironment, recordTrace, stateDigest } from '../lib/game-environment/gep-v1.mjs';
import { CONFIG, TICK_HZ } from '../workspace/reference-games/roguelite/core.mjs';
import { SEEDS, POLICIES, actionsFor } from './roguelite-fixtures.mjs';

test('V0 reset, bounded structured inputs, deterministic replay and restore', async () => {
  assert.equal(TICK_HZ,60);
  const env=createEnvironment(42), original=env.snapshot();
  assert.throws(()=>env.step({x:NaN,y:0,attack:false},1));
  assert.throws(()=>env.step({x:0,y:0,attack:false,script:'bad'},1));
  assert.throws(()=>env.step({x:0,y:0,attack:false},121));
  assert.deepEqual(env.snapshot(),original);
  const trace=await recordTrace(42,actionsFor(42,'circle'));
  assert.equal(trace.checkpoints.length,20);
  const replay=await env.replay(trace);
  assert.equal(await stateDigest(replay),trace.finalDigest);
  const saved=env.snapshot();
  env.reset(7); env.restore(saved);
  assert.deepEqual(env.snapshot(),saved);
  assert.throws(()=>env.restore({...saved,schemaVersion:99}));
  assert.throws(()=>env.restore({...saved,player:{...saved.player,hp:Infinity}}));
  assert.throws(()=>env.restore({...saved,rng:0}));
  assert.throws(()=>env.reset(-1));
  assert.deepEqual(env.snapshot(),saved);
});

test('independent reference checks: wall, damage, terminal freeze, restart and ordinary enemies only',()=>{
  const env=createEnvironment(19);
  const start=env.observe();
  assert.equal(start.tick,0);
  assert.equal(start.player.hp,CONFIG.maxHp);
  // The first obstacle is to the right of the starting player.
  env.step({x:1,y:0,attack:false},120);
  const atWall=env.observe();
  assert.equal(atWall.player.x,CONFIG.obstacles[0].x-CONFIG.playerRadius);
  assert.ok(atWall.enemies.length>0);
  assert.ok(atWall.enemies.every(e=>e.kind==='chaser'));
  const quiet=createEnvironment(1);
  for(let i=0;i<30&&!quiet.observe().terminal;i++)quiet.step({x:0,y:0,attack:false},120);
  const dead=quiet.observe();
  assert.equal(dead.player.hp,0);
  assert.equal(dead.terminal,'dead');
  const ended=quiet.snapshot();
  quiet.step({x:1,y:0,attack:true},120);
  assert.deepEqual(quiet.snapshot(),ended);
  quiet.reset(1);
  assert.equal(quiet.observe().tick,0);
  assert.equal(quiet.observe().player.hp,CONFIG.maxHp);
  assert.equal(quiet.observe().score,0);
  assert.equal(quiet.getEvents(0).events.length,0);
});

test('predeclared 100 seed×policy fixtures each replay exactly in headless mode',async()=>{
  assert.equal(SEEDS.length*POLICIES.length,100);
  for(const seed of SEEDS)for(const policy of POLICIES){
    const trace=await recordTrace(seed,actionsFor(seed,policy));
    const env=createEnvironment(seed);
    assert.equal(await stateDigest(await env.replay(trace)),trace.finalDigest);
  }
});
