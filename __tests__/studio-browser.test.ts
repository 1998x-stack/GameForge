import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkDownloads } from '../scripts/check-downloads.mjs';
import { checkScene } from '../scripts/check-scene.mjs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { startStudio } from './studio-server';
import { browserTeardownMs, closeResources } from './browser-teardown';

const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
const enabled = process.env.RUN_REAL_PLAYWRIGHT === '1';

type Probe = Window & { __GAME_TEST__?: { getState(): Record<string, unknown> } };
async function expectState(game: Frame | Page, key: string, expected: unknown) {
  await game.waitForFunction(({ key, expected }) =>
    (window as Probe).__GAME_TEST__?.getState()[key] === expected, { key, expected }, { timeout: 5000 });
}

async function getFrame(page: Page) {
  const node = page.locator('iframe').first();
  await node.waitFor();
  expect(await node.getAttribute('sandbox')).toBe('allow-scripts');
  const frame = await (await node.elementHandle())!.contentFrame();
  if (!frame) throw new Error('No frame');
  await frame.waitForFunction(() => (window as Probe).__GAME_TEST__?.getState().phase);
  await page.locator('[data-status="ready"]').waitFor();
  return frame;
}

describe.skipIf(!enabled)('local GameForge creator and player journeys', () => {
  let server: Awaited<ReturnType<typeof startStudio>>;
  let browser: Browser;
  let origin: string;
  beforeAll(async () => {
    server = await startStudio();
    origin = server.origin;
    browser = await chromium.launch();
  }, 90000);
  afterAll(() => closeResources(() => browser?.close(), () => server?.close()), browserTeardownMs);

  it('creates a 3D game, checks the level, downloads both artifacts and recalls an older version', async () => {
    await checkScene(browser, origin);
  }, 110000);

  it('plays the 3D deep link without a project, then explicitly copies it to the editor', async () => {
    const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 375, height: 730 },
      hasTouch: true, isMobile: true });
    try {
      const page = await ctx.newPage();
      page.setDefaultTimeout(25000);
      const writes: string[] = [];
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', req => {
        if (req.method() !== 'GET' && req.url().startsWith(origin + '/api/')) writes.push(new URL(req.url()).pathname);
      });
      await page.goto(origin + '/?play=crystal');
      const game = await getFrame(page);
      await expectState(game, 'pickups', 3);
      await game.getByRole('button', { name: '向上' }).tap();
      await game.waitForFunction(() => Number((window as Probe).__GAME_TEST__?.getState().z) < 3);
      await page.getByRole('button', { name: '关闭游戏' }).tap();
      await page.waitForURL(origin + '/');
      await page.getByRole('button', { name: '试玩晶体接力 3D' }).tap();
      await expectState(await getFrame(page), 'collected', 0);
      await page.getByRole('button', { name: '用此模板创作' }).tap();
      expect(await page.getByLabel('初始关卡').inputValue()).toBe('crystal');
      expect(await page.getByLabel('项目名称').inputValue()).toBe('晶体接力');
      expect(writes).toEqual([]);
      expect((await ctx.cookies()).some(c => c.name.includes('capability'))).toBe(false);
      await page.getByRole('button', { name: '创建草稿' }).tap();
      await page.getByText('关卡检查通过').waitFor();
      expect(await page.locator('[data-scene-object="arrival"]').innerText()).toContain('着陆台');
      expect(writes).toEqual(['/api/session']);
      expect(errors).toEqual([]);
    } finally { await ctx.close(); }
  }, 95000);

  it('plays all 2D starters with touch, stays within a narrow screen and creates no sessions', async () => {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, locale: 'zh-CN',
      isMobile: true, hasTouch: true });
    const errors: string[] = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(origin);
    await page.getByRole('heading', { name: '试玩大厅' }).waitFor();
    await page.getByRole('button', { name: 'EN' }).click();
    await page.reload();
    await page.getByRole('heading', { name: 'Quick play' }).waitFor();
    for (const name of ['Snake', 'Brick Breaker', '2048', 'Falling Blocks']) {
      await page.getByRole('button', { name: 'Play ' + name, exact: true }).tap();
      const game = await getFrame(page);
      const tap = async (action: string) => game.getByRole('button', { name: action, exact: true }).tap();
      expect(await game.evaluate(() => document.body.scrollWidth <= innerWidth && document.body.scrollHeight <= innerHeight)).toBe(true);
      if (name === '2048') {
        await tap('Left');
        await tap('Up');
        await game.waitForFunction(() => Number((window as Probe).__GAME_TEST__?.getState().moves) >= 1);
        await tap('Undo');
        await expectState(game, 'canUndo', false);
      } else {
        const start = name === 'Snake' ? 'Start' : name === 'Falling Blocks' ? 'Drop' : 'Serve';
        await tap(start);
        await expectState(game, 'phase', 'playing');
        if (name === 'Snake') { await tap('Up'); await expectState(game, 'direction', 'up'); }
        if (name === 'Brick Breaker') { await tap('Serve'); await expectState(game, 'launched', true); }
        if (name === 'Falling Blocks') { await tap('Drop'); await expectState(game, 'lockedCells', 4); }
        await tap('Pause');
        await expectState(game, 'phase', 'paused');
      }
      await page.setViewportSize({ width: 667, height: 375 });
      await game.waitForFunction(() => {
        const controls = document.querySelector('nav')!.getBoundingClientRect();
        const canvas = document.querySelector('canvas')!.getBoundingClientRect();
        return controls.bottom <= innerHeight && controls.right <= innerWidth &&
          canvas.width > 0 && canvas.right <= controls.left + 1;
      });
      await page.getByRole('button', { name: 'Refresh game' }).tap();
      await getFrame(page);
      if (name === '2048') {
        await page.evaluate(() => window.postMessage({ type: 'game-escape' }, '*'));
        await page.locator('dialog iframe').focus();
        expect(await page.getByRole('dialog').isVisible()).toBe(true);
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
      } else {
        await page.getByRole('button', { name: 'Close game' }).tap();
      }
      await page.setViewportSize({ width: 320, height: 640 });
    }
    expect((await page.context().cookies()).filter(c => c.name.includes('capability'))).toHaveLength(0);
    expect((await (await page.request.get(origin + '/api/projects')).json()).projects).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
  }, 90000);

  it('keeps scores in memory and clears them without errors when storage is unavailable', async () => {
    const ctx = await browser.newContext({ locale: 'en-US' });
    const errors: string[] = [];
    try {
      await ctx.addInitScript(() => {
        Object.defineProperty(window, 'localStorage', {
          get() { throw new DOMException('Storage unavailable', 'SecurityError'); },
        });
      });
      const page = await ctx.newPage();
      page.on('pageerror', err => errors.push(err.message));
      await page.goto(origin);
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await button('Play Falling Blocks').click();
      const game = await getFrame(page);
      await page.keyboard.press('Space');
      await expectState(game, 'phase', 'playing');
      await page.keyboard.press('Space');
      await game.waitForFunction(() => Number((window as Probe).__GAME_TEST__?.getState().score) > 0);
      await button('Close game').click();
      await button('Personal bests').click();
      await page.getByText(/Storage unavailable/).waitFor();
      page.once('dialog', dialog => dialog.accept());
      await button('Clear scores').click();
      await page.getByText('No scores yet').waitFor();
      expect(await page.getByRole('dialog', { name: 'Personal bests' }).getByRole('alert').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally { await ctx.close(); }
  }, 70000);

  it('keeps personal bests only for trusted starters, restores them, switches language and clears them on request', async () => {
    const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 360, height: 720 }, isMobile: true, hasTouch: true });
    try {
      const page = await ctx.newPage();
      page.setDefaultTimeout(10000);
      await page.goto(origin);
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await button('试玩落块消除').tap();
      const game = await getFrame(page);
      const drop = game.getByRole('button', { name: '落下', exact: true });
      await drop.tap({ timeout: 3000 });
      await expectState(game, 'phase', 'playing');
      await drop.tap();
      await expectState(game, 'lockedCells', 4);
      const score = await game.evaluate(() => Number((window as Probe).__GAME_TEST__!.getState().score));
      expect(score).toBeGreaterThan(0);
      await expectState(game, 'best', score);
      // Neither the host nor an invalid value sent from the current game may set a record.
      await page.evaluate(() => window.postMessage({ type: 'game-score', score: 987654 }, '*'));
      await game.evaluate(() => {
        for (const score of ['999', -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
          window.parent.postMessage({ type: 'game-score', score }, '*');
        }
      });
      await button('关闭游戏').tap();
      await button('本机成绩').tap();
      const panel = page.getByRole('dialog', { name: '本机成绩' });
      await panel.getByText(String(score), { exact: true }).waitFor();
      await panel.getByRole('button', { name: '关闭' }).tap();
      await page.reload();
      await button('EN').tap();
      await button('Play Falling Blocks').tap();
      const replay = await getFrame(page);
      await replay.getByRole('button', { name: 'Drop' }).waitFor();
      await expectState(replay, 'best', score);
      expect(await replay.evaluate(() => document.documentElement.lang)).toBe('en');
      await button('Close game').tap();
      await button('Personal bests').tap();
      const clear = button('Clear scores');
      page.once('dialog', d => d.dismiss());
      await clear.tap();
      await page.getByRole('dialog').getByText(String(score), { exact: true }).waitFor();
      page.once('dialog', d => d.accept());
      await clear.tap();
      await page.getByText('No scores yet', { exact: true }).waitFor();
      await page.reload();
      await button('Play Falling Blocks').tap();
      await expectState(await getFrame(page), 'best', 0);
      expect((await (await page.request.get(origin + '/api/projects')).json()).projects).toEqual([]);
      expect((await ctx.cookies()).filter(c => c.name.includes('capability'))).toHaveLength(0);
    } finally { await ctx.close(); }
  }, 90000);

  it('edits, verifies, closes the tab, reviews, exports offline, rejects stale edits and preserves a good version after failure', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-US' });
    const errors: string[] = [];
    context.on('page', page => page.on('pageerror', err => errors.push(err.message)));
    const first = await context.newPage();
    const urls: string[] = [];
    context.on('request', req => urls.push(req.url()));
    await first.goto(origin);
    await first.getByRole('button', { name: 'Play Snake' }).click();
    await getFrame(first);
    await first.getByRole('button', { name: 'Use this template' }).click();
    await first.getByLabel('Project name').fill('Local circuit');
    await first.getByRole('button', { name: 'Create draft' }).click();
    await first.getByRole('button', { name: 'Edit code' }).click();
    const source = first.getByLabel('Game source');
    await expect.poll(() => source.inputValue(), { timeout: 10000 }).toContain('SnakeGame');
    const baseline = await source.inputValue();
    const id = new URL(first.url()).searchParams.get('session')!;
    const forge = origin + '/api/forge/' + id;
    const api = origin + '/api/source/' + id;
    const headers = { Origin: origin };
    const get = async (url: string) => (await context.request.get(url)).json();
    const initial = await get(api);
    const outsider = await browser.newPage();
    for (const url of [forge, api, origin + '/api/preview/' + id]) {
      expect((await outsider.request.get(url)).status()).toBe(403);
    }
    await outsider.close();
    await source.fill('const invalid = ;');
    await first.getByRole('button', { name: 'Save', exact: true }).click();
    await first.getByText(/Syntax error/).waitFor();
    expect((await get(api)).source).toBe(baseline);

    const edited = baseline.replace("'SNAKE'", "'LOCAL CIRCUIT'") + '\n// verified local edit\n';
    await source.fill(edited);
    const submitted = first.waitForResponse(r => r.url() === forge && r.request().method() === 'POST');
    await first.getByRole('button', { name: 'Save & verify' }).click();
    expect((await submitted).status()).toBe(202);
    await first.close();
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(origin);
    await page.getByRole('link', { name: /Open Forge/ }).click();
    await page.getByText('Accept version', { exact: true }).waitFor();
    const data = await get(forge);
    const { state, report } = data;
    expect(state.phase).toBe('awaiting-approval');
    expect(state.modelCalls).toBe(0);
    expect(report.scenarios).toHaveLength(2);
    expect((await get(api)).source).toBe(edited);
    expect((await context.request.put(api, { headers, data: initial })).status()).toBe(423);
    const mutations: [string, object][] = [
      ['/api/build', { sessionId: id }],
      ['/api/scene3d/' + id, {}],
      ['/api/assets/' + id, { action: 'atlas', ids: [] }],
    ];
    for (const [url, data] of mutations) {
      expect((await context.request.post(origin + url, { headers, data })).status()).toBe(423);
    }
    expect((await context.request.post(origin + '/api/build', {
      headers: { Origin: 'https://other.invalid' }, data: { sessionId: id },
    })).status()).toBe(403);
    expect(await page.getByText('Accept version').isDisabled()).toBe(true);
    await page.getByRole('button', { name: /Play tested build/ }).click();
    const game = await getFrame(page);
    expect(new URL(game.url()).searchParams.get('build')).toBe(state.buildId);
    await page.keyboard.press('Space');
    await expectState(game, 'phase', 'playing');
    await page.keyboard.press('ArrowUp');
    await expectState(game, 'direction', 'up');
    const html = await checkDownloads(page, state.buildId, report);
    const offline = await browser.newPage();
    await offline.route(/^https?:/, route => route.abort());
    const filename = path.join(server.cwd, 'export.html');
    fs.writeFileSync(filename, html);
    await offline.goto(pathToFileURL(filename).href);
    await offline.keyboard.press('Space');
    await expectState(offline, 'phase', 'playing');
    await offline.close();

    await page.getByRole('tab', { name: 'Forge' }).click();
    await page.getByRole('checkbox').check();
    await page.getByText('Accept version', { exact: true }).click();
    await page.getByText('accepted', { exact: true }).waitFor();
    const accepted = await get(forge);
    expect(accepted.state.acceptedBuildId).toBe(state.buildId);
    await page.getByRole('tab', { name: 'Code' }).click();
    const code = page.getByLabel('Game source');
    await expect.poll(() => code.inputValue(), { timeout: 10000 }).toBe(edited);
    const external = edited + '// second tab\n';
    const revision = (await get(api)).revision;
    expect((await context.request.put(api, { headers, data: { source: external, revision } })).status()).toBe(200);
    expect((await get(origin + '/api/projects')).projects[0]).toMatchObject({
      sourceChanged: true, surface: 'forge', acceptedBuildId: state.buildId,
    });
    await code.fill(edited + '// stale tab');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText(/Save conflict/).waitFor();
    expect((await get(api)).source).toBe(external);
    page.once('dialog', d => d.accept());
    await page.getByRole('button', { name: 'Reload saved file' }).click();
    await expect.poll(() => code.inputValue(), { timeout: 10000 }).toBe(external);

    await code.fill(external + "\nthrow new Error('Deliberate local regression');\n");
    await page.getByRole('button', { name: 'Save & verify' }).click();
    await page.getByText('needs human', { exact: true }).waitFor();
    const failure = await get(forge);
    expect(failure.report.status).toBe('failed');
    expect(failure.state.acceptedBuildId).toBe(state.buildId);
    expect(failure.state.buildId).not.toBe(state.buildId);
    expect(failure.history[0].id).toBe(state.id);
    const preview = origin + '/api/preview/' + id;
    expect(hash(await (await context.request.get(preview)).body())).toBe(hash(html));
    const stale = { action: 'approve', runId: state.id, expectedRevision: state.revision,
      buildId: state.buildId, reviewed: true, commandId: randomUUID() };
    for (const url of [forge, origin + '/api/game-loop/' + id]) {
      expect((await context.request.post(url, { headers, data: stale })).status()).toBe(409);
    }
    await page.getByRole('button', { name: 'Back to Projects' }).click();
    await page.getByRole('button', { name: 'Play accepted' }).first().click();
    const acceptedGame = await getFrame(page);
    expect(new URL(acceptedGame.url()).searchParams.get('build')).toBe(state.buildId);
    await acceptedGame.evaluate(() => parent.postMessage({ type: 'game-score', score: 987654 }, '*'));
    await page.getByRole('button', { name: 'Close game' }).click();
    await page.getByRole('button', { name: 'Personal bests' }).click();
    await page.getByText('No scores yet', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('link', { name: /Open Forge/ }).click();

    const archived = api + '?build=' + state.buildId;
    const sessionEndpoint = origin + '/api/session';
    const copy = { title: 'Independent draft', from: { sessionId: id, buildId: state.buildId } };
    const stranger = await browser.newContext();
    expect((await stranger.request.get(archived)).status()).toBe(403);
    expect((await stranger.request.post(sessionEndpoint, { headers, data: copy })).status()).toBe(403);
    await stranger.close();
    expect((await context.request.post(sessionEndpoint, { headers: { Origin: 'https://other.invalid' }, data: copy })).status()).toBe(403);
    expect((await context.request.get(api + '?build=' + failure.state.buildId)).status()).toBe(404);
    expect((await context.request.post(sessionEndpoint, { headers, data: { ...copy,
      from: { sessionId: id, buildId: failure.state.buildId } } })).status()).toBe(409);
    expect((await get(origin + '/api/projects')).projects).toHaveLength(1);
    expect(await get(archived)).toEqual({ buildId: state.buildId, source: edited });
    await page.getByRole('tab', { name: 'Code' }).click();
    await expect.poll(() => code.inputValue(), { timeout: 10000 }).toContain('Deliberate local regression');
    expect(await page.getByRole('combobox', { name: 'Verified versions' }).inputValue()).toBe(state.buildId);
    await page.getByRole('button', { name: 'Load code' }).click();
    await expect.poll(() => code.inputValue(), { timeout: 10000 }).toBe(edited);
    await page.getByText('Unsaved changes', { exact: true }).waitFor();
    expect((await get(api)).source).toContain('Deliberate local regression');
    await page.getByRole('button', { name: 'Save & verify' }).click();
    await page.getByText('Accept version', { exact: true }).waitFor();
    const restored = await get(forge);
    expect(restored.state.buildId).not.toBe(state.buildId);
    expect(restored.state.inputsSha).toBe(state.inputsSha);
    expect(restored.report.gameSha256).toBe(report.gameSha256);
    expect(restored.versions.map((v: { buildId: string }) => v.buildId)).toEqual([restored.state.buildId, state.buildId]);
    await page.getByRole('button', { name: /Play accepted/ }).click();
    expect(new URL((await getFrame(page)).url()).searchParams.get('build')).toBe(state.buildId);
    await page.getByRole('button', { name: /Play latest/ }).click();
    await page.locator('iframe[src*="' + restored.state.buildId + '"]').waitFor();
    expect(new URL((await getFrame(page)).url()).searchParams.get('build')).toBe(restored.state.buildId);
    await page.getByRole('tab', { name: 'Forge' }).click();
    await page.getByRole('button', { name: /Copy as draft/ }).click();
    await page.getByLabel('Project name').fill(copy.title);
    await page.getByRole('button', { name: 'Create copy' }).click();
    await page.getByRole('heading', { name: copy.title }).last().waitFor();
    const newId = new URL(page.url()).searchParams.get('session')!;
    expect(newId).not.toBe(id);
    expect(await get(origin + '/api/session/' + newId)).toMatchObject({ title: copy.title, messages: [], gameUrl: null });
    expect(await get(origin + '/api/forge/' + newId)).toMatchObject({ state: null, history: [], versions: [] });
    expect((await get(origin + '/api/source/' + newId)).source).toBe(edited);
    await page.getByText('Build & verify locally', { exact: true }).click();
    await page.getByText('Accept version', { exact: true }).waitFor();
    const copied = await get(origin + '/api/forge/' + newId);
    expect(copied.report.gameSha256).toBe(report.gameSha256);
    expect(copied.state.inputsSha).toBe(state.inputsSha);
    expect(copied.state.acceptedBuildId).toBeUndefined();
    expect((await get(forge)).state.id).toBe(restored.state.id);
    expect(urls.some(url => /\/api\/(chat|scene3d|design-board)|deepseek\.com|github\.com/.test(url))).toBe(false);
    expect(errors).toEqual([]);
    await context.close();
  }, 120000);
});
