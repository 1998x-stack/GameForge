/** Trusted local operator command. No HTTP or development-agent exposure. */
import './forge-worker-loader.mjs';
const { openVerifyStore }=await import('../lib/agent-loop/durable-verify.ts');
const command=process.argv[2];
if(process.argv.length!==3||!['status','pause','resume'].includes(command))throw new Error('Usage: npm run forge:maintenance -- status|pause|resume');
// 所有维护命令都作用于同一个服务私有 SQLite 数据库，不读用户源码或凭证。
const store=openVerifyStore();
try{
  const result=command==='status'?store.controlStatus():store.setPaused(command==='pause');
  console.log(JSON.stringify({schemaVersion:1,...result}));
}finally{store.close();}
