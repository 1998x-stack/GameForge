import fs from 'fs';
import path from 'path';
import { projectRequestGuard as guard } from '@/lib/security/request';
import { getWorkspace, restoreWorkspace } from '@/lib/workspace/manager';
import { editGame, ProjectBusyError } from '@/lib/agent-loop/edit-guard';
import { UnplayableLevelError } from '@/lib/scene3d/checks';
import { CONFIG } from '@/lib/config';
import { readBoundedRequest } from '@/lib/security/bounded-body';
import { trackBuild } from '@/lib/build/attempts';
import { Scene3DConflictError, loadScene3D, saveScene3D, buildScene3D,
  listSceneVersions, loadSceneVersion } from '@/lib/scene3d/store';

async function workspaceRoot(sessionId: string): Promise<string | null> {
  const registered = getWorkspace(sessionId);
  if (registered) return registered.workspacePath;
  const root = path.join(process.cwd(), 'user_space', sessionId);
  if (!fs.existsSync(path.join(root, 'agent.md'))) return null;
  return (await restoreWorkspace(sessionId)).workspacePath;
}
function errorResponse(error: unknown): Response {
  if (error instanceof UnplayableLevelError) {
    return Response.json({ error: error.message, issues: error.issues }, { status: 422 });
  }
  if (error instanceof ProjectBusyError) return Response.json({ error: error.message }, { status: 423 });
  if (error instanceof Scene3DConflictError) {
    return Response.json({ error: error.message, conflict: true }, { status: 409 });
  }
  if (error instanceof Error && ('path' in error || 'syscall' in error)) {
    return Response.json({ error: '3D storage unavailable. Check the workspace and retry.' }, { status: 500 });
  }
  const message = error instanceof Error ? error.message : '3D scene operation failed';
  return Response.json({ error: message.slice(0, 240) }, { status: 400 });
}
async function readPayload(request: Request) {
  const length = Number(request.headers.get('content-length') || '0');
  if (length > 110_000) throw new Error('3D scene request too large');
  const bytes = await readBoundedRequest(request, 110_000, '3D scene request too large');
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Expected bounded scene request');
  }
  return raw as { scene?: unknown; revision?: unknown };
}
export async function GET(request: Request, { params }: { params: { sessionId: string } }) {
  const denied = guard(request, params.sessionId, false);
  if (denied) return denied;
  try {
    const root = await workspaceRoot(params.sessionId);
    if (!root) return Response.json({ error: 'Workspace not found' }, { status: 404 });
    const query = new URL(request.url).searchParams;
    const buildId = query.get('build');
    const headers = { 'Cache-Control': 'private, no-store' };
    if (buildId !== null) {
      if (!CONFIG.validation.uuidPattern.test(buildId)) return Response.json({ error: 'Invalid build ID' }, { status: 400 });
      try { return Response.json(loadSceneVersion(root, buildId), { headers }); }
      catch { return Response.json({ error: '3D version unavailable' }, { status: 404 }); }
    }
    if (query.get('versions') === '1') return Response.json({ versions: listSceneVersions(root) }, { headers });
    return Response.json(loadScene3D(root), { headers });
  } catch {
    return Response.json({ error: 'Unable to load 3D scene' }, { status: 500 });
  }
}
export async function PUT(request: Request, { params }: { params: { sessionId: string } }) {
  const denied = guard(request, params.sessionId, true);
  if (denied) return denied;
  try {
    const { scene, revision } = await readPayload(request);
    const root = await workspaceRoot(params.sessionId);
    if (!root) return Response.json({ error: 'Workspace not found' }, { status: 404 });
    return Response.json(saveScene3D(root, scene, revision as string));
  } catch (error) { return errorResponse(error); }
}
/** Build a static preview without modifying Agent scripts or Git history. */
export async function POST(request: Request, { params }: { params: { sessionId: string } }) {
  const denied = guard(request, params.sessionId, true);
  if (denied) return denied;
  try {
    const { scene, revision } = await readPayload(request);
    const root = await workspaceRoot(params.sessionId);
    if (!root) return Response.json({ error: 'Workspace not found' }, { status: 404 });
    const saved = editGame(root, () => trackBuild(root, () => buildScene3D(root, scene, revision as string)));
    return Response.json({
      ...saved,
      previewUrl: '/api/preview/' + params.sessionId + '?build=' + saved.buildId,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
