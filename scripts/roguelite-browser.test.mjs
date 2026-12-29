import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { recordTrace } from '../lib/game-environment/gep-v1.mjs';
import { SEEDS,POLICIES,actionsFor } from './roguelite-fixtures.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const fixture='/workspace/reference-games/roguelite/';
const files=new Map([[fixture,'index.html'],[fixture+'index.html','index.html'],[fixture+'browser.mjs','browser.mjs'],[fixture+'core.mjs','core.mjs'],['/lib/game-environment/gep-v1.mjs','../../../lib/game-environment/gep-v1.mjs']]);
async function setup(t){
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');const file=files.get(url.pathname);
    if(!file){res.writeHead(404).end();return;}
    try{const data=fs.readFileSync(path.resolve(root,fixture.slice(1),file));res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8','Cache-Control':'no-store'}).end(data);}
    catch{res.writeHead(404).end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const browser=await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1000,height:720}});const errors=[];page.on('pageerror',err=>errors.push(err.message));
  return {page,errors,url:'http://127.0.0.1:'+server.address().port+fixture};
}
test('100 predeclared fixtures match real Chromium at every checkpoint and final digest',async t=>{
  const {page,errors,url}=await setup(t);await page.goto(url+'?test=1');await page.waitForFunction(()=>!!window.gepFixture);
  let checkpoints=0;
  for(const seed of SEEDS)for(const policy of POLICIES){
    const actions=actionsFor(seed,policy);const headless=await recordTrace(seed,actions);
    const browser=await page.evaluate(({seed,actions})=>window.gepFixture.trace(seed,actions),{seed,actions});
    assert.deepEqual(browser,headless,'seed='+seed+', policy='+policy);
    assert.equal(Number(await page.locator('#gameCanvas').getAttribute('data-tick')),headless.checkpoints.at(-1).tick);checkpoints+=headless.checkpoints.length;
  }
  assert.equal(checkpoints,2000);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({event:'browser-headless-parity',traces:100,checkpoints,errors:errors.length}));
});
test('real keyboard, canvas pixels, pause and restart in ordinary player mode',async t=>{
  const {page,errors,url}=await setup(t);await page.goto(url);await page.waitForFunction(()=>Number(document.querySelector('#gameCanvas').dataset.tick)>0);
  assert.equal(await page.evaluate(()=>typeof window.gepFixture),'undefined');
  await page.keyboard.down('ArrowRight');try{await page.waitForFunction(()=>Number(document.querySelector('#gameCanvas').dataset.x)>=190);}finally{await page.keyboard.up('ArrowRight');}
  await page.getByRole('button',{name:'Pause'}).click();
  const pixel=await page.evaluate(()=>{const c=document.querySelector('#gameCanvas'),ctx=c.getContext('2d'),x=Number(c.dataset.x),y=Number(c.dataset.y);return {x,y,rgba:Array.from(ctx.getImageData(x,y,1,1).data),old:Array.from(ctx.getImageData(160,240,1,1).data)};});
  assert.ok(pixel.x>=190&&pixel.x<=230);assert.deepEqual(pixel.rgba,[98,217,174,255]);assert.notDeepEqual(pixel.old,pixel.rgba);
  const pausedTick=await page.locator('#gameCanvas').getAttribute('data-tick');await page.waitForTimeout(120);assert.equal(await page.locator('#gameCanvas').getAttribute('data-tick'),pausedTick);
  const screenshot=await page.screenshot();assert.ok(screenshot.length>10000);
  if(process.env.GAMEFORGE_REFERENCE_SCREENSHOT)fs.writeFileSync(process.env.GAMEFORGE_REFERENCE_SCREENSHOT,screenshot);
  await page.getByRole('button',{name:'Restart'}).click();assert.equal(await page.locator('#gameCanvas').getAttribute('data-x'),'160');assert.equal(await page.locator('#gameCanvas').getAttribute('data-tick'),'0');assert.match(await page.locator('#hud').innerText(),/HP 100/);
  assert.deepEqual(errors,[]);console.log(JSON.stringify({event:'real-input-canvas',...pixel,screenshotBytes:screenshot.length,errors:errors.length}));
});
