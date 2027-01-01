import { afterEach, describe, expect, it } from 'vitest';
import path from 'path';
import { forgeStateDatabase, forgeStateDirectory } from '@/lib/agent-loop/job-store';

const previous = process.env.AI_GAME_STATE_ROOT;
afterEach(() => {
  if (previous === undefined) delete process.env.AI_GAME_STATE_ROOT;
  else process.env.AI_GAME_STATE_ROOT = previous;
});

describe('configurable Forge state root', () => {
  it('defaults to the repository checkout', () => {
    delete process.env.AI_GAME_STATE_ROOT;
    expect(forgeStateDirectory()).toBe(path.join(process.cwd(), '.gameforge'));
    expect(forgeStateDatabase()).toBe(path.join(process.cwd(), '.gameforge', 'forge.sqlite'));
  });

  it('accepts an explicit absolute private directory', () => {
    process.env.AI_GAME_STATE_ROOT = '/var/lib/gameforge-state';
    expect(forgeStateDirectory()).toBe('/var/lib/gameforge-state');
    expect(forgeStateDatabase()).toBe('/var/lib/gameforge-state/forge.sqlite');
  });

  it('rejects relative and empty-ish overrides', () => {
    process.env.AI_GAME_STATE_ROOT = 'relative/state';
    expect(() => forgeStateDirectory()).toThrow('absolute');
    process.env.AI_GAME_STATE_ROOT = '   ';
    expect(forgeStateDirectory()).toBe(path.join(process.cwd(), '.gameforge'));
  });
});
