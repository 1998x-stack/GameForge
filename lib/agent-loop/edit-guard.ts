import { durableMetadata } from './durable-verify';
import fs from 'node:fs';
import path from 'node:path';
import { currentStore, projectKey, store } from './job-store';
import { isTerminal, loadLoopState } from './state';

export class ProjectBusyError extends Error {
  constructor() { super('Finish the active run or review in Forge before changing the game.'); }
}

export function gameLocked(root: string) {
  const durable = durableMetadata(path.basename(root));
  if (durable) return !['accepted', 'cancelled', 'needs-human'].includes(durable.run.phase);
  const job = currentStore()?.job(projectKey(root));
  if (job && job.status !== 'idle') return true;
  // File-only projects can also have an open review after an upgrade.
  if (!job?.run && !fs.existsSync(path.join(root, 'output/agent-loop/state.json'))) return false;
  const state = loadLoopState(root);
  return !!state && !isTerminal(state.phase);
}

// Keep the check and synchronous mutation under the same lock as Forge commands.
export function editGame<T>(root: string, work: () => T): T {
  return store().transaction(() => {
    if (gameLocked(root)) throw new ProjectBusyError();
    return work();
  });
}
