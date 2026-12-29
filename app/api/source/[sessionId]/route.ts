import { readDurableProject } from '@/lib/agent-loop/durable-verify';
import { readBoundedJson, RequestTooLargeError } from '@/lib/security/bounded-body';
import { parse } from 'acorn';
import { CONFIG } from '@/lib/config';
import { projectRequestGuard } from '@/lib/security/request';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';
import { editGame, gameLocked, ProjectBusyError } from '@/lib/agent-loop/edit-guard';
import { loadLoopState, readLoopSource, sha256, writeLoopSource } from '@/lib/agent-loop/state';
import { currentStore, projectKey } from '@/lib/agent-loop/job-store';
import { readVersion } from '@/lib/agent-loop/versions';

type Context = { params: { sessionId: string } };
function result(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export function GET(request: Request, { params: { sessionId } }: Context) {
  const denied = projectRequestGuard(request, sessionId, false);
  if (denied) return denied;
  const root = existingWorkspaceRoot(sessionId);
  if (!root) return result({ error: 'Project unavailable' }, 404);
  const buildId = new URL(request.url).searchParams.get('build');
  if (buildId !== null) {
    if (!CONFIG.validation.uuidPattern.test(buildId)) return result({ error: 'Invalid build ID' }, 400);
    try {
      // Never return a live edit token with an archived file.
      return result({ buildId, source: readVersion(root, buildId).source });
    } catch {
      return result({ error: 'Verified source unavailable' }, 404);
    }
  }
  try {
    const source = readLoopSource(root);
    const durable = readDurableProject(sessionId);
    const state = durable?.state ?? loadLoopState(root);
    const versions = currentStore()?.versions(projectKey(root), state?.acceptedBuildId) ?? [];
    return result({ durableRevision: durable?.state.revision, source, revision: sha256(source), locked: gameLocked(root), runId: state?.id ?? null,
      versions, acceptedBuildId: state?.acceptedBuildId });
  } catch {
    return result({ error: 'Source unavailable. Check scripts/game.js and the 120 KB limit.' }, 409);
  }
}

export async function PUT(request: Request, { params: { sessionId } }: Context) {
  const denied = projectRequestGuard(request, sessionId, true);
  if (denied) return denied;
  const root = existingWorkspaceRoot(sessionId);
  if (!root) return result({ error: 'Project unavailable' }, 404);
  const { maxSourceBytes } = CONFIG.forge;
  let input: unknown;
  try {
    // Each source byte may be represented by a six-character JSON escape.
    input = await readBoundedJson(request, 6 * maxSourceBytes + 256, 'File too large');
  } catch (error) {
    if (error instanceof RequestTooLargeError) return result({ error: error.message }, 413);
    return result({ error: 'Expected JavaScript and the saved revision' }, 400);
  }
  if (!input || typeof input !== 'object' || !('source' in input) || !('revision' in input) ||
      typeof input.source !== 'string' || !input.source.trim() ||
      typeof input.revision !== 'string' || !/^[a-f0-9]{64}$/.test(input.revision)) {
    return result({ error: 'Expected JavaScript and the saved revision' }, 400);
  }
  const { source, revision } = input;
  if (Buffer.byteLength(source) > maxSourceBytes) return result({ error: 'File too large' }, 413);
  try {
    parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch (error) {
    const location = (error as { loc?: { line: number; column: number } }).loc;
    return result({ error: 'Invalid JavaScript', line: location?.line, column: (location?.column ?? 0) + 1 }, 422);
  }
  try {
    // Share the same write lock as Forge commands across tabs and server processes.
    return editGame(root, () => {
      const saved = readLoopSource(root);
      if (sha256(saved) !== revision && source !== saved) return result({ error: 'Source changed' }, 409);
      if (source !== saved) writeLoopSource(root, source);
      return result({ revision: sha256(source) });
    });
  } catch (error) {
    if (error instanceof ProjectBusyError) return result({ error: error.message }, 423);
    return result({ error: 'Could not save scripts/game.js' }, 409);
  }
}
