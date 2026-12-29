import { durableMetadata, readDurableProject } from '@/lib/agent-loop/durable-verify';
import { projectRequestGuard } from '@/lib/security/request';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';
import { CommandError, executeCommand } from '@/lib/agent-loop/commands';
import { loadLoopState } from '@/lib/agent-loop/state';

export async function GET(request: Request, { params }: { params: { sessionId: string } }) {
  const rejected = projectRequestGuard(request, params.sessionId, false);
  if (rejected) return rejected;
  try {
    const root = existingWorkspaceRoot(params.sessionId);
    if (!root) return Response.json({ error: 'Workspace not found' }, { status: 404 });
    return Response.json({ state: readDurableProject(params.sessionId)?.state ?? loadLoopState(root) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return Response.json({ error: 'Unable to load workflow' }, { status: 500 });
  }
}
export async function POST(request: Request, { params }: { params: { sessionId: string } }) {
  const rejected = projectRequestGuard(request, params.sessionId, true);
  if (rejected) return rejected;
  try {
    const root = existingWorkspaceRoot(params.sessionId);
    if (!root) return Response.json({ error: 'Workspace not found' }, { status: 404 });
    if (durableMetadata(params.sessionId)) {
      return Response.json({ error: 'Durable Verify requires the Forge command service' }, { status: 409 });
    }
    const { body, status } = executeCommand(root, await request.json().catch(() => null), true);
    return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof CommandError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: 'Unable to update workflow. Refresh and review the current build.' }, { status: 409 });
  }
}
