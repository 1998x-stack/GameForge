import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';
import { prepareStarter } from '@/lib/workspace/starter';
import { GET as source, PUT as save } from '@/app/api/source/[sessionId]/route';
import { GET as workflow, POST as command } from '@/app/api/forge/[sessionId]/route';
import { POST as legacy } from '@/app/api/game-loop/[sessionId]/route';

vi.mock('@/lib/session/capability', () => ({ hasSessionCapability: () => true }));
vi.mock('@/lib/workspace/projects', () => ({ existingWorkspaceRoot: vi.fn() }));

it('keeps Studio edits and legacy approvals out of a queued durable verification until cancellation', async () => {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studio-verify-'));
  const sessionId = randomUUID();
  const context = { params: { sessionId } };
  const root = path.join(temp, sessionId);
  const origin = 'http://localhost:3000';
  function request(method: string, data?: unknown) {
    return new Request(origin + '/api/forge/' + sessionId, { method, headers: { origin }, body: JSON.stringify(data) });
  }
  try {
    for (const name of ['assets', 'scripts', 'output']) fs.mkdirSync(path.join(root, name), { recursive: true });
    prepareStarter(root, 'snake');
    vi.mocked(existingWorkspaceRoot).mockReturnValue(root);
    vi.stubEnv('AI_GAME_DURABLE_ROOT', path.join(temp, 'private'));
    vi.stubEnv('AI_GAME_DURABLE_VERIFY', '1');
    // Freeze inputs only. No worker is launched and no test report is fabricated.
    vi.stubEnv('AI_GAME_RELEASE_SHA', '0'.repeat(40));
    vi.stubEnv('AI_GAME_SANDBOX_IMAGE', 'sha256:' + '1'.repeat(64));
    const initial = await source(request('GET'), context).json();
    const verify = { action: 'verify', commandId: randomUUID(), runId: null, sourceRevision: initial.revision,
      expectedDurableRunId: null, expectedRevision: null };
    const started = await command(request('POST', verify), context);
    expect(started.status).toBe(202);
    const { id } = await started.json();
    const { state } = await (await workflow(request('GET'), context)).json();
    expect(state).toMatchObject({ id, phase: 'planning', durable: true });
    expect(await source(request('GET'), context).json()).toMatchObject({
      runId: id, durableRevision: state.revision, locked: true,
    });
    const change = { source: 'const changed = true;', revision: initial.revision };
    expect((await save(request('PUT', change), context)).status).toBe(423);
    const denied = await legacy(request('POST', { action: 'approve' }), context);
    expect(denied.status).toBe(409);
    expect((await denied.json()).error).toMatch(/Durable Verify requires the Forge command service/);
    const cancel = { action: 'cancel', runId: id, commandId: randomUUID(), expectedRevision: state.revision };
    expect((await command(request('POST', cancel), context)).status).toBe(200);
    expect((await save(request('PUT', change), context)).status).toBe(200);
    expect((await source(request('GET'), context).json()).source).toBe(change.source);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
