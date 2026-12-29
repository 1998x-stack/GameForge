import { afterEach, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { existingWorkspaceRoot, projectSummary } from '@/lib/workspace/projects';
import { cleanupStaleWorkspaces, getWorkspace } from '@/lib/workspace/manager';
import { capabilityCookieName, createCapability } from '@/lib/session/capability';
import { GET as projects } from '@/app/api/projects/route';
import { GET as session } from '@/app/api/session/[sessionId]/route';
import { POST } from '@/app/api/session/route';
import { storeBuildArtifact } from '@/lib/build/artifacts';
import { trackBuild } from '@/lib/build/attempts';

const jar: Array<{ name: string; value: string }> = [];
vi.mock('next/headers', () => ({ cookies: () => ({ getAll: () => jar }) }));
const created: string[] = [];
const base = path.join(process.cwd(), 'user_space');
const request = () => new Request('http://localhost/');
async function create(title?: string) {
  const response = await POST(new Request('http://localhost/api/session', {
    method: 'POST', body: JSON.stringify({ title }),
  }));
  expect(response.status).toBe(200);
  const { sessionId } = await response.json();
  created.push(sessionId);
  return { id: sessionId as string, root: path.join(base, sessionId) };
}
afterEach(async () => {
  await cleanupStaleWorkspaces(-1);
  jar.length = 0;
  for (const id of created.splice(0)) {
    fs.rmSync(path.join(base, id), { recursive: true, force: true });
    fs.rmSync(path.join(base, '.projects', id + '.json'), { force: true });
  }
});

it('opens a named, editable 3D preset and rejects ambiguous template selections', async () => {
  const make = (data: unknown) => POST(new Request('http://localhost/api/session', {
    method: 'POST', body: JSON.stringify(data),
  }));
  for (const body of [{ level: 'missing' }, { level: 'crystal', template: 'snake' },
    { level: 'starter', from: {} }, { level: ['crystal'] }]) {
    expect((await make(body)).status).toBe(400);
  }
  const reply = await make({ title: 'Crystal Station', level: 'crystal' });
  expect(reply.status).toBe(200);
  const { sessionId } = await reply.json();
  created.push(sessionId);
  const scene = JSON.parse(fs.readFileSync(path.join(base, sessionId, 'scene3d.json'), 'utf8'));
  expect(scene.title).toBe('Crystal Station');
  expect(scene.objects.filter((obj: { role: string }) => obj.role === 'pickup')).toHaveLength(3);
  expect(projectSummary(sessionId)).toMatchObject({ surface: 'scene3d', hasBuild: false });
});

it('restores a board-only draft after eviction without initializing or registering anything', async () => {
  const { id, root } = await create('Board game');
  const board = path.join(root, 'design.board.json');
  const content = JSON.stringify({ schemaVersion: 1, title: 'Board', nodes: [], edges: [] });
  fs.writeFileSync(board, content);
  await cleanupStaleWorkspaces(-1);
  const files = fs.readdirSync(root);
  const response = await session(request(), { params: { sessionId: id } });
  expect(await response.json()).toMatchObject({ messages: [], title: 'Board game', surface: 'design' });
  expect(getWorkspace(id)).toBeNull();
  expect(fs.readdirSync(root)).toEqual(files);
  expect(fs.readFileSync(board, 'utf8')).toBe(content);
});

it('lists only signed, nonempty or named drafts without including chat or paths', async () => {
  const named = await create('Orbit');
  const empty = await create();
  const foreign = await create('Hidden');
  fs.writeFileSync(path.join(named.root, 'session.jsonl'), 'private transcript');
  for (const { id } of [named, empty, foreign]) {
    jar.push({ name: capabilityCookieName(id), value: createCapability(id === foreign.id ? named.id : id) });
  }
  jar.push({ name: 'ai-game-capability-../bad', value: createCapability('../bad') });
  const response = await projects();
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const body = await response.json();
  expect(body.projects).toHaveLength(1);
  expect(body.projects[0]).toMatchObject({ sessionId: named.id, title: 'Orbit' });
  expect(JSON.stringify(body)).not.toMatch(/private transcript|user_space|Hidden/);
  fs.writeFileSync(path.join(empty.root, 'scripts/game.js'), 'game');
  expect((await (await projects()).json()).projects).toHaveLength(2);
});

it('keeps the earlier archive after failure and matches repeated call IDs only within each turn', async () => {
  const { id, root } = await create();
  const call = { role: 'assistant', content: '', tool_calls: [{ name: 'build_game', id: 'repeat', arguments: {} }] };
  const result = (content: string) => ({ role: 'tool', tool_call_id: 'repeat', content });
  fs.writeFileSync(path.join(root, 'session.jsonl'),
    [call, result('BUILD SUCCESS.'), call, result('BUILD FAILED with errors'), call]
      .map(row => JSON.stringify(row)).join('\n'));
  const { buildId } = storeBuildArtifact(root, 'game', '2d');
  trackBuild(root, () => ({ success: false }));
  expect(projectSummary(id)).toMatchObject({ buildFailed: true, buildId });
  const { messages } = await (await session(request(), { params: { sessionId: id } })).json();
  expect(messages.map((m: { buildResult?: boolean }) => m.buildResult)).toEqual([true, false, undefined]);
  fs.writeFileSync(path.join(root, 'output/builds', buildId, 'index.html'), 'tampered');
  expect(projectSummary(id)?.buildId).toBeUndefined();
});

it('rejects symlinked roots, transcripts and missing projects without recreating files', async () => {
  const { root, id } = await create();
  const other = crypto.randomUUID();
  expect(existingWorkspaceRoot(other)).toBeNull();
  expect(fs.existsSync(path.join(base, other))).toBe(false);
  fs.symlinkSync(root, path.join(base, other));
  created.push(other);
  expect(existingWorkspaceRoot(other)).toBeNull();
  fs.symlinkSync(path.join(root, 'agent.md'), path.join(root, 'session.jsonl'));
  expect(existingWorkspaceRoot(id)).toBeNull();
});
