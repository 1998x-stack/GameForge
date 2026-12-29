import { afterAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { chromium } from 'playwright';

const enabled = process.env.RUN_REAL_PLAYWRIGHT === '1';
const PORT = 49633;
const origin = 'http://127.0.0.1:' + PORT;
let server: ChildProcessWithoutNullStreams | null = null;
let output = '';

async function startServer() {
  if (server && server.exitCode === null) return;
  server = spawn(process.execPath, [path.join(process.cwd(), 'node_modules', 'next', 'dist', 'bin', 'next'),
    'dev', '--hostname', '127.0.0.1', '--port', String(PORT)], {
    cwd: process.cwd(),
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'development', AI_GAME_SANDBOX_IMAGE: '' },
  });
  server.stdout.on('data', chunk => { output = (output + String(chunk)).slice(-8000); });
  server.stderr.on('data', chunk => { output = (output + String(chunk)).slice(-8000); });
  const start = Date.now();
  while (Date.now() - start < 65_000) {
    if (server.exitCode !== null) throw new Error('Next.js dev exited: ' + output);
    try {
      const response = await fetch(origin, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch { /* booting */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error('Next.js dev did not become ready: ' + output);
}
afterAll(() => {
  server?.kill('SIGTERM');
});

describe.skipIf(!enabled)('real visual workspace browser UX', () => {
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
      expect(created.status(), output).toBe(200);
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
      // This validates both nested data-module imports and offline startup.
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
