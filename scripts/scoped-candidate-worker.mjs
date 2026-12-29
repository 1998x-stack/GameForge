import { ScopedCandidateStore, applyRecordedPatch } from '../lib/agent-loop/scoped-candidate.mjs';
import { ModelOperationStore } from '../lib/agent-loop/model-operation-store.mjs';
const [root,window,raw]=process.argv.slice(2),{lease,operation}=JSON.parse(raw);
const store=new ScopedCandidateStore(root),ledger=new ModelOperationStore(root);
const barrier=async name=>{
  if(window!==name)return;
  process.send({window:name});
  await new Promise(()=>{setInterval(()=>{},1000);});
};
try{
  await barrier('before-candidate');
  if(window==='after-candidate'){
    const recovered=ledger.recover(operation);
    store.applyPatch(lease,operation.operationId,JSON.parse(recovered.output),recovered.resultSha);
    await barrier('after-candidate');
  }
  applyRecordedPatch(store,lease,ledger,operation);
  await barrier('after-ack');
}finally{store.close();ledger.close();}
