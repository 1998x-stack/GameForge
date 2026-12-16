import fs from 'fs';
import path from 'path';
import { CONFIG } from '@/lib/config';
import { getWorkspace, restoreWorkspace } from '@/lib/workspace/manager';
import { hasSessionCapability } from '@/lib/session/capability';
import { compileScene3DOffline } from '@/lib/scene3d/offline';
import { trackBuild } from '@/lib/build/attempts';
import { storeBuildArtifact } from '@/lib/build/artifacts';
import { Scene3DConflictError, loadScene3D, saveScene3D, writeScene3DPreview } from '@/lib/scene3d/store';

async function workspaceRoot(sessionId: string): Promise<string | null> {
  const registered = getWorkspace(sessionId);
  if (registered) return registered.workspacePath;
  const root = path.join(process.cwd(), 'user_space', sessionId);
  if (!fs.existsSync(path.join(root, 'agent.md'))) return null;
  return (await restoreWorkspace(sessionId)).workspacePath;
}
function guard(request: Request, sessionId: string, mutation: boolean): Response | null {
  if (!CONFIG.validation.uuidPattern.test(sessionId)) {
    return Response.json({ error: 'Invalid session ID' }, { status: 400 });
  }
  if (!hasSessionCapability(sessionId)) {
    return Response.json({ error: 'Session capability required' }, { status: 403 });
  }
  if (mutation) {
    const origin = request.headers.get('origin');
    const target = request.headers.get('host') || new URL(request.url).host;
    const protocol = (request.headers.get('x-forwarded-proto') ||
      new URL(request.url).protocol.replace(':', '')).split(',')[0].trim();
    let match = false;
    try {
      const url = origin ? new URL(origin) : null;
      match = Boolean(url && url.host === target && url.protocol === protocol + ':' &&
        url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password);
    } catch { /* malformed Origin is denied */ }
    if (!match || request.headers.get('sec-fetch-site') === 'cross-site') {
      return Response.json({ error: 'Same-origin request required' }, { status: 403 });
    }
  }
  return null;
}
function errorResponse(error: unknown): Response {
  if (error instanceof Scene3DConflictError) {
    return Response.json({ error: error.message, conflict: true }, { status: 409 });
  }
  const message = error instanceof Error ? error.message : '3D scene operation failed';
  return Response.json({ error: message.slice(0, 240) }, { status: 400 });
}
async function readPayload(request: Request) {
  const length = Number(request.headers.get('content-length') || '0');
  if (length > 110_000) throw new Error('3D scene request too large');
  const raw: unknown = await request.json();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      JSON.stringify(raw).length > 110_000) {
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
    return Response.json(loadScene3D(root), { headers: { 'Cache-Control': 'no-store' } });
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
    const { saved, buildId } = trackBuild(root, () => {
      const html = compileScene3DOffline(scene);
      const saved = saveScene3D(root, scene, revision as string);
      const artifact = storeBuildArtifact(root, html, 'threejs');
      writeScene3DPreview(root, html);
      return { saved, buildId: artifact.buildId, success: true };
    });
    return Response.json({
      ...saved,
      buildId,
      previewUrl: '/api/preview/' + params.sessionId + '?scene3d=' + saved.revision.slice(0, 12),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
