// Run from a checkout with Node 22.16+ and --experimental-strip-types.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { inflateRawSync, crc32 } from 'node:zlib';
import { request } from 'playwright';
import { startStudio } from '../../../../__tests__/studio-server.ts';

process.chdir(fileURLToPath(new URL('../../../../', import.meta.url)));
const { values: args } = parseArgs({ options: {
  template: { type: 'string' }, design: { type: 'string' }, source: { type: 'string' },
  model: { type: 'string' }, goal: { type: 'string' }, fixture: { type: 'boolean' },
  'allow-local-browser': { type: 'boolean' },
} });
// Model ids with an `iagent/` prefix are routed to the iAgent gateway.
const providerName = args.model && !args.fixture
  ? (/^iagent\//i.test(args.model) ? 'iagent' : 'deepseek') : undefined;
const key = providerName
  ? process.env[providerName === 'iagent' ? 'IAUTO_API_KEY' : 'DEEPSEEK_API_KEY'] : undefined;
const baseUrl = providerName === 'iagent'
  ? (process.env.IAUTO_BASE_URL || 'https://iagent.iauto.com/v1') : undefined;
delete process.env.DEEPSEEK_API_KEY;
delete process.env.IAUTO_API_KEY;
const mode = args.fixture ? 'fixture' : args.model ? 'develop' : 'verify';
const image = process.env.AI_GAME_SANDBOX_IMAGE || '';
const sha = data => createHash('sha256').update(data).digest('hex');
const run = randomUUID();
const dir = path.resolve('.gameforge/runs', run);
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
console.log(dir);
const summary = { run, mode, started: new Date().toISOString(), node: process.version,
  status: 'started' };
let studio, client, provider, stage = 'preflight';
function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
function save(name, data) {
  const content = Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  check(!key || !content.includes(key), 'Credential detected in output');
  fs.writeFileSync(path.join(dir, name), content, { mode: 0o600, flag: 'wx' });
}
function event(name, fields = {}) {
  stage = name;
  const line = JSON.stringify({ at: new Date().toISOString(), stage, ...fields });
  fs.appendFileSync(path.join(dir, 'events.jsonl'), line + '\n', { mode: 0o600 });
  console.log(line);
}
async function call(url, method = 'GET', data, expected = 200, binary = false) {
  const response = await client.fetch(url, { method, data, maxRedirects: 0, timeout: 45000 });
  try {
    check(response.status() === expected, method + ' ' + url.split('?')[0] + ' HTTP ' + response.status());
    return binary ? await response.body() : await response.json();
  } finally { await response.dispose(); }
}
function verifyZip(zip, html) {
  check(zip.readUInt32LE(0) === 0x04034b50, 'ZIP header invalid');
  const method = zip.readUInt16LE(8);
  const end = 30 + zip.readUInt16LE(26);
  check([0, 8].includes(method) && zip.subarray(30, end).toString() === 'index.html', 'ZIP entry invalid');
  const start = end + zip.readUInt16LE(28);
  const entry = zip.subarray(start, start + zip.readUInt32LE(18));
  const bytes = method === 8 ? inflateRawSync(entry, { maxOutputLength: html.length }) : entry;
  check(bytes.equals(html) && crc32(bytes) === zip.readUInt32LE(14) &&
    zip.readUInt32LE(22) === html.length, 'ZIP does not contain the tested HTML');
}
async function fixture() {
  const starter = fs.readFileSync('workspace/templates/snake/game.js', 'utf8');
  let calls = 0;
  provider = http.createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer fixture-key-only' || req.url !== '/v1/chat/completions') {
      return res.writeHead(403).end();
    }
    let text = '';
    for await (const chunk of req) text += chunk;
    const prompt = JSON.parse(text).messages.at(-1).content;
    if (++calls > 2 || (calls === 2 && !/Failure evidence:\s+failed:[\s\S]*direction/.test(prompt))) {
      return res.writeHead(400).end();
    }
    const content = calls === 1 ? starter.replace("this.input.justPressed('ArrowUp')", "this.input.justPressed('KeyQ')")
      : starter.replace("'SNAKE'", "'MOON TRAIL'");
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { total_tokens: 3600 } }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  return provider.address().port;
}
try {
  summary.commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  summary.dirty = !!execFileSync('git', ['status', '--porcelain']).length;
  check(!!args.template !== !!args.design, 'Choose exactly one of --template or --design');
  if (args.template) check(['snake', '2048', 'breakout', 'tetris'].includes(args.template), 'Unsupported template');
  check(!args.fixture || (args.template === 'snake' && !args.source && !args.model && !args.goal), 'Fixture requires only --template snake');
  check(!args.design || args.source || args.model, 'Custom design needs --source or --model');
  check(Boolean(args.goal) === Boolean(args.model) && args.model !== '' && args.goal !== '', 'Supply --model and --goal together');
  check(!process.env.AI_GAME_DURABLE_ROOT && process.env.AI_GAME_DURABLE_VERIFY !== '1', 'Run outside the shared durable queue');
  const goal = args.fixture ? 'Rename the menu to MOON TRAIL and preserve all controls.' :
    args.goal && fs.readFileSync(args.goal, 'utf8').trim();
  if (args.model) {
    check(providerName === 'iagent'
      ? /^iagent\/[a-z0-9._\/-]{1,90}$/i.test(args.model)
      : /^deepseek-[a-z0-9._-]{1,91}$/i.test(args.model), 'Specify a supported model ID');
    check(goal.length >= 8 && goal.length <= 2000, 'Goal must be 8–2000 characters');
    check(key?.trim() && key.length <= 512,
      providerName === 'iagent' ? 'Missing or invalid IAUTO_API_KEY' : 'Missing or invalid DEEPSEEK_API_KEY');
  }
  if (goal) save('goal.txt', goal);
  if (image) {
    check(/^(sha256:|[a-z0-9./_:-]+@sha256:)[a-f0-9]{64}$/.test(image), 'Use a pinned image digest');
    execFileSync('docker', ['image', 'inspect', image], { stdio: 'ignore', timeout: 15000 });
  } else {
    check(process.env.AI_GAME_SANDBOX_MODE !== 'required' && process.env.NODE_ENV !== 'production',
      'A pinned Docker sandbox is required');
    check(!(args.source || args.model) || args['allow-local-browser'], 'Use pinned Docker or explicitly authorize development Chromium');
  }
  Object.assign(summary, { template: args.template, model: args.model, provider: providerName,
    baseUrl, sandbox: image || 'development-only' });
  event('deploy');
  studio = await startStudio(args.fixture ? await fixture() : undefined, image);
  client = await request.newContext({ baseURL: studio.origin, extraHTTPHeaders: { Origin: studio.origin } });
  event('create');
  const { sessionId } = await call('/api/session', 'POST', { template: args.template });
  check(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(sessionId), 'Invalid session');
  summary.sessionId = sessionId;
  const project = path.join(studio.cwd, 'user_space', sessionId);
  const designFile = path.join(project, 'game.design.json');
  if (args.design) {
    const bytes = fs.readFileSync(args.design);
    check(bytes.length <= 64000 && (!key || !bytes.includes(key)), 'Invalid design input');
    fs.writeFileSync(designFile, bytes, { flag: 'wx', mode: 0o600 });
  }
  const design = fs.readFileSync(designFile);
  save('game.design.json', design);
  summary.designSha = sha(design);
  summary.manualReview = JSON.parse(design).acceptance.filter(item => item.mode === 'manual').map(item => item.title);
  const sourceURL = '/api/source/' + sessionId;
  const initial = await call(sourceURL);
  let revision = initial.revision;
  if (args.source) {
    const source = fs.readFileSync(args.source, 'utf8');
    save('input.js', source);
    ({ revision } = await call(sourceURL, 'PUT', { source, revision }));
  }
  const endpoint = '/api/forge/' + sessionId;
  event('submit', { mode });
  const commandId = randomUUID();
  const command = { commandId, runId: null, sourceRevision: revision, action: mode === 'verify' ? 'verify' : 'develop' };
  if (mode !== 'verify') Object.assign(command, { goal, model: args.model || 'fixture',
    apiKey: args.fixture ? 'fixture-key-only' : key, ...(baseUrl ? { baseUrl } : {}) });
  const { id } = await call(endpoint, 'POST', command, 202);
  Object.assign(summary, { commandId, runId: id, inputRevision: revision });
  const deadline = Date.now() + 330000;
  let snapshot, last;
  do {
    await delay(600);
    snapshot = await call(endpoint);
    const { state } = snapshot;
    check(state?.id === id, 'Unexpected run identity');
    if (last !== state.revision) {
      last = state.revision;
      event(state.phase, { revision: last, modelCalls: state.modelCalls, tokensUsed: state.tokensUsed });
    }
    if (Date.now() > deadline) {
      await call(endpoint, 'POST', { action: 'stop', commandId: randomUUID(), runId: id });
      throw new Error('Run timed out');
    }
  } while (snapshot.running);
  const { state, report } = snapshot;
  Object.assign(summary, { phase: state.phase, modelCalls: state.modelCalls, tokensUsed: state.tokensUsed,
    buildId: state.buildId, reportId: state.reportId, tests: state.tests, lastFailure: state.lastFailure });
  save('workflow.json', state);
  for (const test of state.tests || []) {
    check(/^[a-f0-9-]{36}$/.test(test.reportId), 'Invalid report ID');
    const evidence = await call(endpoint + '?report=' + test.reportId);
    save('report-' + test.reportId + '.json', evidence);
    for (const scenario of evidence.scenarios) {
      if (!scenario.screenshot || !/^[a-z0-9_-]{1,64}$/i.test(scenario.id)) continue;
      const url = endpoint + '?report=' + test.reportId + '&screenshot=' + scenario.id;
      save(test.reportId + '-' + scenario.id + '.jpg', await call(url, 'GET', undefined, 200, true));
    }
  }
  const live = await call(sourceURL);
  save('game.js', live.source);
  check(state.phase === 'awaiting-approval' && !state.staged && report?.status === 'passed', 'No verified candidate');
  check(state.activeSha === sha(live.source) && report.runId === state.reportId &&
    report.contractSha256 === state.contractSha && state.tests.at(-1).buildId === state.buildId, 'Evidence mismatch');
  if (args.fixture) check(state.tests.map(t => t.status).join() === 'failed,passed' && state.modelCalls === 2, 'Expected one repair');
  event('download');
  const download = '/api/builds/' + sessionId + '/' + state.buildId + '/download?format=';
  const html = await call(download + 'html', 'GET', undefined, 200, true);
  const zip = await call(download + 'zip', 'GET', undefined, 200, true);
  const preview = await call('/api/preview/' + sessionId + '?build=' + state.buildId, 'GET', undefined, 200, true);
  check(sha(html) === state.htmlSha && sha(html) === report.gameSha256 && html.equals(preview), 'Preview or HTML mismatch');
  verifyZip(zip, html);
  save('index.html', html);
  save('game.zip', zip);
  Object.assign(summary, { status: 'awaiting-approval', htmlSha: sha(html), zipSha: sha(zip) });
  event('verified');
} catch (err) {
  summary.status = 'failed';
  summary.failedStage = stage;
  summary.error = (key ? String(err.message).replaceAll(key, '[redacted]') : String(err.message)).split('\n')[0].slice(0, 180);
  console.error(summary.error);
  process.exitCode = 1;
} finally {
  summary.finished = new Date().toISOString();
  try {
    save('summary.json', summary);
  } finally {
    provider?.closeAllConnections();
    provider?.close();
    await Promise.all([client?.dispose(), studio?.close()]);
  }
}
