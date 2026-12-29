import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { closeProvider, closeResources } from './browser-teardown';
import { stopTestServer } from '../scripts/stop-test-server.mjs';

describe('disposable Next server shutdown', () => {
  it('closes other listeners even if one cleanup throws, and still reports the error', async () => {
    let closed = false;
    await expect(closeResources(() => { throw new Error('test error'); }, async () => {
      await Promise.resolve();
      closed = true;
    })).rejects.toThrow('Test cleanup failed');
    expect(closed).toBe(true);
  });

  it('closes the loopback provider while a client has an unfinished response', async () => {
    const server = http.createServer((_, res) => { res.write('partial reply'); });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    try {
      const response = await fetch('http://127.0.0.1:' + port, { signal: AbortSignal.timeout(5000) });
      const disconnected = expect(response.text()).rejects.toThrow();
      await closeProvider(server);
      await disconnected;
      expect(server.listening).toBe(false);
    } finally { await closeProvider(server); }
  });

  it.each([false, true])('reaps a child even if it ignores SIGTERM (%s)', async stubborn => {
    const group = stubborn && process.platform !== 'win32';
    const child = spawn(process.execPath, ['-e',
      (stubborn ? "process.on('SIGTERM', () => {});" : '') +
      "console.log('ready'); setInterval(() => {}, 60000);",
    ], { detached: group });
    try {
      await once(child.stdout, 'data');
      expect(await stopTestServer(child, { group, graceMs: stubborn ? 100 : 2000 })).toBe(group);
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
      expect(await stopTestServer(child, { group })).toBe(false);
    } finally {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    }
  });
});
