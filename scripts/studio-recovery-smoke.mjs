// Run from the project root. All workspaces, server state and browser cookies are disposable.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, request } from 'playwright';

const production = process.argv.includes('--production');
const contend = process.argv.includes('--contend');
if (contend) assert(production, 'Two workers require --production to avoid sharing a development compiler');
if (production) {
  assert(process.env.AI_GAME_SANDBOX_IMAGE, 'Production recovery requires a pinned Docker image');
  assert(fs.existsSync('.next/BUILD_ID'), 'Run npm run build first');
}
const cycles = Number(process.argv.find(a => /^\d+$/.test(a)) ?? 1);
assert(Number.isSafeInteger(cycles) && cycles > 0);
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-recovery-'));
const secret = randomUUID();
const host = '127.0.0.1';
const sockets = Array.from({ length: contend ? 2 : 1 }, () => net.createServer().listen(0, host));
await Promise.all(sockets.map(server => once(server, 'listening')));
const ports = sockets.map(server => server.address().port);
await Promise.all(sockets.map(server => new Promise(resolve => server.close(resolve))));
const origin = 'http://' + host + ':' + ports[0];
const scratch = path.join(cwd, 'scratch');
fs.mkdirSync(scratch);
const children = [];
let db;
let owner;
let browser;
let output = '';
function checkpoint(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function until(check, message, ms = 60000, interval = 60) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (children.some(child => child.exitCode != null || child.signalCode)) throw new Error('Server exited unexpectedly: ' + output);
    const result = await check();
    if (result) return result;
    await delay(interval);
  }
  throw new Error(message + '\n' + output);
}
async function start() {
  output = '';
  await Promise.all(ports.map(startServer));
}
async function startServer(port) {
  const child = spawn(process.execPath, [path.resolve('node_modules/next/dist/bin/next'),
    production ? 'start' : 'dev', '-H', host, '-p', String(port)], {
    cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, TMPDIR: scratch, NODE_ENV: production ? 'production' : 'development',
      NEXT_TELEMETRY_DISABLED: '1', AI_GAME_SESSION_SECRET: secret,
      AI_GAME_SANDBOX_MODE: production ? 'required' : 'development-only',
    },
  });
  children.push(child);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', buf => {
    output = (output + buf.toString()).slice(-2000);
  });
  await until(async () => {
    try { return (await fetch('http://' + host + ':' + port + '/api/projects', { headers: { Connection: 'close' } })).ok; }
    catch { return false; }
  }, 'Server did not start');
}
async function stop() {
  await Promise.all(children.splice(0).map(async child => {
    if (child.exitCode !== null || child.signalCode) return;
    const exit = once(child, 'exit');
    // Terminate only these disposable process groups, including any Next dev helper.
    process.kill(-child.pid, 'SIGKILL');
    await exit;
  }));
}
// The standalone request client drops Secure cookies on HTTP loopback.
// Use Chromium's actual cookie handling in production without weakening the cookie.
async function createOwner() {
  if (!production) return request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } });
  browser ??= await chromium.launch();
  const page = await browser.newPage();
  await page.goto(origin);
  const send = async (url, data) => {
    const result = await page.evaluate(async ({ url, data }) => {
      const response = await fetch(url, { method: data ? 'POST' : 'GET', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
      return { status: response.status, text: await response.text() };
    }, { url, data });
    return { status: () => result.status, text: () => result.text, json: () => JSON.parse(result.text) };
  };
  return { get: url => send(url), post: (url, { data }) => send(url, data), dispose: () => page.close() };
}
async function post(url, data, expected) {
  const res = await owner.post(url, { data });
  assert.equal(res.status(), expected, (await res.text()).slice(0, 300));
  return res.json();
}
try {
  for (const name of ['workspace', 'vendor', 'node_modules', 'package.json']) {
    fs.symlinkSync(path.resolve(name), path.join(cwd, name));
  }
  const entries = production ? ['.next', 'next.config.js'] : ['app','components','lib','public','postcss.config.js',
    'tailwind.config.ts','next.config.js','tsconfig.json','instrumentation.ts'];
  for (const name of entries) {
    if (fs.existsSync(name)) fs.cpSync(name, path.join(cwd, name), {
      recursive: true, filter: f => f !== path.join('.next', 'cache'),
    });
  }
  await start();
  const times = [], testTimes = [];
  const winners = new Array(ports.length).fill(0);
  for (let i = 0; i < cycles; i++) {
    owner = await createOwner();
    const { sessionId } = await post('/api/session', { title: 'Interrupted verification' }, 200);
    const url = '/api/forge/' + sessionId;
    const root = path.join(cwd, 'user_space', sessionId);
    const file = path.join(root, 'output/agent-loop/state.json');
    await post(url, { action: 'prepare', template: 'snake', runId: null }, 200);
    const source = path.join(root, 'scripts/game.js');
    const digest = hash(source);
    const { id } = await post(url, { action: 'verify', runId: null, commandId: randomUUID() }, 202);
    const before = await until(() => {
      const state = checkpoint(file);
      if (state && ['needs-human','accepted','awaiting-approval'].includes(state.phase)) {
        throw new Error('Missed testing checkpoint: ' + JSON.stringify(state.events));
      }
      return state?.phase === 'testing' && state;
    }, 'Did not reach testing', 15000, 8);
    assert.equal(before.id, id);
    assert(before.buildId);
    if (contend) {
      // Randomize interruption only after observing a committed testing checkpoint.
      await delay(randomInt(0, 500));
      assert.equal(checkpoint(file).phase, 'testing');
    }
    await stop();
    const started = Date.now();
    console.log('Interrupted during testing', { run: id, build: before.buildId });
    await start();
    let winner;
    if (contend) {
      db ??= new (process.getBuiltinModule('node:sqlite').DatabaseSync)(
        path.join(cwd, '.gameforge/forge.sqlite'), { readOnly: true });
      const running = db.prepare("SELECT pid FROM jobs WHERE project=? AND status='running' AND epoch=2");
      winner = await until(() => running.get(sessionId)?.pid, 'No worker took over', 45000, 20);
    }
    // Deliberately do not open the project, call GET /forge or POST resume.
    const after = await until(() => {
      const state = checkpoint(file);
      if (state?.phase === 'needs-human') throw new Error(JSON.stringify(state.events));
      return state?.phase === 'awaiting-approval' && state;
    }, 'Verification did not recover without a resume request', 65000);
    times.push(Date.now() - started);
    for (const field of ['id','buildId','createdAt','deadlineAt','inputsSha','contractSha','htmlSha']) {
      assert.equal(after[field], before[field], field + ' changed on recovery');
    }
    assert.equal(after.modelCalls, 0);
    assert.equal(after.takeovers, 1);
    assert.equal(after.runner, before.runner);
    assert.match(after.reportSha, /^[a-f0-9]{64}$/);
    assert.equal(after.tests.length, 1);
    assert.equal(after.tests[0].status, 'passed');
    assert.equal(after.tests[0].buildId, before.buildId);
    assert.equal(hash(source), digest);
    assert.equal(after.events.filter(e => e.phase === 'awaiting-approval').length, 1);
    const data = await (await owner.get(url)).json();
    assert.equal(data.state.id, id);
    assert.equal(data.report.runId, after.tests[0].reportId);
    assert.equal(data.running, false);
    assert.equal(data.execution, 2, 'More than one process took over');
    assert.equal(after.revision, before.revision + 3, 'Unexpected recovery transition count');
    assert.equal(data.state.revision, after.revision);
    testTimes.push(data.report.durationMs);
    if (contend) {
      const job = db.prepare('SELECT status,epoch,run FROM jobs WHERE project=?').get(sessionId);
      assert.equal(job.status, 'idle');
      assert.equal(job.run, id);
      assert.equal(job.epoch, 2);
      const matched = children.findIndex(child => child.pid === winner);
      assert(matched >= 0, 'Unexpected worker identity');
      winners[matched]++;
    }
    console.log('Recovered original run with one passing report', { cycle: i + 1, ms: times.at(-1) });
    await owner.dispose();
    owner = undefined;
  }
  if (contend) {
    const remaining = db.prepare('SELECT count(*) AS count FROM sandbox_runs');
    await until(() => remaining.get().count === 0 &&
      !fs.readdirSync(scratch).some(file => file.startsWith('ai-game-sandbox-')),
      'Interrupted sandbox was not reclaimed', 30000, 250);
    console.log('No abandoned sandbox handles or staging directories');
  }
  times.sort((a, b) => a - b);
  testTimes.sort((a, b) => a - b);
  const index = Math.ceil(times.length * 0.95) - 1;
  console.log({ cycles, processes: ports.length, ...(contend ? { winners } : {}),
    p95RestartToReviewMs: times[index], p95TestMs: testTimes[index] });
} finally {
  db?.close();
  await owner?.dispose();
  await browser?.close();
  await stop();
  fs.rmSync(cwd, { recursive: true, force: true });
}
