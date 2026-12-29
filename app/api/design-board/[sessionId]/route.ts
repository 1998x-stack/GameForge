import { readBoundedJson, RequestTooLargeError } from '@/lib/security/bounded-body';
import { projectRequestGuard as guard } from '@/lib/security/request';
import { CONFIG } from '@/lib/config';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';
import { BoardConflictError, loadBoardWorkspace, saveDesignBoard } from '@/lib/design-board/store';

export async function GET(request: Request, { params }: { params: { sessionId: string } }) {
  const denied = guard(request, params.sessionId, false);
  if (denied) return denied;
  try {
    const root = existingWorkspaceRoot(params.sessionId);
    if (!root) return Response.json({ error: 'Workspace not found' }, { status: 404 });
    return Response.json(loadBoardWorkspace(root), { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ error: 'Unable to load design board' }, { status: 500 });
  }
}
export async function PUT(request: Request, { params }: { params: { sessionId: string } }) {
  const denied = guard(request, params.sessionId, true);
  if (denied) return denied;
  try {
    const body = await readBoundedJson(request, CONFIG.designBoard.maxRequestBytes, 'Board payload too large');
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return Response.json({ error: 'Expected design board object' }, { status: 400 });
    }
    const { board, revision } = body as Record<string, unknown>;
    const root = existingWorkspaceRoot(params.sessionId);
    if (!root) return Response.json({ error: 'Workspace not found' }, { status: 404 });
    const result = saveDesignBoard(root, board, revision as string);
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof RequestTooLargeError) return Response.json({ error: err.message }, { status: 413 });
    if (err instanceof BoardConflictError) {
      return Response.json({ error: err.message, conflict: true }, { status: 409 });
    }
    return Response.json({
      error: (err instanceof Error ? err.message : 'Unable to save board').slice(0, 240),
    }, { status: 400 });
  }
}
