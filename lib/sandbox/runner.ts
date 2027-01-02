import { CONFIG } from '@/lib/config';
import { store } from '@/lib/agent-loop/job-store';
import { execFile, spawn } from 'child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { SandboxDispatchStore } from './dispatch-store.mjs';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { parseGameTestContract, type GameTestContract } from '@/lib/runtime/game-contract';
import { aggregateQualityStatus, formatQualityReport, type QualityReport } from '@/lib/runtime/quality-evaluator';
import { validateWorkspacePath } from '@/lib/security/validation';
import { runGameQuality } from '@/lib/runtime/quality-runner';
import { evidenceIdentity } from '@/lib/runtime/evidence-identity';
import { clearPlaytestRunActive, markPlaytestRunActive, prunePlaytestArtifacts } from '@/lib/runtime/playtest-retention';
import { sandboxDirectory, sandboxLabel } from './cleanup';

export type SandboxMode = 'required' | 'development-only';
export function sandboxMode(): SandboxMode {
  const configured = process.env.AI_GAME_SANDBOX_MODE;
  if (configured && configured !== 'required' && configured !== 'development-only') {
    throw new Error('Invalid AI_GAME_SANDBOX_MODE; fail closed');
  }
  if (configured === 'development-only' && process.env.NODE_ENV === 'production') {
    throw new Error('Unisolated browser testing is forbidden in production');
  }
  return configured === 'required' ? 'required' :
    configured === 'development-only' ? 'development-only' :
      (process.env.NODE_ENV === 'production' ? 'required' : 'development-only');
}

const IMAGE = /^(?:sha256:[0-9a-f]{64}|[a-z0-9][a-z0-9./_:-]*@sha256:[0-9a-f]{64})$/;
export function imageReference(value: string | undefined): string {
  if (!value || !IMAGE.test(value)) {
    throw new Error('Isolated runner requires a locally cached immutable image SHA-256. Refusing a mutable tag.');
  }
  return value;
}
/** No shell, host networking, Docker socket, project mount or privileged mode. */
export function sandboxDockerArgs(image: string, name: string, staging: string): string[] {
  imageReference(image);
  if (!/^ai-game-[a-f0-9]{32}$/.test(name)) throw new Error('Invalid container name');
  if (!path.isAbsolute(staging) || !fs.statSync(staging).isDirectory()) {
    throw new Error('Invalid staging directory');
  }
  return [
    'run', '--rm', '--init', '--pull=never', '--name', name,
    '--label=' + sandboxLabel + '=' + name,
    '--network=none', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--pids-limit=96',
    '--memory=768m', '--memory-swap=768m', '--cpus=1.0',
    '--shm-size=128m', '--user=10001:10001',
    '--tmpfs=/tmp:rw,noexec,nosuid,size=96m,mode=1777',
    '--env=HOME=/tmp',
    '--mount', 'type=bind,source=' + staging + ',target=/input,readonly',
    image,
  ];
}
export interface IsolatedQualityRequest {
  workspaceRoot: string;
  html: string;
  contract: GameTestContract;
  signal?: AbortSignal;
  forceIsolation?: boolean;
  captureFailures?: boolean;
  /** Host-supplied evidence identity context; never worker-controlled. */
  taskId?: string;
  attempt?: number;
  sourceSha?: string;
}
export interface SandboxExecutionResult {
  report: QualityReport;
  reportPath: string;
  text: string;
  isolated: boolean;
}
export interface SandboxAdapter {
  run(args: string[], name: string, signal?: AbortSignal): Promise<string>;
}

function runDockerProcess(args: string[], name: string, signal?: AbortSignal, managed = false): Promise<string> {
  return new Promise((resolve, reject) => {
    let aborted = false;
    let stdout = '', stderr = '', settled = false, timedOut = false;
    let forceKill: ReturnType<typeof setTimeout> | undefined;
    const child = spawn('docker', args, { shell: false, stdio: ['ignore','pipe','pipe'],
      env: process.env });
    const cleanup = () => {
      signal?.removeEventListener('abort', abort);
      clearTimeout(timeout);
      if (forceKill) clearTimeout(forceKill);
    };
    const abort = () => {
      if (!settled && !aborted) {
        aborted = true;
        child.kill('SIGTERM');
        forceKill = setTimeout(() => child.kill('SIGKILL'), 2000);
        // A managed slot must not have a late asynchronous rm targeting its next owner.
        if (!managed) {
          const rm = spawn('docker', ['rm', '-f', name], { shell: false, stdio: 'ignore' });
          rm.on('error', () => {});
        }
      }
    };
    const timeout = setTimeout(() => { timedOut = true; abort(); }, CONFIG.sandbox.timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.on('data', (chunk: Buffer) => {
      if (aborted) return;
      stdout += chunk.toString('utf8');
      if (Buffer.byteLength(stdout) > CONFIG.sandbox.maxProtocolBytes) abort();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2_000);
    });
    child.on('error', err => {
      settled = true; cleanup(); reject(new Error('Docker runner unavailable: ' + err.message));
    });
    child.on('close', code => {
      if (settled) return;
      settled = true; cleanup();
      if (signal?.aborted) return reject(new Error('Isolated run cancelled'));
      if (timedOut) return reject(new Error('Isolated run exceeded 40 seconds'));
      if (Buffer.byteLength(stdout) > CONFIG.sandbox.maxProtocolBytes) return reject(new Error('Worker output too large'));
      if (code !== 0) return reject(new Error('Isolated worker failed (' + code + '): ' + stderr.slice(-300)));
      resolve(stdout);
    });
  });
}
// Defer access to execFile until the real Docker management path executes.
const dockerCommand = (file: string, args: string[], options: {timeout:number;maxBuffer:number;encoding?:'utf8'}) =>
  promisify(execFile)(file,args,{...options,encoding:'utf8'});
async function slotContainer(name: string): Promise<string | null> {
  if (!/^ai-game-[a-f0-9]{32}$/.test(name)) throw new Error('Invalid sandbox slot name');
  const { stdout } = await dockerCommand('docker', ['ps','-aq','--no-trunc','--filter','name=^/'+name+'$'], {
    timeout: 5000, maxBuffer: 4096, encoding: 'utf8',
  });
  const id = stdout.trim();
  if (!id) return null;
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Ambiguous sandbox slot container');
  return id;
}
/** Only reconcile the exact owned name, then operate on its immutable container ID. */
async function reconcileSlot(name: string): Promise<void> {
  const id = await slotContainer(name);
  if (id) {
    const { stdout } = await dockerCommand('docker', ['inspect','--format','{{index .Config.Labels "ai.gameforge.slot"}}',id], {timeout:5000,maxBuffer:4096,encoding:'utf8'});
    if (stdout.trim()!==name) throw new Error('Unowned container at sandbox slot; refusing removal');
    // Docker refuses force-removal of some paused containers. Unpause only this ID.
    try { await dockerCommand('docker', ['unpause',id], {timeout:5000,maxBuffer:4096}); }
    catch { /* it may already be unpaused or removed */ }
    try { await dockerCommand('docker', ['rm','-f',id], {timeout:5000,maxBuffer:4096}); }
    catch { /* absence is checked independently; never infer it from rm failure */ }
  }
  if (await slotContainer(name)) throw new Error('Sandbox slot is not empty; refusing reuse');
}
async function runDocker(args: string[], name: string, signal?: AbortSignal): Promise<string> {
  const root = process.env.AI_GAME_DURABLE_ROOT;
  if (!root) {
    if (process.env.AI_GAME_DURABLE_VERIFY === '1') throw new Error('Durable sandbox dispatch volume required');
    return runDockerProcess(args,name,signal);
  }
  // All real isolated calls (Forge, agent and manual jobs) use this same path.
  // Keep the bounded legacy behavior when a deployment has not opted into Durable Verify.
  const store = new SandboxDispatchStore(root, {
    maxConcurrent:CONFIG.sandbox.maxConcurrent,maxQueued:CONFIG.sandbox.maxQueued,
  });
  const ticket = crypto.randomUUID();
  let slot: {slot:number;name:string;recovered:boolean} | null = null;
  let registered = false;
  try {
    if (signal?.aborted) throw new Error('Isolated run cancelled');
    store.register(ticket); registered = true;
    const until = Date.now()+CONFIG.sandbox.dispatchWaitMs;
    do {
      if (signal?.aborted) throw new Error('Isolated run cancelled');
      slot = store.claim(ticket);
      if (slot) break;
      await delay(100, undefined, {signal});
    } while (Date.now()<until);
    if (!slot) throw new Error('Sandbox dispatch wait deadline exceeded');
    // Same stable name for every epoch: the Docker daemon itself forbids two
    // simultaneous containers occupying that slot, even if a dead CLI was delayed.
    await reconcileSlot(slot.name);
    if (signal?.aborted) throw new Error('Isolated run cancelled');
    const index = args.indexOf('--name');
    if (index<0 || args[index+1]!==name) throw new Error('Invalid sandbox dispatch arguments');
    const actual = [...args]; actual[index+1] = slot.name;
    actual.splice(1,0,'--label','ai.gameforge.slot='+slot.name);
    return await runDockerProcess(actual,slot.name,signal,true);
  } finally {
    try {
      if (slot) {
        // The reservation remains durable if the daemon cannot prove absence.
        await reconcileSlot(slot.name);
        store.release(ticket);
      } else if (registered) store.withdraw(ticket);
    } finally { store.close(); }
  }
}
export const defaultSandboxAdapter: SandboxAdapter = { run: runDocker };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function digest(value: string) { return crypto.createHash('sha256').update(value).digest('hex'); }

export function verifyWorkerReport(raw: unknown, contract: GameTestContract, html: string, runId: string): QualityReport {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Malformed worker response');
  const envelope = raw as { protocol?: unknown; report?: unknown };
  const report = envelope.report as QualityReport | null;
  if (envelope.protocol !== 1 || !report || report.schemaVersion !== 1 ||
      report.runId !== runId || report.contractName !== contract.name ||
      report.contractSha256 !== digest(JSON.stringify(contract)) ||
      report.gameSha256 !== digest(html) ||
      report.seed !== contract.seed || !UUID.test(report.runId) ||
      !Number.isFinite(report.durationMs) || report.durationMs < 0 || report.durationMs > 60_000 ||
      typeof report.startedAt !== 'string' ||
      !Array.isArray(report.scenarios) || report.scenarios.length !== contract.scenarios.length) {
    throw new Error('Untrusted worker report metadata does not match submitted job');
  }
  for (let i = 0; i < report.scenarios.length; i++) {
    const s = report.scenarios[i], expected = contract.scenarios[i];
    if (!s || s.id !== expected.id || s.screenshot !== undefined ||
        !['passed','failed','incomplete'].includes(s.status) ||
        !Array.isArray(s.pageErrors) || s.pageErrors.length > 20 ||
        s.pageErrors.some(e => typeof e !== 'string' || e.length > 400) ||
        !Array.isArray(s.trace) || s.trace.length > expected.actions.length ||
        s.trace.some((step, index) => !step || step.index !== index ||
          JSON.stringify(step.action) !== JSON.stringify(expected.actions[index]) ||
          !step.state || typeof step.state !== 'object' || Array.isArray(step.state)) ||
        (s.status === 'passed' && s.trace.length !== expected.actions.length) ||
        (s.failure !== undefined && (s.status === 'passed' || typeof s.failure !== 'string')) ||
        !Array.isArray(s.checks) || s.checks.length > expected.assertions.length ||
        s.checks.some((c, index) => !c || typeof c.passed !== 'boolean' ||
          typeof c.detail !== 'string' || c.detail.length > 400 ||
          JSON.stringify(c.assertion) !== JSON.stringify(expected.assertions[index])) ||
        (s.status === 'passed' && (s.checks.length !== expected.assertions.length ||
          s.checks.some(c => !c.passed) || s.pageErrors.length))) {
      throw new Error('Untrusted worker scenario failed integrity validation');
    }
  }
  if (report.status !== aggregateQualityStatus(report.scenarios)) {
    throw new Error('Worker reported inconsistent overall status');
  }
  return report;
}
/** The worker returns bounded bytes only. It can never choose an output path. */
function saveCaptures(root: string, report: QualityReport, input: unknown) {
  if (input === undefined) return;
  if (!Array.isArray(input) || input.length > 2) throw new Error('Invalid worker captures');
  const seen = new Set<string>();
  const images = input.map(capture => {
    const scenario = report.scenarios.find(s => s.id === capture?.scenario);
    if (!scenario || seen.has(scenario.id) || scenario.status === 'passed' || !/^[a-zA-Z0-9_-]{1,64}$/.test(scenario.id) ||
        typeof capture.jpeg !== 'string' || capture.jpeg.length > 4 * Math.ceil(CONFIG.sandbox.maxFailureImageBytes / 3)) {
      throw new Error('Invalid worker capture');
    }
    const data = Buffer.from(capture.jpeg, 'base64');
    if (data.toString('base64') !== capture.jpeg || data.length < 4 || data.length > CONFIG.sandbox.maxFailureImageBytes ||
        data.readUInt16BE(0) !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) {
      throw new Error('Invalid worker JPEG');
    }
    seen.add(scenario.id);
    return { scenario, data, relative: 'output/playtests/' + report.runId + '-' + scenario.id + '.jpg' };
  });
  for (const { scenario, data, relative } of images) {
    const file = validateWorkspacePath(relative, root, true);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
    scenario.screenshot = relative;
  }
}
function saveReport(root: string, report: QualityReport): string {
  const relative = 'output/playtests/' + report.runId + '.json';
  const target = validateWorkspacePath(relative, root, true);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = target + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, target);
  } finally { fs.rmSync(tmp, { force: true }); }
  return relative;
}
export async function runIsolatedQuality(
  request: IsolatedQualityRequest,
  adapter: SandboxAdapter = defaultSandboxAdapter,
): Promise<SandboxExecutionResult> {
  const contract = parseGameTestContract(request.contract);
  if (request.signal?.aborted) throw new Error('Isolated run cancelled');
  if (Buffer.byteLength(request.html, 'utf8') > CONFIG.sandbox.maxHtmlBytes) {
    throw new Error('Game HTML exceeds isolated worker 1 MB budget');
  }
  const isolated = sandboxMode() === 'required' || !!request.forceIsolation;
  const image = isolated ? imageReference(process.env.AI_GAME_SANDBOX_IMAGE) : '';
  const db = store();
  const token = crypto.randomUUID();
  const lost = new AbortController();
  const signal = request.signal ? AbortSignal.any([lost.signal, request.signal]) : lost.signal;
  let renewal: NodeJS.Timeout | undefined;
  try {
    let acquired = db.joinQualityQueue(token);
    while (!acquired) {
      await delay(CONFIG.sandbox.slotPollMs, undefined, { signal });
      acquired = db.claimQualitySlot(token);
    }
    renewal = setInterval(() => {
      try {
        if (!db.renewQualitySlot(token)) lost.abort();
      } catch { lost.abort(); }
    }, CONFIG.forge.heartbeatMs);
    renewal.unref();
    if (!isolated) {
      const result = await runGameQuality({ ...request, contract, signal });
      return { ...result, isolated: false };
    }
    return await runContainer({ ...request, contract, signal }, adapter, image);
  } catch (err) {
    if (signal.aborted) throw new Error('Isolated run cancelled');
    throw err;
  } finally {
    clearInterval(renewal);
    db.leaveQualityQueue(token);
  }
}

async function runContainer(request: IsolatedQualityRequest, adapter: SandboxAdapter, image: string) {
  const { contract } = request;
  const runId = crypto.randomUUID();
  const name = 'ai-game-' + runId.replace(/-/g, '');
  const privateRoot = sandboxDirectory(runId);
  const db = adapter === defaultSandboxAdapter ? store() : undefined;
  let finished = false;
  fs.mkdirSync(privateRoot, { mode: 0o700 });
  try {
    db?.trackSandbox(runId, privateRoot);
    const staging = path.join(privateRoot, 'input');
    fs.mkdirSync(staging);
    fs.chmodSync(staging, 0o755); // needs to be traversable by non-root container user
    fs.writeFileSync(path.join(staging, 'job.json'), JSON.stringify({
      schemaVersion: 1, runId, html: request.html, contract, captureFailures: request.captureFailures === true,
    }), { flag: 'wx', mode: 0o644 });
    const stdout = await adapter.run(sandboxDockerArgs(image, name, staging), name, request.signal);
    finished = true;
    if (Buffer.byteLength(stdout) > CONFIG.sandbox.maxProtocolBytes) throw new Error('Sandbox protocol exceeded output budget');
    if (request.signal?.aborted) throw new Error('Isolated run cancelled');
    const response = JSON.parse(stdout);
    const report = verifyWorkerReport(response, contract, request.html, runId);
    report.identity = evidenceIdentity({
      taskId: request.taskId, attempt: request.attempt, sourceSha: request.sourceSha,
      html: request.html, seed: contract.seed, isolated: true, image,
    });
    markPlaytestRunActive(request.workspaceRoot, runId);
    try {
      if (request.captureFailures || contract.captureScreenshots) saveCaptures(request.workspaceRoot, report, response.captures);
      const reportPath = saveReport(request.workspaceRoot, report);
      prunePlaytestArtifacts(request.workspaceRoot, CONFIG.sandbox.playtestArtifactLimit, [runId]);
      return { report, reportPath, isolated: true, text: formatQualityReport(report, reportPath) };
    } finally {
      clearPlaytestRunActive(request.workspaceRoot, runId);
    }
  } finally {
    try {
      fs.rmSync(privateRoot, { recursive: true, force: true });
      if (finished) db?.forgetSandbox(runId);
    } finally {
      if (!finished || fs.existsSync(privateRoot)) db?.deferSandboxCleanup(runId);
    }
  }
}
