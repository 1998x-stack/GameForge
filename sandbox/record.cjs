'use strict';
const fs = require('node:fs');
const { chromium } = require('playwright');
const { ORIGIN, ENTRY, validateBuild, bytesHash } = require('./scoped-protocol.cjs');
(async () => {
  const { build, mode, matrix } = JSON.parse(fs.readFileSync('/input/job.json', 'utf8'));
  validateBuild(build);
  const parity = mode === 'chromium';
  if (mode === 'headless') {
    // Separate networkless container. Only the frozen virtual tree is materialized.
    const path = require('node:path');
    const base = fs.mkdtempSync('/tmp/headless-');
    for (const f of build.files) {
      const target = base + f.path;
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.writeFileSync(target, f.text, { flag: 'wx', mode: 0o600 });
    }
    const gep = await import(base + '/lib/game-environment/gep-v1.mjs');
    const digests = [],
      replay = [];
    for (const { seed, actions } of matrix) {
      const trace = await gep.recordTrace(seed, actions);
      try {
        const restored = await gep.createEnvironment(seed).replay(trace);
        replay.push((await gep.stateDigest(restored)) === trace.finalDigest ? 'ok' : 'digest');
      } catch {
        // Isolate final snapshot rejection from trace divergence.
        const env = gep.createEnvironment(seed);
        for (const { action, ticks } of actions) env.step(action, ticks);
        try {
          env.restore(env.snapshot());
          replay.push('divergence');
        } catch (error) {
          const s = env.snapshot();
          const expired = s.enemies.filter((e) => e.fsm === 'windup' && e.windupUntil < s.tick);
          const causes = [
            'Invalid charger windup',
            'Invalid enemy',
            'Invalid terminal state',
            'Invalid fresh charger',
            'Invalid charger',
            'Invalid timers or score',
            'Invalid player',
            'Invalid event cursor',
          ];
          replay.push([
            s.tick,
            s.player.hp,
            causes.indexOf(error.message),
            expired.length,
            expired[0]?.windupUntil ?? -1,
          ]);
        }
      }
      digests.push(trace.checkpoints.map((c) => c.digest));
    }
    process.stdout.write(JSON.stringify({ sha: build.buildSha, digests, replay }) + '\n');
    return;
  }
  if (mode === 'portable') {
    const browser = await chromium.launch({ headless: true, timeout: 8000 });
    try {
      const page = await browser.newPage({ viewport: { width: 1000, height: 840 }, acceptDownloads: false });
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on('pageerror', () => errors.push('script'));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push('console');
      });
      const url = 'file:///input/arena.html';
      await page.context().route('**/*', (route) => {
        if (route.request().url() === url) return route.continue();
        errors.push('unexpected-resource');
        return route.abort();
      });
      await page.goto(url);
      const frame = page.frames().find((f) => f.parentFrame() === page.mainFrame());
      if (!frame || (await frame.evaluate(() => self.origin)) !== 'null') throw Error();
      const canvas = frame.locator('#gameCanvas');
      await frame.waitForFunction(() => Number(document.querySelector('canvas').dataset.tick) >= 285);
      const png = await page.screenshot();
      await canvas.click();
      await page.keyboard.down('ArrowRight');
      try {
        await frame.waitForFunction(() => Number(document.querySelector('canvas').dataset.x) >= 190);
      } finally {
        await page.keyboard.up('ArrowRight');
      }
      await frame.locator('#pause').click();
      const tick = await canvas.getAttribute('data-tick');
      await page.waitForTimeout(150);
      if ((await canvas.getAttribute('data-tick')) !== tick) throw Error();
      await frame.locator('#restart').click();
      if (
        (await canvas.getAttribute('data-tick')) !== '0' ||
        (await canvas.getAttribute('data-x')) !== '160' ||
        errors.length
      )
        throw Error();
      process.stdout.write(
        JSON.stringify({
          sha: build.buildSha,
          fileSha: bytesHash(fs.readFileSync('/input/arena.html')),
          png: png.toString('base64'),
          pngSha: bytesHash(png),
        }) + '\n',
      );
    } finally {
      await browser.close();
    }
    return;
  }
  if (!parity && mode !== 'visual') throw Error();
  const entryUrl = ORIGIN + ENTRY + (parity ? '?test=1' : '');
  const browser = await chromium.launch({ headless: true, timeout: 8000 });
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 840 }, acceptDownloads: false });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', () => errors.push('page'));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push('console');
    });
    const files = new Map(build.files.map((f) => [ORIGIN + f.path, f]));
    let entry = false;
    await page.context().route('**/*', (route) => {
      const req = route.request(),
        url = req.url();
      const file = files.get(url === entryUrl ? ORIGIN + ENTRY : url);
      if (url === ORIGIN + '/favicon.ico') return route.fulfill({ status: 204, body: '' });
      const html =
        !entry && url === entryUrl && req.isNavigationRequest() && req.frame() === page.mainFrame();
      if (
        req.method() !== 'GET' ||
        !file ||
        !(html || (req.resourceType() === 'script' && !req.isNavigationRequest() && /\.m?js$/.test(url)))
      ) {
        errors.push('route');
        return route.abort();
      }
      if (html) entry = true;
      return route.fulfill({
        status: 200,
        body: file.text,
        contentType: html ? 'text/html' : 'text/javascript',
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Content-Security-Policy':
            "sandbox allow-scripts; default-src 'none'; script-src " +
            ORIGIN +
            "; style-src 'unsafe-inline'; worker-src 'none'; base-uri 'none'; form-action 'none'",
        },
      });
    });
    await page.goto(entryUrl);
    if (parity) {
      const digests = [];
      for (const row of matrix) {
        const trace = await page.evaluate(async ({ seed, actions }) => {
          const trace = await window.gepFixture.trace(seed, actions);
          if (Number(document.querySelector('canvas').dataset.tick) !== trace.checkpoints.at(-1).tick)
            throw Error();
          return trace.checkpoints.map((c) => c.digest);
        }, row);
        digests.push(trace);
      }
      if (errors.length) throw Error();
      process.stdout.write(JSON.stringify({ sha: build.buildSha, digests }) + '\n');
      return;
    }
    const frames = [];
    for (const at of [220, 265, 285, 302, 320, 345, 388]) {
      await page.waitForFunction((n) => Number(document.querySelector('canvas').dataset.tick) >= n, at);
      const tick = Number(await page.locator('canvas').getAttribute('data-tick'));
      const png = await page.screenshot({ timeout: 3000 });
      if (png.length > 48000) throw Error();
      frames.push({ tick, png: png.toString('base64'), sha: bytesHash(png) });
    }
    process.stdout.write(JSON.stringify({ sha: build.buildSha, frames, errors: errors.length }) + '\n');
  } finally {
    await browser.close();
  }
})().catch(() => {
  process.stderr.write('Capture failed\n');
  process.exitCode = 1;
});
