import { expect, it, vi } from 'vitest';
import { PUT } from '@/app/api/source/[sessionId]/route';
import { CONFIG } from '@/lib/config';

vi.mock('@/lib/session/capability', () => ({ hasSessionCapability: () => true }));
vi.mock('@/lib/workspace/projects', () => ({ existingWorkspaceRoot: () => '/unused' }));

const context = { params: { sessionId: '73e2a765-b3de-41ef-baf6-ac107a6999ff' } };
const origin = 'http://localhost:3000';
function save(body: BodyInit) {
  return PUT(new Request(origin + '/api/source/' + context.params.sessionId, {
    method: 'PUT', headers: { origin }, body,
  }), context);
}

it('rejects oversized source envelopes before parsing JSON without Content-Length', async () => {
  expect((await save(' '.repeat(6 * CONFIG.forge.maxSourceBytes + 257))).status).toBe(413);
});

it('checks decoded source bytes separately and preserves syntax diagnostics', async () => {
  const revision = '0'.repeat(64);
  expect((await save(JSON.stringify({ revision, source: '水'.repeat(40_001) }))).status).toBe(413);
  const response = await save(JSON.stringify({ revision, source: 'const =' }));
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ line: 1, column: 7 });
});
