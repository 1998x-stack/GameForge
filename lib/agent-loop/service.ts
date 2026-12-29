import type { AgentConfig } from '@/lib/agent/types';
import { advanceLoop, beginLoop, finishLoop, type LoopStartOptions } from './engine';
import { createProductionLoopDriver } from './adapter';
import { CONFIG } from '@/lib/config';
import { durableOwnsWorkspace } from './durable-verify';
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

/** Per-process mutex; multi-worker durable locks are a later platform stage. */
export async function executeAgentLoop(
  root: string, command: AgentLoopAction, config?: AgentConfig,
): Promise<string> {
  if (durableOwnsWorkspace(root)) return JSON.stringify({error:'Durable Verify owns this project; use the Forge command service'});
  if (active.has(root)) return JSON.stringify({ error: 'Agent loop is busy for this workspace' });
  active.set(root, new AbortController());
  try {
    if (command.action === 'status') return response(loadLoopState(root));
    if (command.action === 'start') {
      return response(beginLoop(root, command as LoopStartOptions));
    }
    if (!config) throw new Error('Agent configuration required to advance');
    return response(await advanceLoop(root, createProductionLoopDriver(root, config), config.signal));
  } catch (error) {
    return JSON.stringify({
      error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
    });
  } finally {
    active.delete(root);
  }
}
/**
 * Never expose these actions to the model's tool registry. Only the
 * session-capability-protected user endpoint calls them.
 */
export function executeHumanLoopDecision(root: string, action: 'approve'|'cancel'): string {
  if (durableOwnsWorkspace(root)) throw new Error('Durable Verify requires the Forge command service');
  if (active.has(root)) throw new Error('Agent loop is busy; decision deferred');
  active.set(root, new AbortController());
  try {
    return response(finishLoop(root, action));
  } finally {
    active.delete(root);
  }
}

export function isRunning(root: string) {
  return active.has(root);
}

export function stopRun(root: string) {
  active.get(root)?.abort();
}

// Keep credentials in the running process. A restart requires explicit resumption.
export function launchRun(root: string, options: {
  mode: 'verify' | 'develop' | 'resume';
  goal?: string;
  config?: AgentConfig;
}, driverFactory = createProductionLoopDriver) {
  if (durableOwnsWorkspace(root)) throw new Error('Durable Verify owns this project');
  if (active.has(root) || active.size >= CONFIG.forge.maxConcurrent) {
    throw new Error('Runner busy');
  }
  const existing = loadLoopState(root);
  const resume = options.mode === 'resume';
  const verify = resume ? existing?.verifyOnly === true : options.mode === 'verify';
  if (!verify && !options.config?.apiKey) throw new Error('Missing credentials');
  const controller = new AbortController();
  const driver = driverFactory(root, { ...options.config, signal: controller.signal,
    provider: 'deepseek', apiKey: options.config?.apiKey ?? '',
    model: options.config?.model ?? CONFIG.providers.deepseek.defaultModel,
  });
  const initial = resume ? existing : beginLoop(root, {
    goal: verify ? 'Verify current saved game' : options.goal ?? '',
    maxAttempts: verify ? 1 : 2,
    tokenBudget: 20000,
  });
  if (!initial || isTerminal(initial.phase) || initial.phase === 'awaiting-approval') {
    throw new Error('No resumable run');
  }
  if (verify) {
    initial.verifyOnly = true;
    initial.maxModelCalls = 0;
    saveLoopState(root, initial);
    driver.generate = async () => { throw new Error('Verification cannot call a model'); };
  }
  active.set(root, controller);
  const run = async () => {
    let state = initial;
    for (let step = 0; step < CONFIG.forge.maxSteps; step++) {
      if (isTerminal(state.phase) || state.phase === 'awaiting-approval') return;
      if (controller.signal.aborted) {
        appendLoopEvent(state, 'needs-human', 'Stopped by owner. Review or restore source.');
        saveLoopState(root, state);
        return;
      }
      state = await advanceLoop(root, driver, controller.signal);
      if (verify && state.phase === 'reviewing' && state.lastFailure) {
        appendLoopEvent(state, 'needs-human', 'Verification failed. Inspect evidence before editing.');
        saveLoopState(root, state);
      }
    }
    appendLoopEvent(state, 'needs-human', 'Workflow step limit reached');
    saveLoopState(root, state);
  };
  void run().catch(() => {
    // An unreadable checkpoint must never be overwritten blindly.
    console.error('GameForge worker stopped. Check the saved workspace.');
  }).finally(() => active.delete(root));
  return initial.id;
}
