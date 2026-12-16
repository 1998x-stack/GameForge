// Predeclared pilot matrix; no outcomes are used to choose seeds or policies.
export const SEEDS=Object.freeze(Array.from({length:20},(_,i)=>i+1));
export const POLICIES=Object.freeze(['idle','east','circle','attack','seeded']);
export function actionsFor(seed,policy){
  return Array.from({length:20},(_,i)=>{
    let x=0,y=0,attack=false;
    if(policy==='east') x=1;
    if(policy==='circle') [x,y]=[[1,0],[0,1],[-1,0],[0,-1]][Math.floor(i/3)%4];
    if(policy==='attack') attack=true;
    if(policy==='seeded'){x=(seed+i*7)%3-1;y=(seed*3+i*5)%3-1;attack=(seed+i)%2===0;}
    return {action:{x,y,attack},ticks:30};
  });
}
