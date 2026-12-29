/** Trusted local CLI. One explicit authorization per new, private pilot. */
import fs from 'node:fs';
import { repairInput } from '../lib/agent-loop/pilot-repair.mjs';
import { createScopedBuild } from '../lib/agent-loop/scoped-build.mjs';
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

const [mode, root, permission, parent, traceSha, id, sha] = process.argv.slice(2);
const measurement = permission === '--authorize-one-replay-repair' ? { id, sha } : undefined;
const repair = mode === 'mission-001' && (permission === '--authorize-one-repair' || !!measurement);
const split = mode === 'mission-001' && permission === '--authorize-two-scoped-calls';
const staged = mode === 'mission-001' && permission === '--authorize-four-stages';
const maxCalls = staged ? 4 : split ? 2 : 1;
if (
  !['resume-input', 'movement-regression', 'mission-001'].includes(mode) ||
  !path.isAbsolute(root) ||
  (!repair && !split && !staged && permission !== '--authorize-one-iagent-call')
)
  throw Error('Expected task <new absolute private directory> --authorize-one-iagent-call');
// Pin the environment variable reference as well as the endpoint. Never
// evaluate Pi command substitutions or echo configuration parse errors.
let provider;
try {
  provider = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.pi/agent/models.json'), 'utf8')).providers
    .iagent;
  if (
    provider.api !== 'openai-completions' ||
    provider.authHeader !== true ||
    !provider.models.some((m) => m.id === PI_MODEL) ||
    typeof provider.apiKey !== 'string' ||
    createHash('sha256').update(provider.apiKey).digest('hex') !==
      'c0bbbc490bed9f0699c693b953bd6ba789ba5077f156e2f8256a82de721ec3ce'
  )
    throw Error();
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
const previous = repair ? repairInput(parent, traceSha, mission.contractSha, measurement) : null;
const files = previous?.files ?? mission.files;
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
  deadlineAt = startedAt + (staged ? 1500000 : split ? 900000 : 600000);
const metadata = {
  task: mode,
  parent: previous?.parent,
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
    writePaths: repair ? ['core.mjs'] : mode === 'mission-001' ? mission.writePaths : ['browser.mjs'],
  });
  ledger.createRun({ runId, projectId, deadlineAt, maxCalls, tokenBudget: metadata.maxTokens * maxCalls });
  const lease = store.claim(runId, projectId, randomUUID(), 30000);
  const stages = repair
    ? [['core.mjs', previous.goal]]
    : staged
      ? [
          [
            'core.mjs',
            'Only design the charger representation and add a single self-contained chase / windup update function. It must lock direction and leave a clear interface for a later charge update. Do not modify the main tick, spawning, restore or rendering yet.',
          ],
          [
            'core.mjs',
            'Only add the charge and recovery update logic compatible with the previous step. Keep moving for 30 ticks unless blocked, stop at the last legal pixel. Single damage even if overlapping across ticks. Return to chase on recovery expiry. Do not edit spawning or restore yet.',
          ],
          [
            'core.mjs',
            'Complete simulation integration only. Wire the prior functions into tick, include chargers in seeded spawns, extend snapshot validation for fresh and active states, retain chaser behavior and all GEP exports.',
          ],
          [
            'browser.mjs',
            'Only draw the new enemy and a distinct visible warning during windup matching the supplied core. Preserve controls and other gameplay.',
          ],
        ]
      : split
        ? [
            [
              'core.mjs',
              'Implement simulation and snapshots only. Preserve existing exports. Visible stationary warning then movement until blocked or 30 ticks. Deal contact damage without stopping on player contact. On expiry of recovery return to chase. Rendering is a separate turn.',
            ],
            [
              'browser.mjs',
              'Implement rendering only for the Charger in the supplied core. Clearly distinguish enemies and show visible warning throughout windup. Preserve controls.',
            ],
          ]
        : [[undefined, goal]];
  const turnRequest = ([lineTarget, instruction]) =>
    prepareScopedPatchRequest(store, lease, {
      ...(lineTarget ? { lineTarget } : {}),
      goal: lineTarget
        ? mission.goal.split('Return JSON only.')[0] +
          instruction +
          ' Use concise line replacements. Tool calls are unavailable. Return only the requested JSON.'
        : instruction,
      model: PI_MODEL,
      maxTokens: metadata.maxTokens,
      maxOutputTokens: metadata.maxOutputTokens,
    });
  const build = () =>
    createScopedBuild(store.read(lease), {
      runId,
      projectId,
      releaseSha: metadata.commit,
      image: process.env.AI_GAME_SANDBOX_IMAGE,
    });
  if (staged) build();
  const request = turnRequest(stages[0]);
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
    if (repair)
      fs.writeFileSync(
        path.join(parent, 'repair-reservation.json'),
        JSON.stringify({ runId, operationId, traceSha }),
        { flag: 'wx', mode: 0o600 },
      );
    const steps = [];
    let result;
    for (const [index, stage] of stages.entries()) {
      const id = index === 0 ? operationId : randomUUID();
      const current = index === 0 ? request : turnRequest(stage);
      fs.writeFileSync(
        path.join(root, 'turn-' + index + '.json'),
        JSON.stringify({ operationId: id, baseSha: current.baseSha }),
        { flag: 'wx', mode: 0o600 },
      );
      result = await dispatch(id, current);
      const entry = { operationId: id, result };
      steps.push(entry);
      if (result.state !== 'applied' || stop.signal.aborted) break;
      if (staged) {
        try {
          entry.buildSha = build().buildSha;
        } catch {
          result = { state: 'needs-human', reason: 'static-build-failed' };
          break;
        }
      }
    }
    if (stop.signal.aborted) result = { state: 'needs-human', reason: 'lease-lost' };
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
