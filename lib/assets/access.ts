import fs from 'fs';
import path from 'path';
import { getWorkspace, restoreWorkspace } from '@/lib/workspace/manager';
export { projectRequestGuard as assetRequestGuard } from '@/lib/security/request';

export async function assetWorkspace(sessionId: string): Promise<string | null> {
  const current = getWorkspace(sessionId);
  if (current) return current.workspacePath;
  const root = path.join(process.cwd(), 'user_space', sessionId);
  if (!fs.existsSync(path.join(root, 'agent.md'))) return null;
  return (await restoreWorkspace(sessionId)).workspacePath;
}
