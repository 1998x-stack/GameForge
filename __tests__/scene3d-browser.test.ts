import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileScene3DOffline } from '@/lib/scene3d/offline';
import { browserTeardownMs } from './browser-teardown';
import { starterScene3D, type Scene3D } from '@/lib/scene3d/model';

interface State {
  phase: string; x: number; z: number; pickups: number; collected: number;
  resets: number; blocked: boolean; goalLocked: boolean;
}
type GameWindow = Window & { __GAME_TEST__?: { getState(): State } };
const state = (page: Page) => page.evaluate(() => (window as GameWindow).__GAME_TEST__!.getState());

describe.skipIf(process.env.RUN_REAL_PLAYWRIGHT !== '1')('offline WebGL game runtime', () => {
  let browser: Browser, folder: string;
  beforeAll(async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gameforge-webgl-'));
    browser = await chromium.launch();
  });
  afterAll(async () => {
    try { await browser?.close(); }
    finally { if (folder) fs.rmSync(folder, { recursive: true, force: true }); }
  }, browserTeardownMs);
  async function open(page: Page, scene: Scene3D) {
    page.setDefaultTimeout(9000);
    const output = path.join(folder, 'index.html');
    fs.writeFileSync(output, compileScene3DOffline(scene));
    await page.context().setOffline(true);
    await page.goto(pathToFileURL(output).href);
    await page.waitForFunction(() => (window as GameWindow).__GAME_TEST__ ||
      document.querySelector('#unavailable')?.textContent?.includes('WebGL'));
  }

  it('locks the portal, resets on hazards, collects a crystal, wins and restarts from file://', async () => {
    const page = await browser.newPage({ locale: 'en-US' });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message.slice(0, 120)));
    try {
      const scene = starterScene3D();
      const [start, goal, cube] = scene.objects;
      start.position = [0, 0.2, 0];
      goal.position = [2, 0.5, 0];
      scene.objects = [start, goal,
        { ...cube, role: 'hazard', id: 'lava', position: [-2, 0.4, 0], scale: [1, 1, 1] },
        { ...cube, role: 'pickup', id: 'key', position: [0, 0.5, 2], scale: [1, 1, 1] }];
      await open(page, scene);
      expect(errors).toEqual([]);
      expect(await state(page)).toMatchObject({ phase: 'playing', pickups: 1, collected: 0, goalLocked: true });
      async function move(key: string, until: (s: State) => boolean) {
        await page.keyboard.down(key);
        try {
          await expect.poll(async () => until(await state(page)), { interval: 15, timeout: 5000 }).toBe(true);
        } finally { await page.keyboard.up(key); }
      }
      await move('ArrowRight', s => s.x >= 1.4);
      expect((await state(page)).phase).toBe('playing');
      await move('ArrowLeft', s => s.resets === 1);
      expect(await state(page)).toMatchObject({ phase: 'playing', x: 0, z: 0, collected: 0 });
      await move('ArrowDown', s => s.collected === 1);
      expect((await state(page)).goalLocked).toBe(false);
      await move('ArrowUp', s => s.z < 0.3);
      await move('ArrowRight', s => s.phase === 'won');
      await page.keyboard.press('r');
      expect(await state(page)).toMatchObject({ phase: 'playing', collected: 0, x: 0, z: 0, resets: 0 });
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 35000);

  it('guides the player to a distant goal outside the current view', async () => {
    const page = await browser.newPage({ viewport: { width: 375, height: 670 } });
    try {
      const scene = starterScene3D();
      scene.objects[1].position = [48, 0.8, 49];
      await open(page, scene);
      const arrow = page.locator('#compass');
      await arrow.waitFor();
      const rect = (await arrow.boundingBox())!;
      expect(rect.x).toBeGreaterThan(187);
      expect(rect.y).toBeGreaterThan(335);
      expect(rect.x + rect.width).toBeLessThanOrEqual(375);
      expect(rect.y + rect.height).toBeLessThanOrEqual(670);
    } finally { await page.close(); }
  }, 20000);

  it('recovers the same round and clears held keys when WebGL is lost and restored', async () => {
    const page = await browser.newPage({ locale: 'en-US' });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message.slice(0, 120)));
    try {
      await open(page, starterScene3D());
      await page.keyboard.down('ArrowRight');
      await page.waitForFunction(() => (window as GameWindow).__GAME_TEST__!.getState().x > -5.9);
      const extension = await page.evaluateHandle(() =>
        document.querySelector('canvas')!.getContext('webgl2')!.getExtension('WEBGL_lose_context'));
      await extension.evaluate(ext => ext!.loseContext());
      await page.locator('#unavailable').waitFor();
      const paused = await state(page);
      expect(paused.phase).toBe('suspended');
      await extension.evaluate(ext => ext!.restoreContext());
      await page.locator('#unavailable').waitFor({ state: 'hidden' });
      await page.waitForFunction(() => (window as GameWindow).__GAME_TEST__!.getState().phase === 'playing');
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      expect((await state(page)).x).toEqual(paused.x);
      await page.keyboard.up('ArrowRight');
      await page.keyboard.down('ArrowDown');
      await page.waitForFunction(() => (window as GameWindow).__GAME_TEST__!.getState().z > 0);
      await page.keyboard.up('ArrowDown');
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 30000);

  it('shows a localized, recoverable error when WebGL 2 cannot start', async () => {
    const page = await browser.newPage({ locale: 'zh-CN' });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message.slice(0, 120)));
    try {
      await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
      await open(page, starterScene3D());
      expect(await page.locator('#unavailable').innerText()).toContain('WebGL 2');
      await page.getByRole('button', { name: '重试' }).waitFor();
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 15000);
});
