import { visibleDurableBuild, durableBuildDownload } from '@/lib/agent-loop/durable-verify';
import { CONFIG } from '@/lib/config';
import { hasSessionCapability } from '@/lib/session/capability';
import { readLatestBuild } from '@/lib/build/artifacts';
import { findBuildWorkspace } from '@/lib/build/workspace';

export async function GET(_request: Request, { params }: { params: { sessionId: string } }) {
  if (!CONFIG.validation.uuidPattern.test(params.sessionId)) {
    return Response.json({ error: 'Invalid session ID' }, { status: 400 });
  }
  if (!hasSessionCapability(params.sessionId)) {
    return Response.json({ error: 'Session capability required' }, { status: 403 });
  }
  const root = findBuildWorkspace(params.sessionId);
  if (!root) return Response.json({ error: 'Session not found' }, { status: 404 });
  try {
    const visible = visibleDurableBuild(params.sessionId);
    if (visible?.buildId && durableBuildDownload(params.sessionId, visible.buildId, 'html')) {
      const latest = { buildId: visible.buildId, engine: '2d', offline: true };
      return Response.json({ latest }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    return Response.json({ latest: readLatestBuild(root) }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch {
    return Response.json({ error: 'Unable to load build metadata' }, { status: 500 });
  }
}
