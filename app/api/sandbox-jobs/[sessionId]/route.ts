import fs from 'fs';
import { CONFIG } from '@/lib/config';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';
import { parseGameDesignDocument } from '@/lib/game-design/gdd';
import { compileGameDesign } from '@/lib/game-design/compiler';
import { assetRequestGuard } from '@/lib/assets/access';
import { parseGameTestContract } from '@/lib/runtime/game-contract';
import { enqueueSandboxJob, readSandboxJob, cancelSandboxJob } from '@/lib/sandbox/jobs';
import { imageReference } from '@/lib/sandbox/runner';
import { validateWorkspacePath } from '@/lib/security/validation';

export const runtime = 'nodejs';
type Context = { params: { sessionId: string } };
function getId(request: Request): string {
  const id = new URL(request.url).searchParams.get('id');
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Query parameter id must be a job UUID');
  }
  return id;
}
export async function GET(request: Request, { params }: Context) {
  const denied = assetRequestGuard(request, params.sessionId, false);
  if (denied) return denied;
  try {
    const root = existingWorkspaceRoot(params.sessionId);
    if (!root) return Response.json({ error: 'Workspace missing' }, { status: 404 });
    const job = readSandboxJob(root, getId(request));
    return Response.json(job || { error: 'Job not found' }, {
      status: job ? 200 : 404, headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message.slice(0, 200) : 'Failed' }, { status: 400 });
  }
}
export async function POST(request: Request, { params }: Context) {
  const denied = assetRequestGuard(request, params.sessionId, true);
  if (denied) return denied;
  try {
    // Reject missing Docker configuration before opening user-created files.
    imageReference(process.env.AI_GAME_SANDBOX_IMAGE);
    const root = existingWorkspaceRoot(params.sessionId);
    if (!root) return Response.json({ error: 'Workspace missing' }, { status: 404 });
    const read = (name: string, limit: number) => {
      const file = validateWorkspacePath(name, root, true);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size > limit) throw new Error('Missing or oversized ' + name);
      return fs.readFileSync(file, 'utf8');
    };
    const html = read('output/index.html', CONFIG.sandbox.maxHtmlBytes);
    const tests = validateWorkspacePath('game.test.json', root, true);
    const contract = fs.lstatSync(tests, { throwIfNoEntry: false })
      ? parseGameTestContract(JSON.parse(read('game.test.json', CONFIG.forge.maxDesignBytes)))
      : compileGameDesign(parseGameDesignDocument(JSON.parse(read('game.design.json', CONFIG.forge.maxDesignBytes)))).contract;
    if (!contract) throw new Error('No automated tests in the design');
    const job = enqueueSandboxJob(root, html, contract);
    return Response.json(job, { status: 202, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 200) : 'Sandbox unavailable';
    return Response.json({ error: message }, {
      status: /busy|active|capacity/.test(message) ? 409 : 400,
    });
  }
}
export async function DELETE(request: Request, { params }: Context) {
  const denied = assetRequestGuard(request, params.sessionId, true);
  if (denied) return denied;
  try {
    const root = existingWorkspaceRoot(params.sessionId);
    if (!root) return Response.json({ error: 'Workspace missing' }, { status: 404 });
    const job = cancelSandboxJob(root, getId(request));
    return Response.json(job || { error: 'Job not found' }, {
      status: job ? 200 : 404, headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message.slice(0, 200) : 'Failed' }, { status: 400 });
  }
}
