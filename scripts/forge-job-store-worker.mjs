import { VerifyJobStore } from '../lib/agent-loop/job-store.mjs';
const store = new VerifyJobStore(process.argv[2]);
process.on('message', message => {
  if (message?.action !== 'claim') return;
  try { process.send({lease:store.claim(process.argv[3], message.leaseMs)}); }
  catch (error) { process.send({error:error.message}); }
});
process.on('disconnect', () => { store.close(); process.exit(0); });
