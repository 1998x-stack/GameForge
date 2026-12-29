import { durableBuildDownload, durablePreview } from '@/lib/agent-loop/durable-verify';
import fs from 'fs/promises';
import path from 'path';
import { CONFIG } from '@/lib/config';
import { readBuildDownload, readLatestBuild } from '@/lib/build/artifacts';
import { previewResponse } from '@/lib/build/preview';
import { hasSessionCapability } from '@/lib/session/capability';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';

export async function GET(request: Request, { params }: { params: { sessionId: string } }) {
  const { sessionId } = params;
  const uuid = CONFIG.validation.uuidPattern;
  if (!uuid.test(sessionId)) return new Response('Invalid session ID format', { status: 400 });
  if (!hasSessionCapability(sessionId)) return new Response('Session capability required', { status: 403 });
  const id = new URL(request.url).searchParams.get('build');
  if (id !== null && !uuid.test(id)) return new Response('Invalid build ID', { status: 400 });
  // Checks the real root, directories and legacy output file even after a server restart.
  const root = existingWorkspaceRoot(sessionId);
  if (!root) return new Response('Session not found', { status: 404 });
  try {
    const durable = id ? durableBuildDownload(sessionId, id, 'html')?.content.toString('utf8') : durablePreview(sessionId);
    if (durable != null) return previewResponse(durable);
    // Resolve the committed version first. A legacy unversioned project may
    // only have output/index.html.
    const version = id ?? readLatestBuild(root)?.buildId;
    const html = version ? readBuildDownload(root, version, 'html').content.toString('utf8')
      : await fs.readFile(path.join(root, 'output', 'index.html'), 'utf8');
    return previewResponse(html);
  } catch {
    return new Response('Build output not found. Run a build first.', { status: 404 });
  }
}
