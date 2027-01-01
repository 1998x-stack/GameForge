import { durableOwnsWorkspace } from './durable-verify';
import type { AgentConfig } from '@/lib/agent/types';
import { advanceLoop, beginLoop, finishLoop, type LoopDriver } from './engine';
import { currentStore, execution, projectKey, store, type Lease } from './job-store';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';
import { redactSecrets } from '@/lib/security/validation';
import { createProductionLoopDriver } from './adapter';
import { CONFIG } from '@/lib/config';
import { appendLoopEvent, isTerminal, saveLoopState, loadLoopState, type LoopState } from './state';

// Next may load separate route bundles within the same Node process.
const processState = globalThis as typeof globalThis & { forgeJobs?: Map<string, AbortController> };
const active = processState.forgeJobs ??= new Map<string, AbortController>();

function response(state: LoopState | null): string {
  if (!state) return JSON.stringify({ status: 'not-started' });
  // Goal and full source are intentionally not echoed back into the LLM.
  const { id, phase, attempt, maxAttempts, modelCalls, maxModelCalls, tokensUsed,
    tokenBudget, deadlineAt, reportPath, lastFailure, events } = state;
  return JSON.stringify({
    id, phase, attempt, maxAttempts, modelCalls, maxModelCalls,
    tokensUsed, tokenBudget, deadlineAt, reportPath, lastFailure,
    events: events.slice(-8),
    next: phase === 'awaiting-approval'
      ? 'Tests passed: human must approve via authenticated project API'
      : ['accepted','needs-human','cancelled'].includes(phase) ? 'stop' : 'advance',
  });
}
export type AgentLoopAction =
  | { action: 'start'; goal: string; maxAttempts?: number; tokenBudget?: number;
      durationMinutes?: number }
  | { action: 'advance' }
  | { action: 'status' };

export function isRunning(root: string) {
  const job = currentStore()?.job(projectKey(root));
  return !!job && job.status !== 'idle';
}

function beginExecution<T>(lease: Lease, controller: AbortController, run: () => Promise<T>) {
  const db = store();
  active.set(lease.owner, controller);
  const timer = setInterval(() => {
    try {
      if (!db.renew(lease)) controller.abort();
    } catch { controller.abort(); }
  }, CONFIG.forge.heartbeatMs);
  timer.unref();
  let succeeded = false;
  return execution.run(lease, run).then(value => {
    succeeded = true;
    return value;
  }).finally(() => {
    clearInterval(timer);
    active.delete(lease.owner);
    db.finish(lease, succeeded);
  });
}

export async function executeAgentLoop(
  root: string, command: AgentLoopAction, config?: AgentConfig,
): Promise<string> {
  try {
    if (durableOwnsWorkspace(root)) throw new Error('Use Forge for durable verification');
    if (command.action === 'status') return response(loadLoopState(root));
    const key = projectKey(root);
    const db = store();
    if (command.action === 'start') {
      return db.transaction(() => {
        if (isRunning(root)) throw new Error('Runner busy');
        db.ensure(key);
        const { goal, maxAttempts, durationMinutes, tokenBudget } = command;
        if (typeof goal !== 'string' || redactSecrets(goal, [config?.apiKey, config?.githubToken]) !== goal) {
          throw new Error('Invalid development goal');
        }
        return response(beginLoop(root, { goal, maxAttempts, durationMinutes, tokenBudget }));
      });
    }
    if (command.action !== 'advance' || !config) throw new Error('Invalid workflow command');
    const lease = db.transaction(() => {
      const state = loadLoopState(root);
      if (!state || state.verifyOnly) throw new Error('No agent run to advance');
      db.enqueue(key, 'step');
      const claim = db.claim(key);
      if (!claim) throw new Error('Runner busy');
      return claim;
    });
    const controller = new AbortController();
    const signal = config.signal ? AbortSignal.any([controller.signal, config.signal]) : controller.signal;
    return await beginExecution(lease, controller, async () =>
      response(await advanceLoop(root, createProductionLoopDriver(root, { ...config, signal }), signal)));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to execute workflow';
    return JSON.stringify({ error: redactSecrets(message, [config?.apiKey, config?.githubToken]).slice(0, 300) });
  }
}

export interface Decision {
  runId?: unknown;
  expectedRevision?: unknown;
  buildId?: unknown;
  reviewed?: unknown;
}

/** Both authenticated routes must bind the owner's decision to the same snapshot. */
export function executeHumanLoopDecision(root: string, action: 'approve'|'cancel', request: Decision): string {
  if (durableOwnsWorkspace(root)) throw new Error('Use Forge for durable verification');
  return store().transaction(() => {
    if (isRunning(root)) throw new Error('Runner busy');
    const state = loadLoopState(root);
    if (!state || request.runId !== state.id || request.expectedRevision !== state.revision ||
        request.buildId !== (state.buildId ?? null) || (action === 'approve' && request.reviewed !== true) ||
        ['accepted','cancelled'].includes(state.phase)) throw new Error('Stale decision or review required');
    store().ensure(projectKey(root));
    return response(finishLoop(root, action));
  });
}

export function stopRun(root: string, runId: string) {
  const db = store();
  const key = projectKey(root);
  return db.transaction(() => {
    const job = db.job(key);
    const state = loadLoopState(root);
    if (!job || job.status === 'idle' || !state || state.id !== runId ||
        isTerminal(state.phase) || state.phase === 'awaiting-approval') throw new Error('No active run');
    // Invalidate the lease in the same transaction as the stop decision. A late
    // result from a remote process cannot advance this checkpoint.
    db.release(job);
    state.lastFailure = state.generationReserved
      ? 'Generation stopped. A provider charge may have occurred. Check usage before trying again.'
      : 'Stopped by owner. Review or restore the source.';
    appendLoopEvent(state, 'needs-human', state.lastFailure);
    saveLoopState(root, state);
    active.get(job.owner)?.abort();
  });
}

type DriverFactory = typeof createProductionLoopDriver;

function dispatch(root: string, lease: Lease, config?: AgentConfig, factory: DriverFactory = createProductionLoopDriver) {
  // Start after the outer command transaction commits. Never await the browser in a transaction.
  queueMicrotask(() => {
    const db = store();
    const controller = new AbortController();
    void beginExecution(lease, controller, async () => {
      let state = db.commit(lease, () => loadLoopState(root));
      if (!state) throw new Error('Missing checkpoint');
      const driver: LoopDriver = factory(root, {
        ...config, signal: controller.signal, provider: config?.provider ?? 'deepseek',
        apiKey: config?.apiKey ?? '', model: config?.model ?? CONFIG.providers.deepseek.defaultModel,
      });
      if (state.verifyOnly || !config?.apiKey) {
        driver.generate = async () => { throw new Error('Model authorization required'); };
      }
      for (let i = 0; i < CONFIG.forge.maxSteps; i++) {
        if (isTerminal(state.phase) || state.phase === 'awaiting-approval') return;
        if (!state.verifyOnly && state.phase === 'generating' && !state.generationReserved && !config?.apiKey) {
          appendLoopEvent(state, 'generating', 'Interrupted. Reauthorize the model provider explicitly to continue.');
          saveLoopState(root, state);
          return;
        }
        state = await advanceLoop(root, driver, controller.signal);
      }
      appendLoopEvent(state, 'needs-human', 'Workflow step limit reached');
      saveLoopState(root, state);
    }).catch(() => {
      // Neither user code nor credentials should be present in application logs.
      const current = db.job(lease.project);
      if (current?.epoch === lease.epoch && !controller.signal.aborted) {
        console.error('GameForge worker stopped. Check the saved workspace.');
      }
    });
  });
}

export function launchRun(root: string, options: {
  mode: 'verify' | 'develop' | 'resume';
  goal?: string;
  config?: AgentConfig;
}, driverFactory = createProductionLoopDriver) {
  if (durableOwnsWorkspace(root)) throw new Error('Use Forge for durable verification');
  const db = store();
  const key = projectKey(root);
  return db.transaction(() => {
    if (isRunning(root)) throw new Error('Runner busy');
    const existing = loadLoopState(root);
    const resume = options.mode === 'resume';
    const verify = resume ? existing?.verifyOnly === true : options.mode === 'verify';
    if (!verify && !options.config?.apiKey) throw new Error('Missing credentials');
    if (options.goal && redactSecrets(options.goal, [options.config?.apiKey, options.config?.githubToken]) !== options.goal) {
      throw new Error('Invalid goal');
    }
    if (db.pending().length >= CONFIG.forge.maxConcurrent + CONFIG.sandbox.maxQueued) throw new Error('Queue full');
    db.enqueue(key, verify ? 'verify' : 'develop');
    const lease = db.claim(key);
    if (!lease && !verify) throw new Error('Runner busy');
    const initial = resume ? existing : beginLoop(root, {
      goal: verify ? 'Verify current saved game' : options.goal ?? '',
      verifyOnly: verify, maxAttempts: verify ? 1 : 2, tokenBudget: 20000,
    });
    if (!initial || isTerminal(initial.phase) || initial.phase === 'awaiting-approval') {
      throw new Error('No resumable run');
    }
    if (lease) dispatch(root, lease, verify ? undefined : options.config, driverFactory);
    return initial.id;
  });
}

// Invoked at server startup and periodically. No browser request is needed.
export function recoverPending() {
  const db = currentStore();
  if (!db) return;
  for (const job of db.pending()) {
    if (!CONFIG.validation.uuidPattern.test(job.project)) continue;
    db.expireDead(job);
    const lease = db.claim(job.project);
    if (!lease) continue;
    try {
      const root = existingWorkspaceRoot(job.project);
      if (!root) throw new Error('Workspace unavailable');
      const shouldResume = db.commit(lease, () => {
        const state = loadLoopState(root);
        if (!state || state.id !== job.run || isTerminal(state.phase) || state.phase === 'awaiting-approval') return false;
        if (job.status === 'running') {
          state.takeovers = (state.takeovers ?? 0) + 1;
          if (state.takeovers > CONFIG.forge.maxTakeovers || Date.now() >= Date.parse(state.deadlineAt)) {
            state.lastFailure = 'Recovery limit or original deadline exceeded. Verify again.';
            appendLoopEvent(state, 'needs-human', state.lastFailure);
          } else {
            appendLoopEvent(state, state.phase, 'Recovered interrupted worker. Last heartbeat ' +
              new Date(job.updated).toISOString() + ' · execution ' + lease.epoch);
          }
          saveLoopState(root, state);
        }
        // The chat tool operates one step at a time. Do not turn it into an autonomous workflow.
        return job.mode !== 'step' && !isTerminal(state.phase);
      });
      if (shouldResume) dispatch(root, lease);
      else db.release(lease);
    } catch {
      db.release(lease);
      console.error('GameForge could not recover a saved project. Check its checkpoint and directory.');
    }
  }
}
