import { CONFIG } from '@/lib/config';
import { hasSessionCapability } from '@/lib/session/capability';
import { readBuildDownload } from '@/lib/build/artifacts';
import { findBuildWorkspace } from '@/lib/build/workspace';
import { durableBuildDownload } from '@/lib/agent-loop/durable-verify';

export async function GET(
  request: Request,
  { params }: { params: { sessionId: string; buildId: string } },
) {
  const { sessionId, buildId } = params;
  if (!CONFIG.validation.uuidPattern.test(sessionId) ||
      !CONFIG.validation.uuidPattern.test(buildId)) {
    return Response.json({ error: 'Invalid session or build ID' }, { status: 400 });
  }
  if (!hasSessionCapability(sessionId)) {
    return Response.json({ error: 'Session capability required' }, { status: 403 });
  }
  const format = new URL(request.url).searchParams.get('format');
  if (format !== 'html' && format !== 'zip') {
    return Response.json({ error: 'Choose format=html or format=zip' }, { status: 400 });
  }
  const root = findBuildWorkspace(sessionId);
  if (!root) return Response.json({ error: 'Session not found' }, { status: 404 });
  try {
    const artifact = durableBuildDownload(sessionId,buildId,format) ?? readBuildDownload(root, buildId, format);
    return new Response(new Uint8Array(artifact.content), {
      headers: {
        'Content-Type': artifact.mediaType,
        'Content-Disposition': 'attachment; filename="' + artifact.filename + '"',
        'Content-Length': String(artifact.content.length),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': 'sandbox',
      },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return Response.json({ error: 'Build artifact not found' }, { status: 404 });
    }
    return Response.json({ error: 'Build artifact unavailable or failed validation' }, { status: 409 });
  }
}
