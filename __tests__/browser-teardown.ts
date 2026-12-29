import type { Server } from 'node:http';

// Playwright gives Chromium 30s to exit before its own kill fallback. The
// hook must allow that fallback to run. This is a ceiling, not a delay.
export const browserTeardownMs = 40_000;

export async function closeResources(...tasks: (() => void | Promise<void>)[]) {
  // A slow or failed browser shutdown must not block the other listeners.
  const results = await Promise.allSettled(tasks.map(async close => close()));
  const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (errors.length) throw new AggregateError(errors, 'Test cleanup failed');
}

export async function closeProvider(server: Server) {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    // Stop accepting clients before draining the deliberately open reply.
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}
