import { afterAll, describe, expect, it } from 'vitest';
import { startStudio } from './studio-server';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { chromium } from 'playwright';

const enabled = process.env.RUN_REAL_PLAYWRIGHT === '1';
type ThreeWorld = Window & {
  __GAME_TEST__?: { getState(): { phase: string; x: number; z: number; blocked: boolean; objects: number } };
};
let studioServer: Awaited<ReturnType<typeof startStudio>>;
let origin: string;
async function startServer() {
  studioServer ??= await startStudio();
  origin = studioServer.origin;
}
afterAll(async () => { await studioServer?.close(); });

describe.skipIf(!enabled)('real visual workspace browser UX', () => {
  it('keeps newer edits made while a 3D or board reload is in flight', async () => {
    await startServer();
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ locale: 'en-US' });
      const { sessionId } = await (await page.request.post(origin + '/api/session')).json();
      await page.goto(origin + '/?session=' + sessionId + '&view=scene3d');
      const title = page.getByLabel('Level title');
      await page.getByText('Level checks passed').waitFor();
      // Pause a real response after the server has read the old value.
      async function duringReload(path: string, label: string, edit: () => Promise<void>) {
        let started!: () => void;
        let finish!: () => void;
        const pending = new Promise<void>(resolve => { started = resolve; });
        const release = new Promise<void>(resolve => { finish = resolve; });
        await page.route(origin + '/api/' + path + '/' + sessionId, async route => {
          const response = await route.fetch();
          started();
          await release;
          await route.fulfill({ response });
        }, { times: 1 });
        await page.getByRole('button', { name: label }).click();
        await pending;
        try { await edit(); } finally { finish(); }
        await page.getByRole('status').filter({ hasText: 'Kept your newer edits. Reload skipped.' }).waitFor();
      }
      await duringReload('scene3d', 'Reload 3D level', () => title.fill('Keep these edits'));
      expect(await title.inputValue()).toBe('Keep these edits');
      await page.getByRole('tab', { name: 'Design Canvas' }).click();
      const addNote = page.getByRole('navigation', { name: 'Add board nodes' }).getByRole('button', { name: /note/i });
      await expect.poll(() => addNote.isEnabled(), { timeout: 15000 }).toBe(true);
      await duringReload('design-board', 'Reload board', () => addNote.click());
      expect(await page.locator('[data-node-id]').count()).toBe(1);
      await page.getByRole('tab', { name: 'Three.js 3D' }).click();
      expect(await title.inputValue()).toBe('Keep these edits');
    } finally { await browser.close(); }
  }, 95000);

  it('edits and connects nodes on a touch screen, undoes a whole text edit and refreshes the source diff', async () => {
    await startServer();
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 360, height: 720 }, isMobile: true,
        hasTouch: true, locale: 'zh-CN' });
      page.setDefaultTimeout(15000);
      const errors: string[] = [];
      page.on('pageerror', e => errors.push(e.message));
      const { sessionId } = await (await page.request.post(origin + '/api/session', {
        data: { title: '连线实验', template: 'snake' },
      })).json();
      await page.goto(origin + '/?session=' + sessionId + '&view=design');
      const tap = (name: string) => page.getByRole('button', { name, exact: true }).tap();
      await tap('便签');
      const title = page.getByLabel('标题', { exact: true });
      await title.fill('第二关');
      await title.pressSequentially(' 02');
      await tap('撤销');
      expect(await title.inputValue()).toBe('便签');
      await tap('重做');
      expect(await title.inputValue()).toBe('第二关 02');
      await page.getByLabel('连接目标').selectOption({ index: 1 });
      await tap('添加连线');
      await page.getByRole('button', { name: '移除连线' }).waitFor();
      for (const size of [{ width: 667, height: 375 }, { width: 320, height: 640 }]) {
        await page.setViewportSize(size);
        await page.waitForFunction(() => document.body.scrollHeight <= innerHeight && document.body.scrollWidth <= innerWidth);
        const board = await page.getByLabel('可拖动画布').boundingBox();
        const details = await page.getByLabel('节点属性').boundingBox();
        expect(board!.height).toBeGreaterThan(110);
        expect(board!.x + board!.width <= details!.x || board!.y + board!.height <= details!.y + 1).toBe(true);
      }
      const stored = page.waitForResponse(r => r.url().includes('/api/design-board/') && r.request().method() === 'PUT');
      await tap('保存画布');
      const { board } = await (await stored).json();
      expect(board.nodes.at(-1).title).toBe('第二关 02');
      expect(board.edges.some((edge: {from: string}) => edge.from === board.nodes.at(-1).id)).toBe(true);
      await tap('素材库');
      await page.getByRole('region', { name: '素材库' }).waitFor();
      await tap('代码差异');
      await page.getByText(/\+\+\+ b\/scripts\/game\.js/).waitFor();
      // A cold development compiler may take longer than Vitest's poll
      // interval. Observe the loading state and the actual editable buffer.
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      await page.route('**/api/source/' + sessionId, async route => {
        if (route.request().method() === 'GET') await gate;
        await route.continue();
      });
      await page.getByRole('tab', { name: '代码' }).tap();
      const code = page.getByLabel('游戏源码');
      try {
        await page.locator('textarea[aria-busy=true][readonly]').waitFor();
        expect(await code.isEditable()).toBe(false);
      } finally { release(); }
      await page.locator('textarea[aria-busy=false]:not([readonly])').waitFor();
      expect(await code.inputValue()).toContain('SnakeGame');
      await code.fill('// local change 89\n' + await code.inputValue());
      await tap('保存');
      await page.getByText('已保存', { exact: true }).waitFor();
      await page.getByRole('tab', { name: '设计画布' }).tap();
      await page.getByRole('region', { name: '游戏设计画布' }).getByText(/local change 89/).waitFor();
      await tap('画布');
      expect(await title.inputValue()).toBe('第二关 02');
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  }, 100000);

  it('keeps settings usable in landscape, scopes secrets to the tab and protects assistant drafts', async () => {
    await startServer();
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 667, height: 375 }, hasTouch: true, locale: 'en-US' });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const { sessionId } = await (await page.request.post(origin + '/api/session', {
        data: { title: 'Test settings', template: 'snake' },
      })).json();
      const errors: string[] = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(origin + '/?session=' + sessionId + '&view=source');
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await button('AI assistant').tap();
      const message = page.getByRole('textbox', { name: 'Message' });
      await message.fill('Keep this idea until configured');
      await button('Send message').tap();
      const dialog = page.getByRole('dialog', { name: 'Settings' });
      const save = dialog.getByRole('button', { name: 'Save' });
      await dialog.waitFor();
      const bounds = await save.boundingBox();
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(375);
      await page.getByLabel('API key', { exact: true }).fill('test-only-tab-key');
      await button('Show API key').tap();
      await page.getByLabel(/GitHub token · Optional/).fill('test-only-publish-token');
      await page.getByLabel('Base URL').fill('https://other.invalid');
      await save.tap();
      await dialog.getByRole('alert').waitFor();
      await page.getByLabel('Base URL').fill('https://api.deepseek.com');
      await save.tap();
      await dialog.waitFor({ state: 'hidden' });
      expect(await message.inputValue()).toBe('Keep this idea until configured');
      expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('test-only');
      const sent: Record<string, unknown>[] = [];
      await page.route('**/api/chat', async route => {
        sent.push(route.request().postDataJSON().config);
        await route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"message","content":"Local reply"}\n\n' });
      });
      await button('Send message').tap();
      await page.getByText('Local reply', { exact: true }).waitFor();
      expect(sent[0]).toMatchObject({ apiKey: 'test-only-tab-key' });
      expect(sent[0]).not.toHaveProperty('githubToken');
      await page.reload();
      await button('Open settings').tap();
      const key = page.getByLabel('API key', { exact: true });
      expect(await key.inputValue()).toBe('test-only-tab-key');
      expect(await key.getAttribute('type')).toBe('password');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      const code = page.getByLabel('Game source');
      await page.locator('textarea[aria-busy=false]:not([readonly])').waitFor();
      expect(await code.inputValue()).toContain('SnakeGame');
      await code.fill('// draft');
      await button('AI assistant').tap();
      await message.fill('Blocked with dirty code');
      await page.getByText('Save or reload your code before sending.').waitFor();
      expect(await button('Send message').isDisabled()).toBe(true);
      expect(await page.getByText('Generating your game').count()).toBe(0);
      const other = await page.context().newPage();
      await other.goto(origin + '/?session=' + sessionId);
      await other.getByRole('button', { name: 'Open settings' }).click();
      expect(await other.getByLabel('API key', { exact: true }).inputValue()).toBe('');
      expect(sent).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  }, 100000);

  it('supports node editing, undo/redo, save/reload and stale-edit conflict', async () => {
    await startServer();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
      page.setDefaultTimeout(20_000);
      // Do not open first-run API settings when exercising the board.
      await page.addInitScript(() => {
        localStorage.setItem('ai-game-settings', JSON.stringify({
          provider: 'DeepSeek', model: 'deepseek-v4-pro',
          apiKey: '', baseUrl: 'https://api.deepseek.com', githubToken: '',
        }));
      });
      const created = await page.request.post(origin + '/api/session');
      expect(created.status(), studioServer.output()).toBe(200);
      const { sessionId } = await created.json() as { sessionId: string };
      expect(sessionId).toMatch(/^[a-f0-9-]{36}$/);
      await page.goto(origin + '/?session=' + sessionId, { waitUntil: 'domcontentloaded', timeout: 50_000 });
      await page.getByRole('tab', { name: 'Design Canvas' }).click();
      await page.getByRole('region', { name: 'Game design canvas' }).waitFor();
      const nav = page.getByRole('navigation', { name: 'Add board nodes' });
      await nav.getByRole('button', { name: /note/i }).click();
      expect(await page.locator('[data-node-id]').count()).toBe(1);
      await page.getByRole('button', { name: 'Undo' }).click();
      expect(await page.locator('[data-node-id]').count()).toBe(0);
      await page.getByRole('button', { name: 'Redo' }).click();
      expect(await page.locator('[data-node-id]').count()).toBe(1);
      const [saveResponse] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'PUT' &&
          response.url().includes('/api/design-board/')),
        page.getByRole('button', { name: 'Save board' }).click(),
      ]);
      expect(saveResponse.status(), JSON.stringify({
        body: await saveResponse.text(),
        origin: await saveResponse.request().headerValue('origin'),
        host: await saveResponse.request().headerValue('host'),
      })).toBe(200);
      await page.getByText('Saved to design.board.json').waitFor();
      const stored = await (await page.request.get(origin + '/api/design-board/' + sessionId)).json();
      expect(stored.board.nodes).toHaveLength(1);
      const stableNodeId = stored.board.nodes[0].id;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByRole('tab', { name: 'Design Canvas' }).click();
      await page.locator('[data-node-id="' + stableNodeId + '"]').waitFor();

      // A separate writer wins. UI must not erase it using a stale revision.
      const fresh = await (await page.request.get(origin + '/api/design-board/' + sessionId)).json();
      const changed = { ...fresh.board, title: 'Modified in a second tab' };
      const external = await page.request.put(origin + '/api/design-board/' + sessionId, {
        headers: { Origin: origin },
        data: { board: changed, revision: fresh.revision },
      });
      expect(external.status()).toBe(200);
      await nav.getByRole('button', { name: /scene/i }).click();
      await page.getByRole('button', { name: 'Save board' }).click();
      await page.getByText(/Save conflict: this board changed/).waitFor();
      const verified = await (await page.request.get(origin + '/api/design-board/' + sessionId)).json();
      expect(verified.board.title).toBe('Modified in a second tab');
      expect(verified.board.nodes).toHaveLength(1);
    } finally {
      await browser.close();
    }
  }, 100_000);

  it('uploads a PNG, links it to canvas, and produces a deterministic sprite atlas', async () => {
    await startServer();
    const { encodePng } = await import('@/lib/assets/png');
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
      page.setDefaultTimeout(20_000);
      await page.addInitScript(() => localStorage.setItem('ai-game-settings', JSON.stringify({
        provider: 'DeepSeek', apiKey: '', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat',
        githubToken: '',
      })));
      const session = await (await page.request.post(origin + '/api/session')).json() as { sessionId: string };
      await page.goto(origin + '/?session=' + session.sessionId, { waitUntil: 'domcontentloaded', timeout: 50_000 });
      await page.getByRole('tab', { name: 'Design Canvas' }).click();
      await page.getByRole('button', { name: 'Asset Library' }).click();
      await page.getByRole('region', { name: 'Asset library' }).waitFor();
      const fixture = encodePng({ width: 2, height: 2, pixels: Buffer.from([
        255, 0, 0, 255, 0, 255, 0, 255,
        0, 0, 255, 255, 255, 255, 0, 255,
      ]) });
      await page.getByLabel('Select asset file').setInputFiles({
        name: 'sprite.png', mimeType: 'image/png', buffer: fixture,
      });
      await page.getByLabel('Asset rights').selectOption('owned');
      await page.getByRole('button', { name: 'Import asset' }).click();
      await page.getByText('Asset imported and verified').waitFor();
      const catalog = await (await page.request.get(origin + '/api/assets/' + session.sessionId)).json();
      expect(catalog.entries).toHaveLength(1);
      const entry = catalog.entries[0];
      expect(entry.path).toMatch(/^assets\/[a-f0-9]{64}\.png$/);
      const preview = await page.request.get(origin + '/api/assets/' + session.sessionId + '/' + entry.id);
      expect(preview.status()).toBe(200);
      expect(Buffer.from(await preview.body()).equals(fixture)).toBe(true);
      await page.getByRole('button', { name: 'Add to canvas' }).click();
      expect(await page.locator('[data-node-id]').count()).toBe(1);
      await page.getByRole('button', { name: 'Save board' }).click();
      await page.getByText('Saved to design.board.json').waitFor();
      const board = await (await page.request.get(origin + '/api/design-board/' + session.sessionId)).json();
      expect(board.board.nodes[0].reference).toBe(entry.path);
      await page.getByRole('button', { name: 'Asset Library' }).click();
      await page.getByLabel('Include in atlas sprite.png').check();
      await page.getByRole('button', { name: /Generate PNG atlas/ }).click();
      await page.getByText('Sprite atlas generated with 1 frames').waitFor();
      const updated = await (await page.request.get(origin + '/api/assets/' + session.sessionId)).json();
      expect(updated.entries).toHaveLength(2);
      const atlas = updated.entries.find((a: { atlasFrames?: unknown }) => a.atlasFrames);
      expect(atlas.atlasFrames[0].id).toBe(entry.id);
      expect(atlas.width).toBe(1024);
    } finally {
      await browser.close();
    }
  }, 100_000);


  it('plays a 3D level with touch and keyboard, collides, goes around a barrier, wins and restarts offline', async () => {
    await startServer();
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 730 }, hasTouch: true,
        isMobile: true, locale: 'zh-CN' });
      page.setDefaultTimeout(15000);
      const errors: string[] = [];
      const outside: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route(/^https?:/, route => {
        const url = route.request().url();
        if (new URL(url).origin === origin) return route.continue();
        outside.push(url);
        return route.abort();
      });
      const { sessionId } = await (await page.request.post(origin + '/api/session')).json();
      await page.goto(origin + '/?session=' + sessionId + '&view=scene3d');
      const editor = page.frameLocator('iframe[title="Three.js editor viewport"]');
      await editor.getByText('编辑模式', { exact: true }).waitFor();
      const tap = (name: string) => page.getByRole('button', { name, exact: true }).tap();
      await tap('添加 3D 对象');
      await page.getByRole('spinbutton', { name: '位置 X' }).fill('8');
      await page.getByRole('tab', { name: '工作台' }).tap();
      await page.locator('iframe').waitFor({ state: 'detached' });
      await page.getByRole('tab', { name: '3D 场景' }).tap();
      await editor.getByText('编辑模式', { exact: true }).waitFor();
      expect(await page.getByRole('spinbutton', { name: '位置 X' }).inputValue()).toBe('8');
      await tap('删除 3D 对象');
      await tap('切换 3D 试玩模式');
      await editor.getByRole('button', { name: '向右' }).tap();
      const frame = (await (await page.locator('iframe').elementHandle())!.contentFrame())!;
      await frame.waitForFunction(() => (window as ThreeWorld).__GAME_TEST__!.getState().x > -6);
      await editor.getByRole('button', { name: '重新开始关卡' }).tap();
      expect(await frame.evaluate(() => (window as ThreeWorld).__GAME_TEST__!.getState().x)).toBe(-6);
      await page.setViewportSize({ width: 667, height: 375 });
      expect(await page.evaluate(() => document.body.scrollHeight <= innerHeight && document.body.scrollWidth <= innerWidth)).toBe(true);
      expect(await frame.evaluate(() => Array.from(document.querySelectorAll('nav button')).every(button => {
        const rect = button.getBoundingClientRect();
        return rect.width >= 36 && rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
      }))).toBe(true);
      await page.keyboard.down('ArrowRight');
      await frame.waitForFunction(() => (window as ThreeWorld).__GAME_TEST__!.getState().blocked);
      await page.keyboard.up('ArrowRight');
      expect(await frame.evaluate(() => (window as ThreeWorld).__GAME_TEST__!.getState().x)).toBeLessThan(-2);
      await page.keyboard.down('ArrowDown');
      await frame.waitForFunction(() => (window as ThreeWorld).__GAME_TEST__!.getState().z >= 1.7);
      await page.keyboard.up('ArrowDown');
      await page.keyboard.down('ArrowRight');
      await frame.waitForFunction(() => (window as ThreeWorld).__GAME_TEST__!.getState().x >= 5.8);
      await page.keyboard.up('ArrowRight');
      await page.keyboard.down('ArrowUp');
      await editor.getByText('关卡完成！').waitFor();
      await page.keyboard.up('ArrowUp');
      await page.keyboard.press('r');
      await editor.getByText('抵达紫色终点').waitFor();
      expect(await frame.evaluate(() => (window as ThreeWorld).__GAME_TEST__!.getState())).toMatchObject({
        phase: 'playing', x: -6, z: 0, objects: 6,
      });
      await tap('构建 3D 游戏');
      await page.locator('[data-status="ready"]').waitFor();
      await page.frameLocator('iframe[title="Game Preview"]').getByText('抵达紫色终点').waitFor();
      expect(outside).toEqual([]);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  }, 100000);

  it('edits a Three.js level and builds an HTML game into the existing preview', async () => {
    await startServer();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
      page.setDefaultTimeout(20_000);
      await page.addInitScript(() => localStorage.setItem('ai-game-settings', JSON.stringify({
        provider: 'DeepSeek', apiKey: '', baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-chat', githubToken: '',
      })));
      const created = await (await page.request.post(origin + '/api/session')).json() as { sessionId: string };
      await page.goto(origin + '/?session=' + created.sessionId, {
        waitUntil: 'domcontentloaded', timeout: 50_000,
      });
      await page.getByRole('tab', { name: 'Three.js 3D' }).click();
      const studio = page.getByRole('region', { name: 'Three.js 3D scene studio' });
      await studio.waitFor();
      await studio.getByRole('button', { name: 'Add 3D object' }).click();
      await studio.locator('[data-scene-object]').last().click();
      await studio.getByRole('spinbutton', { name: 'position X' }).fill('4');
      await studio.getByRole('button', { name: 'Save 3D level' }).click();
      await studio.getByText('3D level saved.').waitFor();
      const stored = await (await page.request.get(origin + '/api/scene3d/' + created.sessionId)).json();
      expect(stored.scene.objects).toHaveLength(7);
      expect(stored.scene.objects[6].position[0]).toBe(4);
      const [built] = await Promise.all([
        page.waitForResponse(r => r.url().includes('/api/scene3d/') &&
          r.request().method() === 'POST'),
        studio.getByRole('button', { name: 'Build 3D game' }).click(),
      ]);
      expect(built.status()).toBe(200);
      await page.locator('[role="tab"][aria-selected="true"]')
        .filter({ hasText: 'Game Preview' }).waitFor({ timeout: 20_000 });
      const preview = await page.request.get(origin + '/api/preview/' + created.sessionId);
      expect(preview.status()).toBe(200);
      const html = await preview.text();
      expect(html).toContain('data:text/javascript;base64,');
      expect(html).not.toContain('https://cdn.jsdelivr.net');
      expect(preview.headers()['content-security-policy']).toContain('data:');
      const latest = await (await page.request.get(origin + '/api/builds/' + created.sessionId)).json();
      expect(latest.latest.engine).toBe('threejs');
      expect(latest.latest.offline).toBe(true);
      const downloadBase = origin + '/api/builds/' + created.sessionId + '/' + latest.latest.buildId;
      const htmlDownload = await page.request.get(downloadBase + '/download?format=html');
      expect(htmlDownload.status()).toBe(200);
      expect(await htmlDownload.text()).toBe(html);
      expect(htmlDownload.headers()['content-disposition']).toContain('attachment');
      const zipDownload = await page.request.get(downloadBase + '/download?format=zip');
      expect(zipDownload.status()).toBe(200);
      expect(Buffer.from(await zipDownload.body()).readUInt32LE(0)).toBe(0x04034b50);
      await page.getByRole('link', { name: 'Download game HTML' }).waitFor();
      await page.getByRole('link', { name: 'Download game ZIP' }).waitFor();
      // Open the exact downloaded HTML as file:// with all HTTP(S) traffic blocked.
      // This validates the import map, both data modules and offline startup.
      const offlinePath = path.join(os.tmpdir(), 'ai-game-offline-' + crypto.randomUUID() + '.html');
      fs.writeFileSync(offlinePath, html);
      const offlinePage = await browser.newPage();
      try {
        await offlinePage.route('**/*', route => /^https?:/.test(route.request().url()) ?
          route.abort('internetdisconnected') : route.continue());
        await offlinePage.goto('file://' + offlinePath, { waitUntil: 'domcontentloaded' });
        await offlinePage.waitForFunction(() =>
          document.getElementById('status')?.textContent === 'Reach the purple goal',
          undefined, { timeout: 30_000 });
        expect(await offlinePage.locator('#unavailable').isHidden()).toBe(true);
      } finally {
        await offlinePage.close();
        fs.rmSync(offlinePath, { force: true });
      }
    } finally { await browser.close(); }
  }, 100_000);

  it('shows fail-closed Docker configuration error in Studio rather than running host browser', async () => {
    await startServer();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1320, height: 900 } });
      page.setDefaultTimeout(20_000);
      await page.addInitScript(() => localStorage.setItem('ai-game-settings', JSON.stringify({
        provider: 'DeepSeek', apiKey: '', baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-chat', githubToken: '',
      })));
      const created = await page.request.post(origin + '/api/session');
      const { sessionId } = await created.json() as { sessionId: string };
      await page.goto(origin + '/?session=' + sessionId,
        { waitUntil: 'domcontentloaded', timeout: 50_000 });
      await page.getByRole('tab', { name: 'Design Canvas' }).click();
      await page.getByRole('button', { name: 'Isolated Tests' }).click();
      await page.getByRole('region', { name: 'Isolated test console' }).waitFor();
      await page.getByRole('button', { name: 'Run isolated test' }).click();
      await page.getByText(/requires a locally cached immutable image SHA-256/).waitFor();
      expect(await page.getByText('No isolated test started in this Studio view.').isVisible()).toBe(true);
    } finally { await browser.close(); }
  }, 100_000);

});
