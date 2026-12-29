import { SandboxDispatchStore } from '../lib/sandbox/dispatch-store.mjs';
const store=new SandboxDispatchStore(process.argv[2],{maxConcurrent:Number(process.argv[3]),maxQueued:Number(process.argv[4])});
process.on('message',({action,ticket})=>{
  try {
    if(action==='claim')process.send({value:store.claim(ticket)});
    else {store[action](ticket);process.send({ok:true});}
  } catch(error){process.send({error:error.message});}
});
process.on('disconnect',()=>{store.close();process.exit(0);});
