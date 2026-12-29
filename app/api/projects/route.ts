import { verifiedSessionIds } from '@/lib/session/capability';
import { projectSummary } from '@/lib/workspace/projects';

export const dynamic = 'force-dynamic';

export async function GET() {
  const projects = verifiedSessionIds().flatMap(sessionId => {
    try {
      const project = projectSummary(sessionId);
      return project ? [project] : [];
    } catch {
      // A single inaccessible draft must not block recovery of other games.
      return [];
    }
  });
  projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.sessionId.localeCompare(b.sessionId));
  return Response.json({ projects }, { headers: { 'Cache-Control': 'private, no-store' } });
}
