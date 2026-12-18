'use strict';
// Only the trusted worker runs in Node; candidate JavaScript runs in Chromium inside Docker.
const fs=require('node:fs');
const {chromium}=require('playwright');
const {ORIGIN,ENTRY,CHECKS,bytesHash,validateBuild,validateReport}=require('./scoped-protocol.cjs');
const CSP="sandbox allow-scripts; default-src 'none'; script-src "+ORIGIN+"; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";
async function main(){
  const raw=fs.readFileSync('/input/job.json');if(raw.length>2200000)throw Error('Scoped job too large');
  const {attemptId,build,probes}=JSON.parse(raw.toString('utf8'));validateBuild(build);
  const files=new Map(build.files.map(f=>[ORIGIN+f.path,f]));
  const checks=CHECKS.map(id=>({id,passed:false})),screenshots=[];
  const pass=id=>{checks.find(c=>c.id===id).passed=true;};
  let traces;
  let blockedRequests=0,pageErrors=0;
  const browser=await chromium.launch({headless:true,timeout:8000});
  try{
    const context=await browser.newContext({viewport:{width:1000,height:720},acceptDownloads:false});
    const page=await context.newPage();page.setDefaultTimeout(2500);
    // Playwright's registration shim reads navigator.serviceWorker, which throws
    // in this opaque origin. Enforce isolation before any candidate script runs.
    const session=await context.newCDPSession(page);
    await session.send('Network.setBypassServiceWorker',{bypass:true});
    context.on('serviceworker',()=>{blockedRequests++;});
    await context.addInitScript(()=>{
      if(location.protocol==='about:')return;
      if(self.origin!=='null')throw Error('Expected sandboxed origin');
      try{if(!navigator.serviceWorker)return;}
      catch(error){if(error.name==='SecurityError')return;throw error;}
      throw Error('Unexpected service worker access');
    });
    page.on('pageerror',()=>{pageErrors++;});page.on('console',message=>{if(message.type()==='error')pageErrors++;});
    let delivered=false;
    await context.route('**/*',route=>{
      const request=route.request(),url=request.url(),file=files.get(url);
      const entry=!delivered&&url===ORIGIN+ENTRY&&request.isNavigationRequest()&&request.frame()===page.mainFrame();
      const module=file&&/\.m?js$/.test(file.path);
      // 浏览器可能自动请求 favicon；只返回固定空响应，不读取任何额外文件。
      if(request.method()==='GET'&&url===ORIGIN+'/favicon.ico'&&!request.isNavigationRequest())return route.fulfill({status:204,body:''});
      if(request.method()==='GET'&&file&&(entry||module&&request.resourceType()==='script'&&!request.isNavigationRequest())){
        if(entry)delivered=true;
        return route.fulfill({status:200,contentType:entry?'text/html; charset=utf-8':'text/javascript; charset=utf-8',headers:{'Content-Security-Policy':CSP,'Access-Control-Allow-Origin':'*','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'},body:file.text});
      }
      blockedRequests++;return route.abort('blockedbyclient');
    });
    const canvas=page.locator('#gameCanvas'),pause=page.getByRole('button',{name:'Pause',exact:true}),resume=page.getByRole('button',{name:'Resume',exact:true}),restart=page.getByRole('button',{name:'Restart',exact:true});
    async function screenshot(id){
      const png=await canvas.screenshot({timeout:2500});if(png.length>120000)throw Error('Scoped screenshot too large');
      screenshots.push({id,png:png.toString('base64'),sha:bytesHash(png)});
    }
    try{
      await page.goto(ORIGIN+ENTRY,{waitUntil:'load',timeout:6000});
      await page.waitForFunction(()=>Number(document.querySelector('#gameCanvas')?.dataset.tick)>0,null,{timeout:2500});
      if(await canvas.getAttribute('width')!=='640'||await canvas.getAttribute('height')!=='480'||!await canvas.isVisible())throw Error('Missing arena canvas');
      await pause.click();await restart.click();
      if(await canvas.getAttribute('data-x')!=='160'||await canvas.getAttribute('data-y')!=='240'||await canvas.getAttribute('data-tick')!=='0')throw Error('Unexpected initial arena');
      pass('startup');await screenshot('before');await resume.click();
      // Resume retains button focus. V0 reserves keyboard events on buttons.
      await canvas.click();
      await page.keyboard.down('ArrowRight');
      try{await page.waitForFunction(()=>Number(document.querySelector('#gameCanvas')?.dataset.x)>=190,null,{timeout:2500});}
      finally{await page.keyboard.up('ArrowRight');}
      await pause.click();
      const x=Number(await canvas.getAttribute('data-x')),y=Number(await canvas.getAttribute('data-y'));
      if(x>=190&&x<=230&&y===240)pass('movement');
      await screenshot('after');if(screenshots[0].sha!==screenshots[1].sha)pass('pixels');
      const tick=await canvas.getAttribute('data-tick');await page.waitForTimeout(150);
      if(Number(tick)>0&&await canvas.getAttribute('data-tick')===tick)pass('pause');
      await restart.click();if(await canvas.getAttribute('data-x')==='160'&&await canvas.getAttribute('data-y')==='240'&&await canvas.getAttribute('data-tick')==='0'&&/HP 100/.test(await page.locator('#hud').innerText()))pass('restart');
    }catch{/* 不向可信宿主返回候选产生的任意异常字符串。未通过的固定检查保持 false。 */}
    if(probes){
      if(!Array.isArray(probes)||probes.length>10||probes.some(p=>!Number.isSafeInteger(p.ticks)||p.ticks<1||p.ticks>200))throw Error('Probe bound');
      traces=await page.evaluate(async ({probes,url})=>{
        const {RogueliteCore}=await import(url);
        return probes.map(({seed,x,y,px,py,ticks,attackAt,moveDown,referenceChaser})=>{
          const core=new RogueliteCore(seed);
          const start=core.snapshot();
          Object.assign(start.player,{x:px,y:py});
          start.tick=1;
          start.nextId=2;
          start.enemies=[{id:1,kind:referenceChaser===true?'chaser':'charger',fsm:'chase',x,y,vx:0,vy:0,hp:1}];
          try{core.restore(start);}catch{return 'initial-restore';}
          const frames=[];
          let hits=0,kills=0;
          for(let tick=1;tick<=ticks;tick++){
            const action={x:0,y:moveDown&&tick>1&&tick<30?1:0,attack:tick===attackAt};
            const prior=core.snapshot();
            const state=core.step(action,1);
            const restored=new RogueliteCore(seed);
            try{restored.restore(prior);}catch{return 'checkpoint-restore';}
            if(JSON.stringify(restored.step(action,1))!==JSON.stringify(state))return 'replay-divergence';
            const enemy=state.enemies.find(e=>e.id===1);
            for(const event of state.events.filter(e=>e.entityId===1&&e.tick===state.tick)){
              if(event.kind==='damage')hits++;
              if(event.kind==='kill')kills++;
            }
            frames.push([enemy?.x??x,enemy?.y??y,enemy?['chase','windup','charge','recover'].indexOf(enemy.fsm):4,state.player.hp,hits,kills]);
          }
          return frames;
        });
      },{probes,url:new URL('./core.mjs',ORIGIN+ENTRY).href});
    }
    await context.close();
  }finally{await browser.close();}
  const status=checks.every(c=>c.passed)&&screenshots.length===2&&screenshots[0].sha!==screenshots[1].sha&&!blockedRequests&&!pageErrors?'passed':'failed';
  const report={protocol:1,attemptId,buildSha:build.buildSha,checks,status,screenshots,blockedRequests,pageErrors};
  validateReport(report,build,attemptId);process.stdout.write(JSON.stringify(probes?{report,traces}:report)+'\n');
}
module.exports={main};
