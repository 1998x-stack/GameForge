import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { stopTestServer } from '../scripts/stop-test-server.mjs';

/** Real Next dev with disposable projects, private job store, cache and session secret. */
export async function startStudio(providerPort?: number, sandboxImage = '') {
  const host = '127.0.0.1';
  const socket = net.createServer().listen(0, host);
  await once(socket, 'listening');
  const { port } = socket.address() as AddressInfo;
  socket.close();
  await once(socket, 'close');
  const origin = 'http://' + host + ':' + port;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gameforge-ui-'));
  let server: ChildProcessWithoutNullStreams | undefined;
  let output = '';
  async function close() {
    if (await stopTestServer(server, { group: true })) console.warn('Forced shutdown of a stalled dev server');
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
  try {
    for (const entry of ['workspace', 'vendor', 'node_modules', 'package.json']) {
      fs.symlinkSync(path.resolve(entry), path.join(cwd, entry));
    }
    for (const entry of ['app', 'components', 'lib', 'public', 'postcss.config.js',
      'tailwind.config.ts', 'next.config.js', 'tsconfig.json', 'instrumentation.ts']) {
      if (fs.existsSync(entry)) fs.cpSync(entry, path.join(cwd, entry), { recursive: true });
    }
    if (providerPort !== undefined) {
      if (!Number.isInteger(providerPort) || providerPort < 1 || providerPort > 65535) {
        throw new Error('Invalid loopback port');
      }
      // Replace only the SDK import in the disposable app. This works with
      // both ESM and CommonJS and does not change the real endpoint allowlist.
      fs.copyFileSync('__tests__/local-provider.cjs', path.join(cwd, 'local-provider.cjs'));
      for (const name of ['lib/agent/deepseek.ts', 'lib/agent/tools.ts', 'lib/agent-loop/adapter.ts']) {
        const file = path.join(cwd, name);
        const original = fs.readFileSync(file, 'utf8');
        const withFixture = original.replace("import OpenAI from 'openai';", "import OpenAI from '@/local-provider.cjs';");
        if (withFixture === original) throw new Error('Expected OpenAI import for ' + name);
        fs.writeFileSync(file, withFixture);
      }
    }
    server = spawn(process.execPath, [path.resolve('node_modules/next/dist/bin/next'),
      'dev', '-H', host, '-p', String(port)], {
      cwd, detached: process.platform !== 'win32',
      env: { ...process.env, TEST_PROVIDER_PORT: String(providerPort ?? ''), NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'development',
        AI_GAME_SESSION_SECRET: randomUUID(), AI_GAME_SANDBOX_MODE: sandboxImage ? 'required' : 'development-only',
        AI_GAME_SANDBOX_IMAGE: sandboxImage },
    });
    for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => {
      output = (output + String(chunk)).slice(-6000);
    });
    const end = Date.now() + 65000;
    while (Date.now() < end && server.exitCode === null) {
      try {
        const response = await fetch(origin, { signal: AbortSignal.timeout(5000) });
        await response.body?.cancel();
        if (response.ok) return { cwd, origin, close, output: () => output };
      } catch { /* still starting */ }
      await delay(250);
    }
    throw new Error('Studio failed to start: ' + output);
  } catch (err) {
    await close();
    throw err;
  }
}
