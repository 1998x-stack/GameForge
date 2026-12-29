import { once } from 'node:events';

// Only signal a process we spawned. Next dev has a detached process group
// on POSIX, while next start runs as a single, non-detached child.
export async function stopTestServer(child, { group = false, graceMs = 4000 } = {}) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return false;
  const send = signal => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (group && process.platform !== 'win32') process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch (err) {
      if (err.code !== 'ESRCH') throw err;
    }
  };
  const exited = once(child, 'exit');
  send('SIGTERM');
  // A pending HTTP connection can prevent Next's shutdown from finishing.
  let timer;
  try {
    const stopped = await Promise.race([
      exited.then(() => true),
      new Promise(resolve => { timer = setTimeout(resolve, graceMs, false); }),
    ]);
    if (stopped) return false;
    send('SIGKILL');
    await exited;
    return true;
  } finally {
    clearTimeout(timer);
  }
}
