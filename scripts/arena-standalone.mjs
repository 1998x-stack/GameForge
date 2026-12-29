/** Portable V0 only. Never feed user or model files to this trusted bundler. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { frozenMission } from '../lib/game-environment/mission-001.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = process.argv[2];
if (!output || !path.isAbsolute(output)) throw Error('Use a new absolute output directory');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-export-'));
try {
  const { files } = frozenMission();
  const module = path.join(temp, 'game.mjs');
  execFileSync(
    path.join(root, 'node_modules/.bin/rolldown'),
    ['workspace/reference-games/roguelite/browser.mjs', '-f', 'esm', '-o', module],
    { cwd: root, timeout: 30000, stdio: 'pipe' },
  );
  const source = fs.readFileSync(module, 'utf8');
  assert.ok(!/<\/script/i.test(source));
  const tag = '<script type="module" src="./browser.mjs"></script>';
  const pageSource = files.find((file) => file.path === 'index.html').text;
  assert.ok(pageSource.includes(tag));
  const html = pageSource.replace(tag, () => '<script type="module">' + source + '</script>');
  const local = path.join(temp, 'Arena-V0.html');
  fs.writeFileSync(local, html, { flag: 'wx' });
  const browser = await chromium.launch({ timeout: 10000 });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 840 } });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror', () => errors.push('page-error'));
    await page.route('**/*', (route) => {
      if (route.request().url() === pathToFileURL(local).href) return route.continue();
      errors.push('unexpected-resource');
      return route.abort();
    });
    await page.goto(pathToFileURL(local).href);
    await page.waitForFunction(() => Number(document.querySelector('canvas').dataset.tick) > 0);
    await page.keyboard.down('ArrowRight');
    try {
      await page.waitForFunction(() => Number(document.querySelector('canvas').dataset.x) >= 190);
    } finally {
      await page.keyboard.up('ArrowRight');
    }
    await page.locator('#pause').click();
    const screenshot = await page.screenshot();
    await page.locator('#restart').click();
    assert.equal(await page.locator('canvas').getAttribute('data-tick'), '0');
    assert.deepEqual(errors, []);
    fs.mkdirSync(output, { mode: 0o700 });
    fs.writeFileSync(path.join(output, 'Arena-V0.html'), html, { flag: 'wx' });
    fs.writeFileSync(path.join(output, 'player.png'), screenshot, { flag: 'wx' });
    console.log(
      JSON.stringify({
        sha: createHash('sha256').update(html).digest('hex'),
        browser: browser.version(),
        errors: errors.length,
      }),
    );
  } finally {
    await browser.close();
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
