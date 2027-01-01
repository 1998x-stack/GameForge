import { CONFIG } from '@/lib/config';
import { validateBaseUrl } from '@/lib/security/validation';
import { modelAllowedForProvider, providerDefaults, providerForBaseUrl, providerForModel } from '@/lib/provider';
import { imageReference, sandboxMode } from '@/lib/sandbox/runner';
import { isStarter, prepareStarter } from '@/lib/workspace/starter';
import { isTerminal, loadLoopState, readLoopSource, sha256 } from './state';
import { projectKey, store } from './job-store';
import { loadDesign } from './versions';
import { executeHumanLoopDecision, isRunning, launchRun, stopRun } from './service';

export class CommandError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

type Command = Record<string, unknown>;
interface Result { status: number; body: unknown }

export function executeCommand(root: string, input: unknown, decisionsOnly = false): Result {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CommandError('Expected action object', 400);
  const body = input as Command;
  const { action, runId, expectedRevision, buildId, template, goal, reviewed, commandId, model, baseUrl } = body;
  if (typeof action !== 'string' || !(decisionsOnly ? ['approve','cancel'] :
    ['approve','cancel','stop','prepare','verify','develop','resume']).includes(action)) {
    throw new CommandError('Unknown action', 400);
  }
  if (commandId !== undefined && (typeof commandId !== 'string' || !CONFIG.validation.uuidPattern.test(commandId))) {
    throw new CommandError('Invalid command ID', 400);
  }
  // Never include credentials, raw request bodies or headers in the replay ledger.
  const digest = sha256(JSON.stringify([action, runId, expectedRevision, buildId, template, goal, reviewed, model, baseUrl, body.sourceRevision]));
  return store().command(projectKey(root), commandId, digest, () => {
    const state = loadLoopState(root);
    if ((state?.id ?? null) !== runId) throw new CommandError('Run changed. Refresh before continuing.');
    if (action === 'stop' && state) {
      stopRun(root, state.id);
      return { status: 200, body: { stopping: true } };
    }
    if (isRunning(root)) throw new CommandError('This project is already running.');
    if (action === 'approve' || action === 'cancel') {
      if (!state || expectedRevision !== state.revision || buildId !== (state.buildId ?? null) ||
          (action === 'approve' && reviewed !== true)) throw new CommandError('Refresh and review this exact build first.');
      const result = JSON.parse(executeHumanLoopDecision(root, action, body));
      if (result.phase !== (action === 'approve' ? 'accepted' : 'cancelled')) {
        // Commit the invalidation checkpoint even though this decision was not accepted.
        return { status: 409, body: { error: result.lastFailure || 'Project changed. Verify again.' } };
      }
      return { status: 200, body: { id: result.id, phase: result.phase, buildId } };
    }
    if (action === 'prepare') {
      if (state && !isTerminal(state.phase)) throw new CommandError('Finish the active run first.');
      if (!isStarter(template)) throw new CommandError('Unknown template', 400);
      return { status: 200, body: prepareStarter(root, template) };
    }
    if (action !== 'verify' && action !== 'develop' && action !== 'resume') throw new CommandError('No active run.');
    try {
      loadDesign(root);
    } catch {
      throw new CommandError('Open Forge and load a valid design with automated tests first.');
    }
    try {
      if (sandboxMode() === 'required') imageReference(process.env.AI_GAME_SANDBOX_IMAGE);
    } catch {
      throw new CommandError('Isolated testing unavailable. Configure a pinned Docker image before starting.', 503);
    }
    const verify = action === 'verify' || (action === 'resume' && state?.verifyOnly);
    if (verify && !readLoopSource(root).trim()) throw new CommandError('Save scripts/game.js before verifying.');
    if (verify && body.sourceRevision !== undefined && body.sourceRevision !== sha256(readLoopSource(root))) {
      throw new CommandError('Source changed. Refresh before verifying.');
    }
    if (action === 'develop' && (typeof goal !== 'string' || goal.trim().length < 8 || goal.length > 2000)) {
      throw new CommandError('Describe a goal in 8–2000 characters.', 400);
    }
    let config;
    if (!verify) {
      const { apiKey } = body;
      if (typeof apiKey !== 'string' || !apiKey.trim() || apiKey.length > 512 ||
          typeof model !== 'string' || !/^[a-zA-Z0-9._\/-]{1,100}$/.test(model) ||
          (baseUrl !== undefined && typeof baseUrl !== 'string')) {
        throw new CommandError('Configure a supported model provider in Settings.', 400);
      }
      // The provider is implied by the (allow-listed) endpoint host. When the
      // endpoint is omitted, the model id decides which provider default to use.
      const inferred = providerForModel(model);
      const fallbackBaseUrl = inferred
        ? providerDefaults(inferred).defaultBaseUrl
        : CONFIG.providers.deepseek.defaultBaseUrl;
      const resolvedBaseUrl = validateBaseUrl(
        baseUrl || fallbackBaseUrl, CONFIG.providers.allowedBaseHosts);
      const provider = providerForBaseUrl(resolvedBaseUrl);
      if (!modelAllowedForProvider(provider, model)) {
        throw new CommandError(
          `Model ${model} does not belong to provider ${provider}.`, 400);
      }
      config = { provider, apiKey, model, baseUrl: resolvedBaseUrl };
    }
    const id = launchRun(root, { mode: action, goal: typeof goal === 'string' ? goal : undefined, config });
    return { status: 202, body: { id } };
  });
}
