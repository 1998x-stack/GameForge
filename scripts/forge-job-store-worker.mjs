import { VerifyJobStore } from '../lib/agent-loop/durable-job-store.mjs';
const options=process.argv[4] ? {maxConcurrent:Number(process.argv[4]),maxPending:Number(process.argv[5])} : undefined;
const store = new VerifyJobStore(process.argv[2],options);
process.on('message', message => {
  try {
    if (message?.action==='claim') process.send({lease:store.claim(process.argv[3],message.leaseMs)});
    else if (message?.action==='create') process.send({created:store.createVerify(message.command)});
  }
  catch (error) { process.send({error:error.message}); }
});
process.on('disconnect', () => { store.close(); process.exit(0); });
