import fs from 'fs';
import path from 'path';
import { CONFIG } from '@/lib/config';
import { validateWorkspacePath } from '@/lib/security/validation';
import { readLatestBuild, readBuildDownload } from '@/lib/build/artifacts';
import { loadLoopState, readLoopSource, sha256 } from '@/lib/agent-loop/state';
import { latestAttempt } from '@/lib/build/attempts';
import { durableMetadata, durableBuildDownload } from '@/lib/agent-loop/durable-verify';
import { recoverPublication } from '@/lib/build/publication';
import { isStarter } from './starter';

const base = path.join(process.cwd(), 'user_space');
const titleLimit = 100;

export function validTitle(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= titleLimit;
}

function regularFile(root: string, name: string) {
  const file = validateWorkspacePath(name, root, true);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error('Invalid project file');
  return stat;
}

/** Read-only, including after registry eviction. Callers must check access first. */
export function existingWorkspaceRoot(sessionId: string): string | null {
  if (!CONFIG.validation.uuidPattern.test(sessionId)) return null;
  try {
    if (!fs.lstatSync(base).isDirectory()) return null;
    const root = validateWorkspacePath(sessionId, base, true);
    if (!fs.lstatSync(root).isDirectory()) return null;
    const scaffold = regularFile(root, 'agent.md');
    const transcript = regularFile(root, 'session.jsonl');
    if (!scaffold && !transcript) return null;
    for (const name of ['output', 'assets', 'scripts', '.git']) {
      const stat = fs.lstatSync(path.join(root, name), { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) return null;
    }
    for (const name of ['todo.md', 'output/index.html', 'game.design.json', 'design.board.json', 'scene3d.json']) {
      regularFile(root, name);
    }
    return root;
  } catch {
    return null;
  }
}

// Immutable server-owned name outside the workspace and its git repository.
// Save times are derived from committed files, avoiding a second write per edit.
function titleFile(sessionId: string) {
  if (!CONFIG.validation.uuidPattern.test(sessionId)) throw new Error('Invalid project ID');
  return validateWorkspacePath('.projects/' + sessionId + '.json', base, true);
}

export function saveProjectTitle(sessionId: string, title: string) {
  if (!validTitle(title)) throw new Error('Invalid title');
  const filename = titleFile(sessionId);
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filename, JSON.stringify({ title: title.trim() }), { flag: 'wx', mode: 0o600 });
}

function projectTitle(sessionId: string) {
  try {
    const filename = titleFile(sessionId);
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.size > 1024) return null;
    const { title } = JSON.parse(fs.readFileSync(filename, 'utf8'));
    return validTitle(title) ? title : null;
  } catch {
    return null;
  }
}

export function projectDetails(sessionId: string, root: string) {
  recoverPublication(root);
  const title = projectTitle(sessionId);
  const modified = (name: string) => regularFile(root, name)?.mtimeMs ?? 0;
  const board = modified('design.board.json');
  const scene = modified('scene3d.json');
  let preview = Math.max(modified('game.design.json'), modified('session.jsonl'), modified('todo.md'));
  for (const directory of ['scripts', 'assets']) {
    const dir = validateWorkspacePath(directory, root, true);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || (directory === 'scripts' && entry.name === 'utils.js')) continue;
      preview = Math.max(preview, fs.lstatSync(path.join(dir, entry.name)).mtimeMs);
    }
  }
  let workflowPhase;
  let acceptedBuildId;
  let genre;
  try {
    const design = 'game.design.json';
    if ((regularFile(root, design)?.size ?? Infinity) <= CONFIG.forge.maxDesignBytes) {
      const data = JSON.parse(fs.readFileSync(path.join(root, design), 'utf8'));
      if (isStarter(data.genre)) genre = data.genre;
    }
  } catch {
    // A broken design can still be repaired in the studio.
  }
  let workflowTime = 0;
  let sourceChanged = false;
  try {
    const durable = durableMetadata(sessionId);
    const state = durable ? null : loadLoopState(root);
    workflowPhase = durable?.run.phase ?? state?.phase;
    acceptedBuildId = durable?.accepted?.buildId ?? state?.acceptedBuildId;
    if (state) sourceChanged = state.activeSha !== sha256(readLoopSource(root));
    if (workflowPhase) workflowTime = durable?.run.createdAt ?? modified('output/agent-loop/state.json');
  } catch {
    // A damaged checkpoint must not hide editable source.
  }
  let attempt;
  try {
    attempt = latestAttempt(root);
  } catch {
    // Missing or malformed evidence cannot establish a result.
  }
  const output = modified('output/index.html');
  const saved = Math.max(board, scene, preview, output, workflowTime, attempt ? Date.parse(attempt.updatedAt) : 0);
  const resumeForge = sourceChanged || (workflowPhase && workflowPhase !== 'accepted' && workflowPhase !== 'cancelled');
  const surface = resumeForge ? 'forge' : board && board >= Math.max(scene, preview) ? 'design'
    : scene && scene >= preview ? 'scene3d' : !output && (title || genre) ? 'forge' : 'preview';
  return {
    title: title ?? 'Untitled game · ' + sessionId.slice(0, 8),
    surface,
    workflowPhase,
    sourceChanged,
    genre,
    acceptedBuildId,
    updatedAt: new Date(saved || fs.statSync(root).birthtimeMs).toISOString(),
    visible: !!(title || saved),
    buildFailed: !!attempt && attempt.status !== 'built',
    hasBuild: !!output,
  };
}

export function projectSummary(sessionId: string) {
  const root = existingWorkspaceRoot(sessionId);
  if (!root) return null;
  const { visible, ...details } = projectDetails(sessionId, root);
  if (!visible) return null;
  let buildId: string | undefined;
  let engine;
  try {
    const durable=durableMetadata(sessionId);
    const visible=durable && (['awaiting-approval','accepted'].includes(durable.run.phase)?durable.run:durable.accepted);
    if (visible?.buildId && durableBuildDownload(sessionId,visible.buildId,'html')) buildId=visible.buildId;
    const manifest = buildId ? null : readLatestBuild(root);
    if (manifest) {
      readBuildDownload(root, manifest.buildId, 'html');
      buildId = manifest.buildId;
      engine = manifest.engine;
    }
  } catch {
    // Keep drafts accessible even if their archive cannot be verified.
  }
  if (details.acceptedBuildId && details.acceptedBuildId !== buildId) {
    try { durableBuildDownload(sessionId, details.acceptedBuildId, 'html') ?? readBuildDownload(root, details.acceptedBuildId, 'html'); }
    catch { details.acceptedBuildId = undefined; }
  }
  return { sessionId, ...details, hasBuild: !!buildId || details.hasBuild, buildId, engine };
}
