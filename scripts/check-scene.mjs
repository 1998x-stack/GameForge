import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { checkDownloads } from './check-downloads.mjs';

/** Exercise the emitted production JS as well as the CSS/JS dev client. */
export async function checkScene(browser, origin) {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 840 } });
  const page = await context.newPage();
  const errors = [], outside = [];
  page.setDefaultTimeout(25000);
  page.on('pageerror', e => errors.push(e.message.slice(0, 200)));
  await page.route(/^https?:/, route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    outside.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const editor = page.frameLocator('iframe[title="Three.js editor viewport"]');
  const preview = page.frameLocator('iframe[title="Game Preview"]');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gameforge-3d-'));
  try {
    await page.goto(origin);
    await page.getByText('Start your first game').waitFor();
    await button('＋ New game').click();
    await button('3D scene').click();
    assert.equal(await page.getByLabel('Starting level').inputValue(), 'crystal');
    await page.getByLabel('Project name').fill('Crystal Station');
    await button('Create draft').click();
    await editor.getByText('EDIT MODE', { exact: true }).waitFor();
    const sessionId = new URL(page.url()).searchParams.get('session');
    const title = page.getByLabel('Level title');
    assert.equal(await title.inputValue(), 'Crystal Station');
    await page.getByText('Level checks passed').waitFor();
    const [exported] = await Promise.all([page.waitForEvent('download'), button('Export JSON').click()]);
    assert.equal(exported.suggestedFilename(), 'scene3d.json');
    const draft = JSON.parse(fs.readFileSync(await exported.path(), 'utf8'));
    assert.equal(draft.title, 'Crystal Station');
    const upload = value => page.getByLabel('3D scene file').setInputFiles({
      name: 'scene3d.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)),
    });
    await upload({ ...draft, script: 'not permitted' });
    await page.getByText(/Invalid scene/).waitFor();
    assert.equal(await title.inputValue(), 'Crystal Station');
    await upload({ ...draft, title: 'Draft imported locally' });
    await page.getByText('Imported as a draft. Save to keep it.').waitFor();
    assert.equal(await title.inputValue(), 'Draft imported locally');
    await button('Undo scene edit').click();
    assert.equal(await title.inputValue(), 'Crystal Station');
    await page.getByLabel('Grid snap').selectOption('0.25');
    await page.locator('[data-scene-object="arrival"]').click();
    await button('Focus 3D object').click();
    const viewport = await (await page.locator('iframe[title="Three.js editor viewport"]').elementHandle()).contentFrame();
    await viewport.waitForFunction(() => window.__GAME_TEST__.getState().target[0] === -6);
    await editor.getByRole('button', { name: 'Reset camera' }).click();
    await viewport.waitForFunction(() => window.__GAME_TEST__.getState().target[0] === 0);
    await button('Top view').click();
    await editor.getByText('TOP VIEW', { exact: true }).waitFor();
    const route = editor.locator('[data-reference-route]');
    await route.waitFor();
    await page.locator('[data-scene-object="cell_3"]').click();
    await editor.getByText(/Spawn → Energy 3/).waitFor();
    await page.locator('[data-scene-object="arrival"]').click();
    await editor.getByText(/Spawn → Exit portal/).waitFor();
    const canvas = await editor.locator('canvas').boundingBox();
    const start = await viewport.evaluate(() => {
      const first = document.querySelector('[data-reference-route] polyline').points.getItem(0);
      return { x: first.x, z: first.y, span: window.__GAME_TEST__.getState().mapSpan };
    });
    const x = canvas.x + start.x, y = canvas.y + start.z;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + canvas.height / start.span, y, { steps: 5 });
    await page.mouse.up();
    const position = page.getByLabel('position X', { exact: true });
    await page.waitForFunction(() => document.querySelector('input[aria-label="position X"]')?.value === '-5');
    await button('Undo scene edit').click();
    assert.equal(await position.inputValue(), '-6');
    await route.waitFor();
    const zoom = editor.getByRole('button', { name: 'Zoom in' });
    await zoom.click();
    await viewport.waitForFunction(span => window.__GAME_TEST__.getState().mapSpan < span, start.span);
    const beforePan = await viewport.evaluate(() => window.__GAME_TEST__.getState().target[0]);
    await page.mouse.move(canvas.x + 62, canvas.y + canvas.height / 2);
    await page.mouse.down();
    await page.mouse.move(canvas.x + 105, canvas.y + canvas.height / 2, { steps: 3 });
    await page.mouse.up();
    await viewport.waitForFunction(x => window.__GAME_TEST__.getState().target[0] < x, beforePan);
    await page.locator('[data-scene-object="arrival"]').click();
    await button('Top view').click();
    await editor.getByText('EDIT MODE', { exact: true }).waitFor();
    assert.equal(await route.isVisible(), false);
    await button('Delete 3D object').click();
    await page.getByText('Add one player spawn.', { exact: true }).waitFor();
    await button('Build 3D game').click();
    assert.equal(await page.getByRole('tab', { name: 'Three.js 3D' }).getAttribute('aria-selected'), 'true');
    await button('Undo scene edit').click();
    await page.getByText('Level checks passed').waitFor();
    await button('Redo scene edit').click();
    await page.locator('[data-scene-object="arrival"]').waitFor({ state: 'detached' });
    await button('Undo scene edit').click();
    await page.getByText('Level checks passed').waitFor();
    await button('Toggle 3D play mode').click();
    await editor.getByText('Collect all crystals', { exact: true }).waitFor();
    await page.locator('iframe[title="Three.js editor viewport"]').focus();
    await page.keyboard.press('Escape');
    await editor.getByText('EDIT MODE', { exact: true }).waitFor();

    const uploaded = page.waitForResponse(r => r.url() === origin + '/api/scene3d/' + sessionId &&
      r.request().method() === 'POST');
    await button('Build 3D game').click();
    const res = await uploaded;
    assert.equal(res.status(), 200);
    const { buildId, previewUrl } = await res.json();
    assert.equal(previewUrl, '/api/preview/' + sessionId + '?build=' + buildId);
    await preview.getByText('Collect all crystals', { exact: true }).waitFor();
    const latest = await page.evaluate(async id => (await (await fetch('/api/builds/' + id)).json()).latest, sessionId);
    assert.equal(latest.engine, 'threejs');
    assert.equal(latest.buildId, buildId);
    assert.match(latest.sceneSha256, /^[a-f0-9]{64}$/);
    const html = await checkDownloads(page, buildId, { gameSha256: latest.htmlSha256 });
    assert(html.length < 1100000);
    const entry = path.join(tmp, 'index.html');
    fs.writeFileSync(entry, html);
    const offline = await browser.newContext({ offline: true, locale: 'zh-CN' });
    try {
      const file = await offline.newPage();
      file.on('pageerror', e => errors.push(e.message.slice(0, 200)));
      await file.goto(pathToFileURL(entry).href);
      await file.getByText('收集全部晶体').waitFor({ timeout: 12000 });
      await file.keyboard.down('ArrowUp');
      await file.waitForFunction(() => window.__GAME_TEST__?.getState().collected === 1, null, { timeout: 12000 });
      await file.keyboard.up('ArrowUp');
      await file.keyboard.press('r');
      assert.equal(await file.evaluate(() => window.__GAME_TEST__.getState().collected), 0);
    } finally { await offline.close(); }

    await page.getByRole('tab', { name: 'Three.js 3D' }).click();
    await title.fill('My next level');
    await button('Save 3D level').click();
    await page.getByText('3D level saved.').waitFor();
    await page.locator('summary').filter({ hasText: '3D versions' }).click();
    await button('Load as draft').click();
    await page.getByText('Version loaded as a draft. Save to keep it.').waitFor();
    assert.equal(await title.inputValue(), 'Crystal Station');
    const live = await page.evaluate(async id => (await (await fetch('/api/scene3d/' + id)).json()).scene, sessionId);
    assert.equal(live.title, 'My next level');
    await button('Undo scene edit').click();
    assert.equal(await title.inputValue(), live.title);
    await page.goto(origin);
    await button('Play 3D').first().click();
    await page.locator('[data-status="ready"]').waitFor();
    await page.frameLocator('dialog[open] iframe').getByText('Collect all crystals', { exact: true }).waitFor();
    assert.deepEqual(outside, []);
    assert.deepEqual(errors, []);
    console.log('3D scene, checked build, HTML, ZIP, offline playback and version recall passed', { bytes: html.length });
  } finally {
    await context.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
