import fs from 'fs';
import { CONFIG } from '@/lib/config';
import { validateWorkspacePath } from '@/lib/security/validation';
import path from 'path';
import crypto from 'crypto';
import { currentStore, fenced, projectKey } from './job-store';

export type LoopPhase =
  | 'planning' | 'generating' | 'building' | 'testing'
  | 'reviewing' | 'repairing' | 'awaiting-approval'
  | 'accepted' | 'needs-human' | 'cancelled';

export interface LoopEvent { at: string; phase: LoopPhase; detail: string }
export interface LoopState {
  schemaVersion: 1;
  revision?: number;
  takeovers?: number;
  runner?: string;
  initialInputsSha?: string;
  acceptedBuildId?: string;
  previousBuildId?: string | null;
  staged?: boolean;
  id: string;
  phase: LoopPhase;
  goal: string;
  createdAt: string;
  deadlineAt: string;
  attempt: number;
  maxAttempts: number;
  modelCalls: number;
  generationReserved?: boolean;
  maxModelCalls: number;
  tokensUsed: number;
  tokensOverBudget?: number;
  tokenBudget: number;
  baselineSha: string;
  activeSha: string;
  verifyOnly?: boolean;
  buildId?: string;
  inputsSha?: string;
  htmlSha?: string;
  reportSha?: string;
  contractSha?: string;
  tests?: { reportId: string; buildId: string; status: string }[];
  reportId?: string;
  reportPath?: string;
  lastFailure?: string;
  events: LoopEvent[];
}

const phases = new Set<LoopPhase>([
  'planning','generating','building','testing','reviewing','repairing',
  'awaiting-approval','accepted','needs-human','cancelled',
]);
const DIR = 'output/agent-loop';
function validTests(tests: unknown) {
  return tests === undefined || (Array.isArray(tests) && tests.length <= CONFIG.forge.maxSteps &&
    tests.every(test => test && CONFIG.validation.uuidPattern.test(test.reportId) &&
      CONFIG.validation.uuidPattern.test(test.buildId) && ['passed','failed','incomplete'].includes(test.status)));
}
export const sha256 = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
export function loopPaths(root: string) {
  return {
    state: validateWorkspacePath(DIR + '/state.json', root, true),
    backup: validateWorkspacePath(DIR + '/baseline-game.js', root, true),
    source: validateWorkspacePath('scripts/game.js', root, true),
  };
}
export function appendLoopEvent(state: LoopState, phase: LoopPhase, detail: string): void {
  state.phase = phase;
  state.events = [...state.events, {
    at: new Date().toISOString(), phase,
    detail: detail.slice(0, 240),
  }].slice(-40);
}
function atomicWrite(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = target + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, target);
  } finally {
    if (fs.existsSync(temp)) fs.rmSync(temp, { force: true });
  }
}
export function loadLoopState(root: string): LoopState | null {
  const file = loopPaths(root).state;
  const checkpoint = currentStore()?.checkpoint(projectKey(root));
  if (!checkpoint && !fs.existsSync(file)) return null;
  if (!checkpoint && fs.statSync(file).size > CONFIG.forge.maxCheckpointBytes) throw new Error('Oversized loop checkpoint');
  const value: unknown = JSON.parse(checkpoint ?? fs.readFileSync(file, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid loop checkpoint');
  }
  const state = value as LoopState;
  if (state.schemaVersion !== 1 || !CONFIG.validation.uuidPattern.test(state.id) ||
      typeof state.goal !== 'string' || state.goal.length > 2000 ||
      (state.lastFailure !== undefined && typeof state.lastFailure !== 'string') ||
      (state.staged !== undefined && typeof state.staged !== 'boolean') ||
      !validTests(state.tests) ||
      (state.revision !== undefined && (!Number.isSafeInteger(state.revision) || state.revision < 0)) ||
      (state.takeovers !== undefined && (!Number.isSafeInteger(state.takeovers) || state.takeovers < 0)) ||
      [state.buildId, state.reportId, state.acceptedBuildId, state.previousBuildId].some(
        id => id != null && !CONFIG.validation.uuidPattern.test(id)) ||
      (state.verifyOnly === true && (state.modelCalls !== 0 || state.maxModelCalls !== 0)) ||
      !phases.has(state.phase) ||
      (state.verifyOnly !== undefined && typeof state.verifyOnly !== 'boolean') ||
      !Number.isSafeInteger(state.maxAttempts) || state.maxAttempts < 1 || state.maxAttempts > 3 ||
      !Number.isSafeInteger(state.maxModelCalls) || state.maxModelCalls < (state.verifyOnly ? 0 : 1) ||
      state.maxModelCalls > state.maxAttempts || state.modelCalls > state.maxModelCalls ||
      state.attempt > state.maxAttempts || !Number.isFinite(Date.parse(state.createdAt)) ||
      !Number.isFinite(Date.parse(state.deadlineAt)) || Date.parse(state.deadlineAt) <= Date.parse(state.createdAt) ||
      Date.parse(state.deadlineAt) - Date.parse(state.createdAt) > 10 * 60_000 ||
      !Number.isSafeInteger(state.attempt) || state.attempt < 0 || state.attempt > 3 ||
      !Number.isSafeInteger(state.modelCalls) || state.modelCalls < 0 || state.modelCalls > 3 ||
      (state.generationReserved !== undefined && typeof state.generationReserved !== 'boolean') ||
      !Number.isSafeInteger(state.tokensUsed) || state.tokensUsed < 0 ||
      !Number.isSafeInteger(state.tokenBudget) || state.tokensUsed > state.tokenBudget || state.tokenBudget > 20000 || state.tokenBudget < 1000 ||
      (state.tokensOverBudget !== undefined &&
        (!Number.isSafeInteger(state.tokensOverBudget) || state.tokensOverBudget < 0)) ||
      !/^[a-f0-9]{64}$/.test(state.baselineSha) ||
      !/^[a-f0-9]{64}$/.test(state.activeSha) ||
      !Array.isArray(state.events) || state.events.length > 40 ||
      state.events.some(event => !event || !phases.has(event.phase) || typeof event.detail !== 'string' ||
        typeof event.at !== 'string' || !Number.isFinite(Date.parse(event.at)))) {
    throw new Error('Malformed loop checkpoint');
  }
  state.revision ??= 0;
  if (state.phase === 'accepted' && state.buildId) state.acceptedBuildId = state.buildId;
  return state;
}
export function saveLoopState(root: string, state: LoopState) {
  return fenced(root, () => {
    const key = projectKey(root);
    const db = currentStore();
    const stored = db?.checkpoint(key);
    if (stored) {
      const current = JSON.parse(stored) as LoopState;
      if (current.id === state.id ? current.revision !== state.revision :
          (!isTerminal(current.phase) || state.revision !== undefined)) {
        throw new Error('Stale checkpoint');
      }
    }
    const next = { ...state, revision: (state.revision ?? 0) + 1 };
    const raw = JSON.stringify(next, null, 2) + '\n';
    if (Buffer.byteLength(raw) > CONFIG.forge.maxCheckpointBytes) throw new Error('Oversized loop checkpoint');
    // Managed jobs use SQLite as the source of truth. Keep a readable projection for
    // local tooling and for migration of older file-only projects.
    if (db && stored !== undefined) db.save(key, next, raw);
    atomicWrite(loopPaths(root).state, raw);
    state.revision = next.revision;
  });
}
export function saveLoopBaseline(root: string, content: string) {
  atomicWrite(loopPaths(root).backup, content);
}
export function writeLoopSource(root: string, content: string) {
  // Only the exact game source file is written by the loop. No arbitrary paths.
  if (Buffer.byteLength(content, 'utf8') > CONFIG.forge.maxSourceBytes) throw new Error('Generated source exceeds 120 KB');
  const file = loopPaths(root).source;
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) {
    throw new Error('Game source symlinks are not allowed');
  }
  atomicWrite(file, content);
}
export function readLoopSource(root: string): string {
  const file = loopPaths(root).source;
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) {
    throw new Error('Game source symlinks are not allowed');
  }
  if (!fs.existsSync(file)) return '';
  if (fs.statSync(file).size > CONFIG.forge.maxSourceBytes) throw new Error('Game source exceeds 120 KB');
  return fs.readFileSync(file, 'utf8');
}
export function isTerminal(phase: LoopPhase): boolean {
  return ['accepted','needs-human','cancelled'].includes(phase);
}


export type RunSummary = Pick<LoopState, 'id' | 'phase' | 'goal' | 'createdAt' | 'buildId' | 'tests'>;

// Archive only when superseded. The live checkpoint remains the single source
// of truth until the owner explicitly starts another run.
export function archiveRun(root: string, state: LoopState) {
  if (!isTerminal(state.phase) || !CONFIG.validation.uuidPattern.test(state.id)) {
    throw new Error('Only completed runs can be archived');
  }
  const file = validateWorkspacePath(DIR + '/runs/' + state.createdAt.replace(/[^0-9]/g, '') +
    '-' + state.id + '.json', root, true);
  atomicWrite(file, JSON.stringify(state));
}

export function recentRuns(root: string): RunSummary[] {
  const dir = validateWorkspacePath(DIR + '/runs', root, true);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => /^\d+-[a-f0-9-]{36}\.json$/i.test(name))
    .sort().reverse().slice(0, CONFIG.forge.historyLimit).flatMap(name => {
      try {
        const file = validateWorkspacePath(DIR + '/runs/' + name, root, true);
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > CONFIG.forge.maxCheckpointBytes) return [];
        const { id, phase, goal, createdAt, buildId, tests } = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!isTerminal(phase) || typeof goal !== 'string' || !CONFIG.validation.uuidPattern.test(id) ||
            !validTests(tests) || !Number.isFinite(Date.parse(createdAt))) return [];
        return [{ id, phase, goal, createdAt, buildId, tests }];
      } catch { return []; }
    });
}
