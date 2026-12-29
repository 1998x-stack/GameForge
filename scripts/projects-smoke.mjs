// After npm run build: node scripts/projects-smoke.mjs [restart-count]
import { checkForge } from './forge-check.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const cycles = Number(process.argv[2] ?? 1);
assert(Number.isSafeInteger(cycles) && cycles >= 1);
const build = process.argv[3] ?? '.next';
assert(fs.existsSync(path.join(build, 'BUILD_ID')), 'Run npm run build first');
const secret = randomUUID();
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-smoke-'));
const base = path.join(cwd, 'user_space');
const host = '127.0.0.1';
let child, browser, origin;
async function start(port) {
  child = spawn(process.execPath, [path.resolve('node_modules/next/dist/bin/next'), 'start', '-H', host, '-p', String(port)], {
    cwd,
    env: { ...process.env, NODE_ENV: 'production', AI_GAME_SESSION_SECRET: secret, NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let i = 0; i < 200 && child.exitCode === null; i++) {
    try {
      const response = await fetch(origin + '/api/projects', { headers: { Connection: 'close' } });
      if (response.ok) return;
    } catch { /* still starting */ }
    await delay(50);
  }
  throw new Error('Production server did not start');
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode) return;
  const exit = once(child, 'exit');
  child.kill('SIGTERM');
  await exit;
}
async function request(page, url, method = 'GET', data, expected = 200) {
  const { status, body } = await page.evaluate(async args => {
    const response = await fetch(args.url, {
      method: args.method, cache: 'no-store', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args.data),
    });
    return { status: response.status, body: await response.text() };
  }, { url, method, data });
  assert.equal(status, expected, url + ' returned ' + status + ' ' + body.slice(0, 120));
  return JSON.parse(body);
}
const hash = buffer => createHash('sha256').update(buffer).digest('hex');
function snapshot() {
  const files = fs.readdirSync(base, { recursive: true }).sort();
  return files.filter(file => !file.split(path.sep).includes('.git') && fs.lstatSync(path.join(base, file)).isFile())
    .map(file => [file, hash(fs.readFileSync(path.join(base, file)))]);
}
try {
  // Only the disposable root receives generated sessions. No application credentials are needed.
  fs.cpSync(build, path.join(cwd, '.next'), { recursive: true, filter: file => file !== path.join(build, 'cache') });
  for (const entry of ['node_modules', 'workspace', 'vendor', 'package.json']) {
    fs.symlinkSync(path.resolve(entry), path.join(cwd, entry));
  }
  const server = net.createServer().listen(0, host);
  await once(server, 'listening');
  const { port } = server.address();
  origin = 'http://' + host + ':' + port;
  server.close();
  await once(server, 'close');
  await start(port);
  browser = await chromium.launch();
  const owner = await browser.newPage();
  const other = await browser.newPage();
  await Promise.all([owner.goto(origin), other.goto(origin)]);
  const ids = [];
  for (const title of ['Board', 'Chat', 'Scene', 'Asset', 'Source']) {
    ids.push((await request(owner, '/api/session', 'POST', { title })).sessionId);
  }
  const [board, chat, scene, asset, source] = ids;
  const boardUrl = '/api/design-board/' + board;
  const { board: draft, revision } = await request(owner, boardUrl);
  draft.title = 'Saved board';
  await request(owner, boardUrl, 'PUT', { board: draft, revision });
  fs.writeFileSync(path.join(base, chat, 'session.jsonl'), '{"role":"user","content":"Saved turn"}\n');
  fs.writeFileSync(path.join(base, asset, 'assets/sprite.txt'), 'Asset draft');
  fs.writeFileSync(path.join(base, source, 'scripts/game.js'), 'const draft = 42;');
  const sceneUrl = '/api/scene3d/' + scene;
  const input = await request(owner, sceneUrl);
  const { buildId } = await request(owner, sceneUrl, 'POST', input);
  await request(owner, sceneUrl, 'POST', { ...input, scene: {} }, 400);
  const download = '/api/builds/' + scene + '/' + buildId + '/download?format=html';
  const digest = hash(fs.readFileSync(path.join(base, scene, 'output/builds', buildId, 'index.html')));
  const files = snapshot();
  const cookies = await owner.context().cookies();
  assert.equal(cookies.filter(c => c.httpOnly && c.secure && c.name.startsWith('ai-game-capability-')).length, 5);
  await other.context().addCookies(cookies.map(cookie => ({ ...cookie, value: 'invalid' })));
  let creates = 0;
  owner.on('request', r => { if (r.url() === origin + '/api/session' && r.method() === 'POST') creates++; });
  for (let n = 1; n <= cycles; n++) {
    await stop();
    await start(port);
    const restored = await request(owner, '/api/session/' + board);
    assert.equal(restored.surface, 'design');
    assert.deepEqual(restored.messages, []);
    assert.equal((await request(owner, boardUrl)).board.title, 'Saved board');
    assert.equal((await request(owner, '/api/session/' + chat)).messages[0].content, 'Saved turn');
    const { projects } = await request(owner, '/api/projects');
    assert.deepEqual(projects.map(p => p.sessionId).sort(), [...ids].sort());
    const failed = projects.find(p => p.sessionId === scene);
    assert.equal(failed.buildFailed, true);
    assert.equal(failed.buildId, buildId);
    assert.equal(failed.surface, 'scene3d');
    const downloaded = await owner.evaluate(async url => {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Download failed: ' + response.status);
      const bytes = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
      return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    }, download);
    assert.equal(downloaded, digest);
    assert.deepEqual((await request(other, '/api/projects')).projects, []);
    await request(other, '/api/session/' + board, 'GET', undefined, 403);
    await owner.goto(origin);
    await owner.locator('article h3').nth(4).waitFor();
    const links = await owner.locator('article a[href*="session="]').evaluateAll(nodes => nodes.map(node => node.href));
    assert.deepEqual(links.map(link => new URL(link).searchParams.get('session')).sort(), [...ids].sort());
    const target = ids[(n - 1) % ids.length];
    const opened = owner.waitForResponse(response => response.url() === origin + '/api/session/' + target);
    await owner.locator('article a[href*="' + target + '"]').first().click();
    assert.equal((await opened).status(), 200);
    assert.deepEqual(snapshot(), files);
    assert.equal(creates, 0);
    if (n % 10 === 0 || n === cycles) console.log({ restarts: n, projects: ids.length, files: files.length, creates });
  }
  await checkForge(browser, origin, request);
} finally {
  await browser?.close();
  await stop();
  fs.rmSync(cwd, { recursive: true, force: true });
}
