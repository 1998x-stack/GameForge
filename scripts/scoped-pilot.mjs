/** Trusted local CLI. One explicit authorization per new, private pilot. */
import fs from 'node:fs';
import { frozenMission } from '../lib/game-environment/mission-001.mjs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { ScopedCandidateStore } from '../lib/agent-loop/scoped-candidate.mjs';
import { ModelOperationStore } from '../lib/agent-loop/model-operation-store.mjs';
import {
  createPiPatchTransport,
  executeScopedPatch,
  prepareScopedPatchRequest,
  PI_MODEL,
} from '../lib/agent-loop/scoped-model-executor.mjs';

const [mode, root, permission] = process.argv.slice(2);
const split = mode === 'mission-001' && permission === '--authorize-two-scoped-calls';
const maxCalls = split ? 2 : 1;
if (
  !['resume-input', 'movement-regression', 'mission-001'].includes(mode) ||
  !path.isAbsolute(root) ||
  (!split && permission !== '--authorize-one-iagent-call')
)
  throw Error('Expected task <new absolute private directory> --authorize-one-iagent-call');
// Pin the environment variable reference as well as the endpoint. Never
// evaluate Pi command substitutions or echo configuration parse errors.
let provider;
try {
  provider = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.pi/agent/models.json'), 'utf8')).providers.iagent;
  if (
    provider.api !== 'openai-completions' || provider.authHeader!==true ||
    !provider.models.some((m) => m.id === PI_MODEL) ||
    typeof provider.apiKey!=='string' ||
    createHash('sha256').update(provider.apiKey).digest('hex') !== 'c0bbbc490bed9f0699c693b953bd6ba789ba5077f156e2f8256a82de721ec3ce'
  ) throw Error();
} catch {
  throw Error('Incompatible Pi configuration');
}
const apiKey = process.env[provider.apiKey.slice(1)];
const diagnostics = [];
const transport = createPiPatchTransport({
  baseUrl: provider.baseUrl,
  apiKey,
  diagnostic: (event) => {
    diagnostics.push({ ...event, at: Date.now() });
    console.error(JSON.stringify(event));
  },
});
const git = (ref) => execFileSync('git', ['rev-parse', ref], { encoding: 'utf8', timeout: 3000 }).trim();
const mission = frozenMission();
const files = mission.files;
if (mode === 'movement-regression')
  files[0].text = files[0].text.replace('keys.add(event.code)', 'void event.code');
const goal =
  mode === 'mission-001'
    ? mission.goal +
      ' Preserve every existing export and support deterministic GEP restoration in all phases. During windup stay still; during charge travel along the original direction for 30 ticks unless blocked. On first contact damage once; do not stop on player contact. Return to chase on expiry of recovery. Make the windup visually obvious in browser.mjs. Include unchanged precondition digests exactly.'
    : mode === 'movement-regression'
      ? 'Real Docker browser verification passed startup but ArrowRight failed to move the player after focusing the canvas. Repair input handling in browser.mjs only. Preserve all other game and button behavior. Return the complete replacement file with the exact hashes as JSON, no code fences.'
      : 'Fix keyboard movement immediately after clicking Resume or Restart, even while a button is focused. Keep Space and Enter activating focused buttons, and preserve keyboard attacks when focus returns to the game. Preserve all unrelated behavior. Edit only browser.mjs. Return complete replacement text and the exact supplied hashes, JSON only without code fences.';
fs.mkdirSync(root, { mode: 0o700 });
const store = new ScopedCandidateStore(root),
  ledger = new ModelOperationStore(root);
const runId = randomUUID(),
  projectId = randomUUID(),
  operationId = randomUUID(),
  startedAt = Date.now(),
  deadlineAt = startedAt + (split ? 900000 : 600000);
const metadata = {
  task: mode,
  contractSha: mode === 'mission-001' ? mission.contractSha : undefined,
  runId,
  projectId,
  operationId,
  startedAt,
  deadlineAt,
  commit: git('HEAD'),
  tree: git('HEAD^{tree}'),
  node: process.version,
  provider: 'iagent',
  model: PI_MODEL,
  maxCalls,
  maxTokens: 60000,
  maxOutputTokens: 32000,
  cost: null,
};
try {
  store.createRun({
    runId,
    projectId,
    deadlineAt,
    files,
    writePaths: mode === 'mission-001' ? mission.writePaths : ['browser.mjs'],
  });
  ledger.createRun({ runId, projectId, deadlineAt, maxCalls, tokenBudget: metadata.maxTokens * maxCalls });
  const lease = store.claim(runId, projectId, randomUUID(), 30000);
  const turnRequest = (lineTarget) =>
    prepareScopedPatchRequest(store, lease, {
      ...(lineTarget ? { lineTarget } : {}),
      goal: lineTarget
        ? mission.goal.split('Return JSON only.')[0] +
          (lineTarget === 'core.mjs'
            ? 'Implement simulation and snapshots only. Preserve existing exports. Visible stationary warning then movement until blocked or 30 ticks. Deal contact damage without stopping on player contact. On expiry of recovery return to chase. Rendering is a separate turn. Use concise original line range replacements.'
            : 'Implement rendering only for the Charger in the supplied core. Clearly distinguish enemies and show visible warning throughout windup. Preserve controls. Use concise original line range replacements.')
        : goal,
      model: PI_MODEL,
      maxTokens: metadata.maxTokens,
      maxOutputTokens: metadata.maxOutputTokens,
    });
  const request = turnRequest(split ? 'core.mjs' : undefined);
  fs.writeFileSync(path.join(root, 'run.json'), JSON.stringify({ ...metadata, sourceSha: request.baseSha }), {
    flag: 'wx',
    mode: 0o600,
  });
  const stop = new AbortController();
  const heartbeat = setInterval(() => {
    try {
      store.renew(lease, 30000);
    } catch {
      stop.abort();
    }
  }, 5000);
  try {
    const dispatch = (operationId, request) =>
      executeScopedPatch({
        store,
        lease,
        ledger,
        operationId,
        request,
        transport,
        authorized: true,
        secrets: [apiKey],
        signal: stop.signal,
      });
    const steps = [];
    let result = await dispatch(operationId, request);
    steps.push({ operationId, result });
    if (split && result.state === 'applied' && !stop.signal.aborted) {
      const second = randomUUID();
      const rendering = turnRequest('browser.mjs');
      fs.writeFileSync(
        path.join(root, 'render-operation.json'),
        JSON.stringify({ operationId: second, baseSha: rendering.baseSha }),
        { flag: 'wx', mode: 0o600 },
      );
      result = await dispatch(second, rendering);
      steps.push({ operationId: second, result });
    }
    const summary = {
      steps,
      ...metadata,
      sourceSha: request.baseSha,
      endedAt: Date.now(),
      diagnostics,
      result,
      usage: ledger.status(runId),
    };
    fs.writeFileSync(path.join(root, 'outcome.json'), JSON.stringify(summary), { flag: 'wx', mode: 0o600 });
    if (result.state === 'applied') {
      const snapshot = store.read(lease);
      fs.writeFileSync(path.join(root, 'candidate.json'), JSON.stringify(snapshot), {
        flag: 'wx',
        mode: 0o600,
      });
    }
    console.log(JSON.stringify(summary));
    if (result.state !== 'applied') process.exitCode = 1;
  } finally {
    clearInterval(heartbeat);
  }
} finally {
  store.close();
  ledger.close();
}
