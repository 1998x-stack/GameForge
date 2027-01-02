import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG } from '@/lib/config';
import {
  modelAllowedForProvider, providerDefaults, providerFetch, providerForBaseUrl, providerForModel,
  providerLabel, providerRequestExtras, withProviderExtras,
} from '@/lib/provider';

const create = vi.fn();
vi.mock('openai', () => ({
  // Must be constructible: the adapters call `new OpenAI(...)`.
  default: vi.fn(function () {
    return { chat: { completions: { create } } };
  }),
}));

describe('provider defaults and request extras', () => {
  it('infers the provider from the allow-listed endpoint host', () => {
    expect(providerForBaseUrl(CONFIG.providers.iagent.defaultBaseUrl)).toBe('iagent');
    expect(providerForBaseUrl('https://iagent.iauto.com/v1/')).toBe('iagent');
    expect(providerForBaseUrl(CONFIG.providers.deepseek.defaultBaseUrl)).toBe('deepseek');
    expect(providerForBaseUrl('https://api.deepseek.com/v1')).toBe('deepseek');
    expect(providerForBaseUrl('not a url')).toBe('deepseek');
  });

  it('keys defaults and labels off the provider name', () => {
    expect(providerDefaults('iagent')).toEqual(CONFIG.providers.iagent);
    expect(providerDefaults('DeepSeek')).toEqual(CONFIG.providers.deepseek);
    expect(providerLabel('iagent')).toBe('iAgent');
    expect(providerLabel('deepseek')).toBe('DeepSeek');
    // Unknown names fall back to the DeepSeek defaults instead of throwing.
    expect(providerDefaults('unknown')).toEqual(CONFIG.providers.deepseek);
  });

  it('keeps model ids scoped to their provider', () => {
    expect(providerForModel('iagent/standard')).toBe('iagent');
    expect(providerForModel('deepseek-v4-pro')).toBe('deepseek');
    expect(providerForModel('other/model')).toBeUndefined();
    expect(providerForModel('not a model')).toBeUndefined();
    expect(modelAllowedForProvider('iagent', 'iagent/standard')).toBe(true);
    expect(modelAllowedForProvider('iagent', 'deepseek-v4-pro')).toBe(false);
    expect(modelAllowedForProvider('deepseek', 'deepseek-v4-pro')).toBe(true);
    expect(modelAllowedForProvider('deepseek', 'iagent/standard')).toBe(false);
  });

  it('disables model thinking for iAgent only', () => {
    expect(providerRequestExtras('iagent')).toEqual({ chat_template_kwargs: { thinking: false } });
    expect(providerRequestExtras('deepseek')).toEqual({});
    expect(providerRequestExtras('deepseek')).not.toHaveProperty('chat_template_kwargs');
    expect(withProviderExtras('iagent', { model: 'iagent/standard' })).toEqual({
      model: 'iagent/standard', chat_template_kwargs: { thinking: false },
    });
    expect(withProviderExtras('deepseek', { model: 'deepseek-v4-pro' })).toEqual({
      model: 'deepseek-v4-pro',
    });
  });
});

describe('forge loop driver requests', () => {
  beforeEach(() => { create.mockReset(); });

  it('asks iAgent with thinking off and fits the completion into the remaining budget', async () => {
    const { createProductionLoopDriver } = await import('@/lib/agent-loop/adapter');
    create.mockResolvedValueOnce({
      choices: [{ message: { content: 'window.__GAME_TEST__ = {getState: () => ({})};' } }],
      usage: { total_tokens: 900 },
    });
    const driver = createProductionLoopDriver('/tmp/unused', {
      provider: 'iagent', model: 'iagent/standard', apiKey: 'test-key', baseUrl: CONFIG.providers.iagent.defaultBaseUrl,
    });
    const output = await driver.generate({
      goal: 'Rename the menu and keep controls intact', design: 'd'.repeat(8000), current: 'c'.repeat(8000),
      failure: '', attempt: 1, remainingTokens: 9000,
    });
    const body = create.mock.calls[0][0] as Record<string, unknown>;
    expect(body.chat_template_kwargs).toEqual({ thinking: false });
    expect(body.max_tokens as number).toBeGreaterThan(600);
    expect(body.max_tokens as number).toBeLessThanOrEqual(4500);
    expect(JSON.stringify(body)).not.toContain('test-key');
    expect(output.tokens).toBe(900);
    expect(output.source).toContain('__GAME_TEST__');
  });

  it('never sends the iAgent-only flag to DeepSeek and reports the provider error status', async () => {
    const { createProductionLoopDriver } = await import('@/lib/agent-loop/adapter');
    create.mockRejectedValueOnce(Object.assign(new Error('gateway said no'), { status: 429 }));
    const driver = createProductionLoopDriver('/tmp/unused', {
      provider: 'deepseek', model: 'deepseek-v4-pro', apiKey: 'deepseek-secret',
    });
    await expect(driver.generate({
      goal: 'Rename the menu and keep controls intact', design: 'design', current: '', failure: '',
      attempt: 1, remainingTokens: 20000,
    })).rejects.toThrow(/DeepSeek request failed \(HTTP 429\).*gateway said no/);
    const body = create.mock.calls[0][0] as Record<string, unknown>;
    expect(body).not.toHaveProperty('chat_template_kwargs');
    expect(body.max_tokens).toBe(4500);
  });

  it('redacts credentials from provider error details', async () => {
    const { createProductionLoopDriver } = await import('@/lib/agent-loop/adapter');
    const secret = 'sk-review-secret-value';
    create.mockRejectedValueOnce(Object.assign(new Error('rejected key ' + secret), { status: 401 }));
    const driver = createProductionLoopDriver('/tmp/unused', {
      provider: 'deepseek', model: 'deepseek-v4-pro', apiKey: secret,
    });
    let message = '';
    try {
      await driver.generate({
        goal: 'Rename the menu and keep controls intact', design: 'design', current: '', failure: '',
        attempt: 1, remainingTokens: 20000,
      });
    } catch (error) { message = (error as Error).message; }
    expect(message).toContain('HTTP 401');
    expect(message).toContain('[REDACTED]');
    expect(message).not.toContain(secret);
  });

  it('refuses to spend a call when the remaining token budget cannot hold a source file', async () => {
    const { createProductionLoopDriver } = await import('@/lib/agent-loop/adapter');
    const driver = createProductionLoopDriver('/tmp/unused', {
      provider: 'iagent', model: 'iagent/standard', apiKey: 'test-key',
    });
    await expect(driver.generate({
      goal: 'Rename the menu and keep controls intact', design: 'd'.repeat(8000), current: 'c'.repeat(8000),
      failure: '', attempt: 2, remainingTokens: 1500,
    })).rejects.toThrow(/budget too small/);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('DeepSeekAgent iAgent compatibility', () => {
  it('keeps the iAgent `reasoning` field and sends thinking off with tools', async () => {
    const { DeepSeekAgent } = await import('@/lib/agent/deepseek');
    create.mockReset();
    create.mockResolvedValueOnce({
      choices: [{
        finish_reason: 'stop',
        message: { role: 'assistant', content: 'done', reasoning: 'visible chain' },
      }],
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    });
    const agent = new DeepSeekAgent({
      provider: 'iagent', model: 'iagent/standard', apiKey: 'test-key',
      baseUrl: CONFIG.providers.iagent.defaultBaseUrl, fallbackModel: 'iagent/standard',
    }, 'system prompt', '/tmp/unused');
    const events: Array<{ type: string; content?: string }> = [];
    const response = await agent.sendMessageStream('hello', event => { events.push(event as never); });
    const body = create.mock.calls[0][0] as Record<string, unknown>;
    expect(body.chat_template_kwargs).toEqual({ thinking: false });
    expect(events.some(event => event.type === 'reasoning' && event.content === 'visible chain')).toBe(true);
    expect(agent.getHistory().at(-1)?.reasoning_content).toBe('visible chain');
    expect(response.message).toBe('done');
  });
});

describe('iAgent multi-turn reasoning echo', () => {
  it('echoes the gateway reasoning trace back across a tool-call turn', async () => {
    const { DeepSeekAgent } = await import('@/lib/agent/deepseek');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'iagent-reasoning-'));
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.writeFileSync(path.join(root, 'scripts/game.js'), 'const start = 1;\n');
    try {
      create.mockReset();
      create
        .mockResolvedValueOnce({
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant', content: null, reasoning: 'first trace',
              tool_calls: [{ id: 'call_1', type: 'function',
                function: { name: 'read_file', arguments: JSON.stringify({ path: 'scripts/game.js' }) } }],
            },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        })
        .mockResolvedValueOnce({
          choices: [{
            finish_reason: 'stop',
            message: { role: 'assistant', content: 'read complete', reasoning: 'second trace' },
          }],
          usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
        });

      const agent = new DeepSeekAgent({
        provider: 'iagent', model: 'iagent/standard', apiKey: '***',
        baseUrl: CONFIG.providers.iagent.defaultBaseUrl, fallbackModel: 'iagent/standard',
      }, 'system prompt', root);
      const response = await agent.sendMessage('inspect the source');

      expect(response.message).toBe('read complete');
      expect(create).toHaveBeenCalledTimes(2);
      const first = create.mock.calls[0][0] as Record<string, unknown>;
      const second = create.mock.calls[1][0] as Record<string, unknown>;
      expect(first.chat_template_kwargs).toEqual({ thinking: false });
      expect(second.chat_template_kwargs).toEqual({ thinking: false });
      const messages = second.messages as Array<Record<string, unknown>>;
      const assistantWithTool = messages.find(m => m.role === 'assistant' && m.tool_calls);
      expect(assistantWithTool?.reasoning_content).toBe('first trace');
      // The gateway's `reasoning` key is never forwarded; only reasoning_content is echoed.
      expect(assistantWithTool).not.toHaveProperty('reasoning');
      expect(messages.some(m => m.role === 'tool' && m.tool_call_id === 'call_1')).toBe(true);
      // History keeps the trace for the next turn.
      expect(agent.getHistory().at(-1)?.reasoning_content).toBe('second trace');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('provider fetch and budget guards', () => {
  it('always rejects redirects even when a caller passes an explicit redirect option', async () => {
    const calls: Array<{ init?: RequestInit }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      calls.push({ init });
      return new Response('{}');
    }) as typeof fetch;
    try {
      const custom = providerFetch();
      await custom('https://api.deepseek.com/v1', { method: 'POST' });
      await custom('https://api.deepseek.com/v1', { method: 'POST', redirect: 'follow' });
      expect(calls[0].init?.redirect).toBe('error');
      expect(calls[1].init?.redirect).toBe('error');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('keeps client-imported provider helpers free of Node filesystem modules', () => {
    const provider = fs.readFileSync(path.join(process.cwd(), 'lib/provider.ts'), 'utf8');
    const baseUrl = fs.readFileSync(path.join(process.cwd(), 'lib/security/base-url.ts'), 'utf8');
    expect(provider).toContain("@/lib/security/base-url");
    expect(provider).not.toContain('@/lib/security/validation');
    expect(baseUrl).not.toMatch(/from ['"](?:node:)?(?:fs|path|crypto)['"]/);
  });

  it('estimates missing usage conservatively for CJK output', async () => {
    const { createProductionLoopDriver } = await import('@/lib/agent-loop/adapter');
    create.mockReset();
    const cjk = '中'.repeat(1200);
    create.mockResolvedValueOnce({ choices: [{ message: { content: cjk } }] });
    const driver = createProductionLoopDriver('/tmp/unused', {
      provider: 'iagent', model: 'iagent/standard', apiKey: 'sk-test', baseUrl: CONFIG.providers.iagent.defaultBaseUrl,
    });
    const output = await driver.generate({
      goal: '生成一个游戏', design: 'd', current: '', failure: '', attempt: 1, remainingTokens: 20000,
    });
    expect(output.tokens).toBeGreaterThanOrEqual(1200);
  });

  it('marks preflight budget rejection as not dispatched', async () => {
    const { createProductionLoopDriver } = await import('@/lib/agent-loop/adapter');
    const driver = createProductionLoopDriver('/tmp/unused', {
      provider: 'iagent', model: 'iagent/standard', apiKey: 'sk-test',
    });
    await expect(driver.generate({
      goal: 'Rename the menu and keep controls intact', design: 'd'.repeat(8000), current: 'c'.repeat(8000),
      failure: '', attempt: 2, remainingTokens: 1500,
    })).rejects.toMatchObject({ dispatched: false });
  });
});
