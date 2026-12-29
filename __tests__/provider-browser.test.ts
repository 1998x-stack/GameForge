import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { startStudio } from './studio-server';
import { browserTeardownMs, closeProvider, closeResources } from './browser-teardown';

interface RequestBody {
  model: string;
  messages: { role: string; content: string; tool_call_id?: string; reasoning_content?: string }[];
  tools?: { function: { name: string } }[];
}

describe.skipIf(process.env.RUN_REAL_PLAYWRIGHT !== '1')('studio with a loopback model provider', () => {
  const calls: RequestBody[] = [];
  let interrupted = false;
  const starter = fs.readFileSync('workspace/templates/snake/game.js', 'utf8');
  const repaired = starter.replace("'SNAKE'", "'MOON TRAIL'");
  let studio: Awaited<ReturnType<typeof startStudio>>;
  let browser: Browser;

  const provider = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' ||
      req.headers.authorization !== 'Bearer fixture-key-only') {
      res.writeHead(403).end();
      return;
    }
    let text = '';
    for await (const chunk of req) text += chunk.toString();
    const request: RequestBody = JSON.parse(text);
    calls.push(request);
    const last = request.messages.at(-1)!;
    const message: Record<string, unknown> = { role: 'assistant' };
    if (last.content === 'Wait until I stop') {
      res.once('close', () => { interrupted = !res.writableEnded; });
      return;
    }
    if (request.tools) {
      if (last.role === 'tool') {
        message.content = 'I checked the project source.';
      } else if (last.content === 'Continue this local test') {
        message.content = 'The earlier tool result is available.';
      } else {
        message.content = null;
        message.reasoning_content = 'fixture-trace-id-37';
        message.tool_calls = [{ id: 'read_37', type: 'function',
          function: { name: 'read_file', arguments: JSON.stringify({ path: 'scripts/game.js', limit: 40 }) } }];
      }
    } else {
      // First change breaks a real control. The recovery request must carry the actual failing assertion.
      message.content = last.content.includes('Attempt 1.')
        ? starter.replace("this.input.justPressed('ArrowUp')", "this.input.justPressed('KeyQ')")
        : repaired;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'local-' + calls.length, object: 'chat.completion', created: 1, model: request.model,
      choices: [{ index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }],
      usage: { prompt_tokens: 500, completion_tokens: 3100, total_tokens: 3600 },
    }));
  });

  beforeAll(async () => {
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    studio = await startStudio((provider.address() as AddressInfo).port);
    browser = await chromium.launch();
  }, 90000);
  afterAll(() => closeResources(
    () => browser?.close(), () => studio?.close(), () => closeProvider(provider),
  ), browserTeardownMs);

  async function configuredProject(page: Page) {
    calls.length = 0;
    page.setDefaultTimeout(20000);
    const response = await page.request.post(studio.origin + '/api/session', {
      data: { title: 'Moon Trail', template: 'snake' },
    });
    expect(response.ok()).toBe(true);
    const { sessionId } = await response.json();
    await page.goto(studio.origin + '/?session=' + sessionId + '&view=forge');
    await page.getByRole('button', { name: 'Open settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await dialog.getByLabel('API key', { exact: true }).fill('fixture-key-only');
    await dialog.getByLabel('GitHub token · Optional', { exact: true }).fill('fixture-publish-only');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    return sessionId;
  }

  it('streams a real read tool result, keeps reasoning for follow-ups and withholds publish access', async () => {
    const page = await browser.newPage({ locale: 'en-US' });
    try {
      const id = await configuredProject(page);
      const button = page.getByRole('button', { name: 'AI assistant' });
      const message = page.getByRole('textbox', { name: 'Message' });
      async function send(text: string, reply: string) {
        if (!await message.isVisible()) await button.click();
        await message.fill(text);
        const response = page.waitForResponse(r => r.url().endsWith('/api/chat') && r.request().method() === 'POST');
        await page.getByRole('button', { name: 'Send message' }).click();
        const stream = await response;
        expect(stream.status()).toBe(200);
        expect(stream.headers()['content-type']).toContain('text/event-stream');
        expect(stream.request().postData()).not.toContain('fixture-publish-only');
        await stream.finished();
        const events = (await stream.text()).split('\n').filter(l => l.startsWith('data: {')).map(l => JSON.parse(l.slice(6)));
        expect(events.filter(event => event.type === 'error')).toEqual([]);
        expect(events.some(event => event.type === 'message' && event.content === reply)).toBe(true);
        await page.getByText(reply, { exact: true }).waitFor();
      }
      await send('Check the current game source', 'I checked the project source.');
      expect(calls).toHaveLength(2);
      expect(calls[1].messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'read_37' });
      expect(calls[1].messages.at(-1)?.content).toContain('SnakeGame');
      expect(calls[1].messages.at(-2)?.reasoning_content).toBe('fixture-trace-id-37');
      expect(calls[0].tools?.map(t => t.function.name)).not.toContain('github_push');
      await page.reload();
      await send('Continue this local test', 'The earlier tool result is available.');
      expect(calls).toHaveLength(3);
      expect(calls[2].messages.some(m => m.tool_call_id === 'read_37')).toBe(true);
      expect(calls[2].messages.some(m => m.reasoning_content === 'fixture-trace-id-37')).toBe(true);
      const history = fs.readFileSync(path.join(studio.cwd, 'user_space', id, 'session.jsonl'), 'utf8');
      expect(history).not.toMatch(/fixture-(key|publish)-only/);
      expect(history.match(/Check the current game source/g)).toHaveLength(1);
      expect(JSON.stringify(calls)).not.toMatch(/fixture-(key|publish)-only/);
    } finally { await page.close(); }
  }, 90000);

  it('stops an in-flight chat without retrying or including the cancelled turn in later messages', async () => {
    const page = await browser.newPage({ locale: 'en-US' });
    try {
      const id = await configuredProject(page);
      await page.getByRole('button', { name: 'AI assistant' }).click();
      const message = page.getByRole('textbox', { name: 'Message' });
      const send = () => page.getByRole('button', { name: 'Send message' }).click();
      await message.fill('Wait until I stop');
      await send();
      await expect.poll(() => calls.length, { timeout: 10000 }).toBe(1);
      await page.getByRole('button', { name: 'Stop generation' }).click({ timeout: 3000 });
      await page.getByText(/Generation stopped/).waitFor();
      await expect.poll(() => interrupted, { timeout: 5000 }).toBe(true);
      expect(calls).toHaveLength(1);
      await message.fill('Continue this local test');
      await send();
      await page.getByText('The earlier tool result is available.', { exact: true }).waitFor();
      expect(calls).toHaveLength(2);
      expect(calls[1].messages.map(m => m.content)).not.toContain('Wait until I stop');
      const history = path.join(studio.cwd, 'user_space', id, 'session.jsonl');
      await expect.poll(() => fs.existsSync(history)).toBe(true);
      expect(fs.readFileSync(history, 'utf8')).not.toContain('Wait until I stop');
    } finally { await page.close(); }
  }, 90000);

  it('sends a failed turn test back to the provider, repairs once and waits for a human after closing the tab', async () => {
    const context = await browser.newContext({ locale: 'en-US' });
    try {
      const page = await context.newPage();
      const id = await configuredProject(page);
      const forge = studio.origin + '/api/forge/' + id;
      await page.getByText(/Develop with DeepSeek/).first().click();
      await page.getByLabel('Iteration goal').fill('Rename the menu to MOON TRAIL and keep keyboard controls working.');
      const request = page.waitForResponse(r => r.url() === forge && r.request().method() === 'POST');
      await page.getByRole('button', { name: 'Start development' }).click();
      const response = await request;
      expect(response.status()).toBe(202);
      expect(response.request().postData()).not.toContain('fixture-publish-only');
      const url = page.url();
      await page.close();
      const review = await context.newPage();
      await review.goto(url);
      const read = async () => (await context.request.get(forge)).json();
      await expect.poll(async () => (await read()).running, { timeout: 30000, interval: 250 }).toBe(false);
      const data = await read();
      expect(data.state.phase, 'Calls ' + calls.length + ', ' + data.state.lastFailure).toBe('awaiting-approval');
      expect(data.state.tests.map((t: {status: string}) => t.status)).toEqual(['failed', 'passed']);
      expect(data.state.acceptedBuildId).toBeFalsy();
      expect(data.state.modelCalls).toBe(2);
      expect(data.state.tokensUsed).toBe(7200);
      expect(data.report.status).toBe('passed');
      expect(calls).toHaveLength(2);
      expect(calls.every(c => !c.tools)).toBe(true);
      expect(calls[1].messages.at(-1)?.content).toMatch(/Failure evidence:\s+failed:[\s\S]*direction/);
      expect(JSON.stringify(calls)).not.toMatch(/fixture-(key|publish)-only/);
      expect(JSON.stringify(data)).not.toMatch(/fixture-(key|publish)-only/);
      const live = await (await context.request.get(studio.origin + '/api/source/' + id)).json();
      expect(live.source.trim()).toBe(repaired.trim());
      await review.getByText('Accept version', { exact: true }).waitFor();
      expect(await review.getByText('Accept version', { exact: true }).isDisabled()).toBe(true);
      await review.getByRole('button', { name: /Play tested build/ }).click();
      await review.locator('[data-status=ready]').waitFor();
      const frame = await (await review.locator('iframe').first().elementHandle())!.contentFrame();
      await review.keyboard.press('Space');
      await frame!.waitForFunction(() => (window as any).__GAME_TEST__.getState().phase === 'playing');
      await review.keyboard.press('ArrowUp');
      await frame!.waitForFunction(() => (window as any).__GAME_TEST__.getState().direction === 'up');
      await review.getByRole('tab', { name: 'Forge' }).click();
      await review.getByRole('checkbox').first().check();
      await review.getByText('Accept version', { exact: true }).click();
      await review.getByText('accepted', { exact: true }).waitFor();
      expect((await read()).state.acceptedBuildId).toBe(data.state.buildId);
      expect(calls).toHaveLength(2);
    } finally { await context.close(); }
  }, 90000);
});
