import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { capabilityCookieName, createCapability } from '@/lib/session/capability';
import { createWorkspace } from '@/lib/workspace/manager';

import { saveProjectTitle, validTitle } from '@/lib/workspace/projects';

export async function POST(request: Request) {
  let title: string | undefined;
  try {
    const raw = await request.text();
    const body = raw ? JSON.parse(raw) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        (body.title !== undefined && !validTitle(body.title))) throw new Error();
    title = body.title;
  } catch {
    return NextResponse.json({ error: 'Expected an optional title of 1–100 characters' }, { status: 400 });
  }
  const sessionId = crypto.randomUUID();
  // Stage 3 design boards are usable before the first chat message.
  // Prepare the file-native project during explicit session creation,
  // not as a side effect of a read-only design-board GET.
  try {
    await createWorkspace(sessionId);
    if (title) saveProjectTitle(sessionId, title);
  } catch {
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
