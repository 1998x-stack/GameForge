import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { starterScene3D } from '@/lib/scene3d/model';

vi.mock('@/lib/session/capability', () => ({ hasSessionCapability: vi.fn() }));
vi.mock('@/lib/workspace/manager', () => ({ getWorkspace: vi.fn(), restoreWorkspace: vi.fn() }));
import { hasSessionCapability } from '@/lib/session/capability';
import { getWorkspace } from '@/lib/workspace/manager';
import { GET, PUT, POST } from '@/app/api/scene3d/[sessionId]/route';

const sessionId = '73e2a765-b3de-41ef-baf6-ac107a6999ff';
const context = { params: { sessionId } };
const dirs: string[] = [];
function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-game-scene3d-api-'));
  dirs.push(root);
  fs.mkdirSync(path.join(root, 'output'));
  vi.mocked(getWorkspace).mockReturnValue({
    sessionId, workspacePath: root, createdAt: new Date(), lastActiveAt: new Date(),
  });
  return root;
}
function request(method: 'GET' | 'PUT' | 'POST', data?: unknown, origin?: string) {
  return new Request('http://localhost:3000/api/scene3d/' + sessionId, {
    method, headers: origin ? { Origin: origin, 'Content-Type': 'application/json' } : {},
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(hasSessionCapability).mockReturnValue(true);
});
afterEach(() => dirs.splice(0).forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

describe('3D scene API', () => {
  it('requires a capability and same-origin writes', async () => {
    workspace();
    vi.mocked(hasSessionCapability).mockReturnValue(false);
    expect((await GET(request('GET'), context)).status).toBe(403);
    vi.mocked(hasSessionCapability).mockReturnValue(true);
    expect((await GET(request('GET'), { params: { sessionId: '../bad' } })).status).toBe(400);
    const current = await (await GET(request('GET'), context)).json();
    expect((await PUT(request('PUT', current), context)).status).toBe(403);
    expect((await POST(request('POST', current, 'https://attacker.invalid'), context)).status).toBe(403);
  });
  it('saves levels, builds preview and rejects stale editor snapshots', async () => {
    const root = workspace();
    const first = await (await GET(request('GET'), context)).json();
    expect(first.scene).toEqual(starterScene3D());
    const scene = { ...first.scene, title: 'Ship my level' };
    const savedRes = await PUT(request('PUT', { scene, revision: first.revision },
      'http://localhost:3000'), context);
    expect(savedRes.status).toBe(200);
    const saved = await savedRes.json();
    const conflict = await PUT(request('PUT', { scene, revision: first.revision },
      'http://localhost:3000'), context);
    expect(conflict.status).toBe(409);
    const built = await POST(request('POST', { scene, revision: saved.revision },
      'http://localhost:3000'), context);
    expect(built.status).toBe(200);
    const payload = await built.json();
    expect(payload.previewUrl).toContain('/api/preview/' + sessionId);
    expect(payload.previewUrl).toContain('?build=' + payload.buildId);
    expect(payload.buildId).toMatch(/^[a-f0-9-]{36}$/);
    const builtHtml = fs.readFileSync(path.join(root, 'output/index.html'), 'utf8');
    expect(builtHtml).toContain('data:text/javascript;base64,');
    expect(builtHtml).not.toContain('https://cdn.jsdelivr.net');
    expect(fs.existsSync(path.join(root, 'output/builds', payload.buildId, 'game.zip'))).toBe(true);
  });
  it('rejects blocked starts without losing the saved scene or replacing a valid preview', async () => {
    const root = workspace();
    const read = async () => (await GET(request('GET'), context)).json();
    const build = (data: unknown) => POST(request('POST', data, 'http://localhost:3000'), context);
    expect((await build(await read())).status).toBe(200);
    const first = await read();
    const latest = path.join(root, 'output/latest.json');
    const last = fs.readFileSync(latest, 'utf8');
    const invalid = structuredClone(first);
    invalid.scene.objects[2].position[0] = -6;
    const refused = await build(invalid);
    expect(refused.status).toBe(422);
    expect((await refused.json()).issues[0]).toMatchObject({ code: 'blocked-start', id: 'obstacle_1' });
    expect(await read()).toEqual(first);
    expect(fs.readFileSync(latest, 'utf8')).toBe(last);
    const index = path.join(root, 'output/index.html');
    fs.renameSync(index, index + '.bak');
    fs.mkdirSync(index);
    const next = structuredClone(first);
    next.scene.title = 'Do not publish';
    expect((await build(next)).ok).toBe(false);
    expect(await read()).toEqual(first);
    expect(fs.readFileSync(latest, 'utf8')).toBe(last);
  });
  it('rolls back the scene, output and archives if the last rename fails', async () => {
    const root = workspace();
    const read = async () => (await GET(request('GET'), context)).json();
    const build = (data: unknown) => POST(request('POST', data, 'http://localhost:3000'), context);
    const first = await (await build(await read())).json();
    const builds = path.join(root, 'output/builds');
    const files = ['scene3d.json', 'output/index.html', 'output/build-manifest.json', 'output/latest.json'];
    const snapshot = () => files.map(file => fs.readFileSync(path.join(root, file)));
    const before = snapshot();
    const edited = await read();
    edited.scene.title = 'Interrupted publication';
    const rename = fs.renameSync;
    const pointer = path.join(fs.realpathSync(root), 'output/latest.json');
    const failure = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === pointer) throw new Error('Injected I/O failure');
      rename(from, to);
    });
    try { expect((await build(edited)).ok).toBe(false); }
    finally { failure.mockRestore(); }
    expect(snapshot().every((bytes, i) => bytes.equals(before[i]))).toBe(true);
    expect(fs.readdirSync(builds)).toEqual([first.buildId]);
    expect(fs.readdirSync(path.join(root, 'output')).some(file => file.startsWith('.publish-'))).toBe(false);
    expect((await build(edited)).ok).toBe(true);
  });
  it('recalls an immutable editable version and detects changed snapshots with no write side effects', async () => {
    const root = workspace();
    const get = (suffix = '') => GET(new Request(request('GET').url + suffix), context);
    const first = await (await get()).json();
    const built = await (await POST(request('POST', first, 'http://localhost:3000'), context)).json();
    const old = '?build=' + built.buildId;
    const input = { scene: { ...first.scene, title: 'New draft' }, revision: built.revision };
    expect((await PUT(request('PUT', input, 'http://localhost:3000'), context)).status).toBe(200);
    expect((await (await get(old)).json()).scene).toEqual(first.scene);
    expect((await (await get()).json()).scene.title).toBe('New draft');
    expect((await (await get('?versions=1')).json()).versions[0].buildId).toBe(built.buildId);
    expect((await get('?build=invalid')).status).toBe(400);
    vi.mocked(hasSessionCapability).mockReturnValue(false);
    expect((await get(old)).status).toBe(403);
    vi.mocked(hasSessionCapability).mockReturnValue(true);
    fs.writeFileSync(path.join(root, 'output/builds', built.buildId, 'scene3d.json'), JSON.stringify(input.scene));
    expect((await get(old)).status).toBe(404);
    expect((await (await get('?versions=1')).json()).versions).toEqual([]);
  });
  it('reuses a checked build for repeat export but rebuilds when a download is damaged', async () => {
    const root = workspace();
    const build = async () => {
      const input = await (await GET(request('GET'), context)).json();
      return (await POST(request('POST', input, 'http://localhost:3000'), context)).json();
    };
    const first = await build();
    expect(await build()).toMatchObject({ buildId: first.buildId, reused: true });
    const versions = path.join(root, 'output/builds');
    expect(fs.readdirSync(versions)).toHaveLength(1);
    fs.writeFileSync(path.join(versions, first.buildId, 'game.zip'), 'damaged');
    const fixed = await build();
    expect(fixed.reused).toBe(false);
    expect(fixed.buildId).not.toBe(first.buildId);
    expect(fs.readdirSync(versions)).toHaveLength(2);
  });
  it('does not include malformed request contents in parser errors', async () => {
    const origin = 'http://localhost:3000';
    const response = await PUT(new Request(origin + '/api/scene3d/' + sessionId, {
      method: 'PUT', headers: { origin }, body: 'private draft text',
    }), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid JSON request' });
  });
  it('bounds actual UTF-8 request bytes before JSON parsing, even without Content-Length', async () => {
    const root = workspace();
    const response = await PUT(request('PUT', { padding: '水'.repeat(40000) }, 'http://localhost:3000'), context);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/too large/);
    expect(fs.existsSync(path.join(root, 'scene3d.json'))).toBe(false);
  });
  it('blocks an executable property from reaching the generated HTML', async () => {
    const root = workspace();
    const first = await (await GET(request('GET'), context)).json();
    const scene = { ...first.scene, objects: [
      { ...first.scene.objects[0], javascript: 'alert(1)' },
    ] };
    const response = await POST(request('POST', { scene, revision: first.revision },
      'http://localhost:3000'), context);
    expect(response.status).toBe(400);
    expect(fs.existsSync(path.join(root, 'output/index.html'))).toBe(false);
  });
});
