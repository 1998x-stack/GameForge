import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { capabilityCookieName, createCapability } from '@/lib/session/capability';
import { createWorkspace, deleteWorkspace } from '@/lib/workspace/manager';
import { CONFIG } from '@/lib/config';
import { projectRequestGuard } from '@/lib/security/request';
import { installVersion, readVersion } from '@/lib/agent-loop/versions';
import { isStarter, prepareStarter } from '@/lib/workspace/starter';
import { existingWorkspaceRoot, saveProjectTitle, validTitle } from '@/lib/workspace/projects';
import { crystalRelayScene, starterScene3D } from '@/lib/scene3d/model';
import { loadScene3D, saveScene3D } from '@/lib/scene3d/store';

export async function POST(request: Request) {
  let title: string | undefined;
  let template: string | undefined;
  let level: 'starter' | 'crystal' | undefined;
  let chinese = false;
  let version: ReturnType<typeof readVersion> | undefined;
  try {
    const raw = await request.text();
    const body = raw ? JSON.parse(raw) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        (body.title !== undefined && !validTitle(body.title))) throw new Error();
    title = body.title;
    if (body.template !== undefined && !isStarter(body.template)) {
      return NextResponse.json({ error: 'Unknown template' }, { status: 400 });
    }
    template = body.template;
    if (body.level !== undefined) {
      chinese = body.levelLanguage === 'zh';
      if (template || body.from !== undefined || !['starter', 'crystal'].includes(body.level) ||
          (title && /[\u0000-\u001f\u007f]/.test(title))) {
        return NextResponse.json({ error: 'Expected one valid 3D level' }, { status: 400 });
      }
      level = body.level;
    }
    if (body.from !== undefined) {
      const { sessionId, buildId } = body.from ?? {};
      if (template || typeof sessionId !== 'string' || typeof buildId !== 'string' ||
          !CONFIG.validation.uuidPattern.test(buildId)) {
        return NextResponse.json({ error: 'Expected a single verified version' }, { status: 400 });
      }
      const denied = projectRequestGuard(request, sessionId, true);
      if (denied) return denied;
      const root = existingWorkspaceRoot(sessionId);
      if (!root) return NextResponse.json({ error: 'Project unavailable' }, { status: 404 });
      try { version = readVersion(root, buildId); } catch {
        return NextResponse.json({ error: 'Verified version unavailable' }, { status: 409 });
      }
    }
  } catch {
    return NextResponse.json({ error: 'Expected an optional title of 1–100 characters' }, { status: 400 });
  }
  const sessionId = crypto.randomUUID();
  // Stage 3 design boards are usable before the first chat message.
  // Prepare the file-native project during explicit session creation,
  // not as a side effect of a read-only design-board GET.
  try {
    const workspace = await createWorkspace(sessionId, { emptyScripts: !!version });
    if (version) installVersion(workspace.workspacePath, version);
    if (template) prepareStarter(workspace.workspacePath, template);
    if (level) {
      const scene = level === 'crystal' ? crystalRelayScene(chinese) : starterScene3D(chinese);
      if (title) scene.title = title.trim();
      saveScene3D(workspace.workspacePath, scene, loadScene3D(workspace.workspacePath).revision);
    }
    if (title) saveProjectTitle(sessionId, title);
  } catch {
    await deleteWorkspace(sessionId).catch(() => {});
    return NextResponse.json({ error: 'Could not initialize game workspace' }, { status: 500 });
  }
  const response = NextResponse.json({ sessionId });
  response.cookies.set(capabilityCookieName(sessionId), createCapability(sessionId), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  return response;
}
