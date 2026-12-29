/** Browser input and rendering adapter; no simulation state mutations outside GEP. */
import { CONFIG,TICK_HZ } from './core.mjs';
import { createEnvironment,recordTrace } from '../../../lib/game-environment/gep-v1.mjs';
const canvas=document.querySelector('#gameCanvas'),ctx=canvas.getContext('2d'),hud=document.querySelector('#hud');
const pauseButton=document.querySelector('#pause'),restartButton=document.querySelector('#restart');
const env=createEnvironment(1), keys=new Set();
const testMode=new URLSearchParams(location.search).get('test')==='1';
let paused=testMode,previous=null,accumulated=0;
const movement=new Set(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','KeyA','KeyD','KeyW','KeyS','Space']);
function action(){return {x:Number(keys.has('ArrowRight')||keys.has('KeyD'))-Number(keys.has('ArrowLeft')||keys.has('KeyA')),y:Number(keys.has('ArrowDown')||keys.has('KeyS'))-Number(keys.has('ArrowUp')||keys.has('KeyW')),attack:keys.has('Space')};}
function circle(x,y,r,color){ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();}
function draw(){
  const s=env.observe();ctx.fillStyle='#111c29';ctx.fillRect(0,0,CONFIG.width,CONFIG.height);
  ctx.strokeStyle='#203044';ctx.lineWidth=1;
  for(let x=0;x<CONFIG.width;x+=40){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,CONFIG.height);ctx.stroke();}
  for(let y=0;y<CONFIG.height;y+=40){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(CONFIG.width,y);ctx.stroke();}
  for(const wall of CONFIG.obstacles){ctx.fillStyle='#53677e';ctx.fillRect(wall.x,wall.y,wall.w,wall.h);}
  for(const enemy of s.enemies){circle(enemy.x,enemy.y,CONFIG.enemyRadius,'#f08b81');}
  if(s.attackReady-s.tick>CONFIG.attackCooldown-8){ctx.strokeStyle='#f5cd79';ctx.lineWidth=2;ctx.beginPath();ctx.arc(s.player.x,s.player.y,CONFIG.attackRange,0,Math.PI*2);ctx.stroke();}
  circle(s.player.x,s.player.y,CONFIG.playerRadius,'#62d9ae');
  canvas.dataset.tick=String(s.tick);canvas.dataset.x=String(s.player.x);canvas.dataset.y=String(s.player.y);
  hud.textContent='HP '+s.player.hp+' / '+CONFIG.maxHp+'  |  SCORE '+s.score+'  |  '+(s.tick/TICK_HZ).toFixed(1)+' s';
  if(s.terminal){ctx.fillStyle='rgba(5,10,16,.82)';ctx.fillRect(0,180,CONFIG.width,120);ctx.fillStyle='#ffffff';ctx.font='bold 26px system-ui';ctx.textAlign='center';ctx.fillText(s.terminal==='dead'?'Game over':'Arena cleared',320,227);ctx.font='16px system-ui';ctx.fillText('Restart to play again',320,263);}
}
function frame(now){
  if(previous===null)previous=now;
  if(!paused){accumulated+=Math.min(250,Math.max(0,now-previous));while(accumulated>=1000/TICK_HZ){env.step(action(),1);accumulated-=1000/TICK_HZ;}}
  previous=now;draw();requestAnimationFrame(frame);
}
function toggle(){paused=!paused;keys.clear();accumulated=0;pauseButton.textContent=paused?'Resume':'Pause';}
window.addEventListener('keydown',event=>{if(movement.has(event.code)&&!(event.target instanceof HTMLButtonElement)){event.preventDefault();keys.add(event.code);}});
window.addEventListener('keyup',event=>keys.delete(event.code));window.addEventListener('blur',()=>keys.clear());
pauseButton.addEventListener('click',toggle);restartButton.addEventListener('click',()=>{env.reset(1);keys.clear();accumulated=0;draw();});
if(testMode){pauseButton.textContent='Resume';window.gepFixture={trace:(seed,actions)=>recordTrace(seed,actions,{...env,step:(...args)=>{const state=env.step(...args);draw();return state;}})};}
draw();requestAnimationFrame(frame);
