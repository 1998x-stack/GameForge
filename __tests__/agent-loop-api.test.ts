import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/session/capability', () => ({
  hasSessionCapability: vi.fn(),
}));
vi.mock('@/lib/workspace/projects', () => ({
  existingWorkspaceRoot: vi.fn(),
}));
vi.mock('@/lib/agent-loop/service', () => ({
  executeHumanLoopDecision: vi.fn(),
  isRunning: () => false,
}));
vi.mock('@/lib/agent-loop/state', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/agent-loop/state')>(),
  loadLoopState: vi.fn(),
}));
import { hasSessionCapability } from '@/lib/session/capability';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';
import { executeHumanLoopDecision } from '@/lib/agent-loop/service';
import { loadLoopState } from '@/lib/agent-loop/state';
import { GET, POST } from '@/app/api/game-loop/[sessionId]/route';

const id = '37940ef5-19c2-4bac-a548-d29220508167';
const ctx = { params: { sessionId: id } };
function req(method: string, headers: Record<string, string> = {}, body?: unknown) {
  return new Request('http://localhost:3000/api/game-loop/' + id, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const sameOrigin = { origin: 'http://localhost:3000' };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(hasSessionCapability).mockReturnValue(true);
  vi.mocked(existingWorkspaceRoot).mockReturnValue('/tmp/game-user-space');
  vi.mocked(loadLoopState).mockReturnValue(null);
  vi.mocked(executeHumanLoopDecision).mockReturnValue(JSON.stringify({ phase: 'accepted' }));
});
describe('project-owner-only agent loop decisions', () => {
  it('denies missing session capability', async () => {
    vi.mocked(hasSessionCapability).mockReturnValue(false);
    expect((await GET(req('GET'), ctx)).status).toBe(403);
    expect((await POST(req('POST', sameOrigin, { action: 'approve' }), ctx)).status).toBe(403);
    expect(executeHumanLoopDecision).not.toHaveBeenCalled();
  });
  it('rejects invalid UUIDs before reading a workspace', async () => {
    expect((await GET(req('GET'), { params: { sessionId: '../etc/passwd' } })).status).toBe(400);
    expect(existingWorkspaceRoot).not.toHaveBeenCalled();
  });
  it('rejects missing, forged and cross-site Origin', async () => {
    expect((await POST(req('POST', {}, { action: 'approve' }), ctx)).status).toBe(403);
    expect((await POST(req('POST', { origin: 'https://evil.example' }, { action: 'cancel' }), ctx)).status).toBe(403);
    expect((await POST(req('POST', { ...sameOrigin, 'sec-fetch-site': 'cross-site' }, { action: 'cancel' }), ctx)).status).toBe(403);
    expect(executeHumanLoopDecision).not.toHaveBeenCalled();
  });
  it('does not expose model-accessible approval operations', async () => {
    const invalid = await POST(req('POST', sameOrigin, { action: 'publish' }), ctx);
    expect(invalid.status).toBe(400);
    expect(executeHumanLoopDecision).not.toHaveBeenCalled();
  });
  it('provides authorized state and user-triggered decision', async () => {
    const get = await GET(req('GET'), ctx);
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual({ state: null });
    const decision = { action: 'approve', reviewed: true, runId: id, expectedRevision: 8, buildId: id };
    vi.mocked(loadLoopState).mockReturnValue({
      id, phase: 'awaiting-approval', revision: 8, buildId: id,
    } as NonNullable<ReturnType<typeof loadLoopState>>);
    for (const change of [{ reviewed: false }, { expectedRevision: 7 }, { buildId: null }, { runId: 'old' }]) {
      expect((await POST(req('POST', sameOrigin, { ...decision, ...change }), ctx)).status).toBe(409);
    }
    expect((await POST(req('POST', sameOrigin, { action: 'approve' }), ctx)).status).toBe(409);
    expect(executeHumanLoopDecision).not.toHaveBeenCalled();
    const post = await POST(req('POST', sameOrigin, decision), ctx);
    expect(post.status).toBe(200);
    expect(await post.json()).toMatchObject({ phase: 'accepted', buildId: id });
    expect(executeHumanLoopDecision).toHaveBeenCalledWith('/tmp/game-user-space', 'approve', decision);
  });
});
