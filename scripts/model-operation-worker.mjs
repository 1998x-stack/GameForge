import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { ModelOperationStore } from '../lib/agent-loop/model-operation-store.mjs';
const [root, window, providerLog, raw] = process.argv.slice(2);
const operation = JSON.parse(raw);
const store = new ModelOperationStore(root);
const barrier = async name => {
  if (window !== name) return;
  process.send({ window: name });
  await new Promise(() => { setInterval(() => {}, 1000); });
};
if (window === 'race') {
  try { store.beginDispatch(operation); process.send({ permitted: true }); }
  catch (error) { process.send({ denied: /dispatch/i.test(error.message) }); }
  await new Promise(() => { setInterval(() => {}, 1000); });
}
store.reserve(operation); await barrier('reserved');
const { dispatchId } = store.beginDispatch(operation); await barrier('dispatched');
// 合成 provider 的外部调用记录独立于 SQLite，供父进程在 SIGKILL 后核对。
const fd = fs.openSync(providerLog, 'a', 0o600);
try { fs.writeSync(fd, 'fake-call\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
const response = { output: 'synthetic candidate patch', tokens: 100 };
await barrier('responded');
const saved = store.recordResult({ ...operation, dispatchId, ...response }, []);
await barrier('recorded');
store.acknowledge({ ...operation, resultSha: saved.resultSha, applicationSha: createHash('sha256').update('candidate').digest('hex') });
await barrier('applied');
store.close();
