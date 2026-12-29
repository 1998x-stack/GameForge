import { buildGame } from '@/lib/build/packager';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';
import { CONFIG } from '@/lib/config';
import { projectRequestGuard } from '@/lib/security/request';
import { editGame, ProjectBusyError } from '@/lib/agent-loop/edit-guard';

export async function POST(request: Request) {
  try {
    const { sessionId } = (await request.json().catch(() => null)) ?? {};

    if (!sessionId || !CONFIG.validation.uuidPattern.test(sessionId)) {
      return Response.json(
        { error: 'Missing required field: sessionId' },
        { status: 400 },
      );
    }
    const rejected = projectRequestGuard(request, sessionId, true);
    if (rejected) return rejected;

    const root = existingWorkspaceRoot(sessionId);
    if (!root) {
      return Response.json({ error: 'Session not found' }, { status: 404 });
    }

    const result = editGame(root, () => buildGame(root));

    return Response.json({
      success: result.success ?? result.errors.length === 0,
      previewUrl: `/api/preview/${sessionId}`,
      errors: result.errors,
      buildId: result.buildId,
    });
  } catch (error) {
    if (error instanceof ProjectBusyError) return Response.json({ error: error.message }, { status: 423 });
    return Response.json(
      {
        error: 'Build crashed. Check the workspace and try again.',
      },
      { status: 500 },
    );
  }
}
