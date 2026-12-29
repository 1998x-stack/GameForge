import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { startStudio } from './studio-server';
import { closeResources } from './browser-teardown';

// Next 14's bundled CSS runtime removed a stale <link> twice when React
// unmounted a stylesheet before its replacement finished loading.
describe.skipIf(process.env.RUN_REAL_PLAYWRIGHT !== '1')('CSS Fast Refresh in the development studio', () => {
  it('handles detached stylesheets on load and error without an overlay, reload or lost edits', async () => {
    const studio = await startStudio();
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    try {
      browser = await chromium.launch();
      const page = await browser.newPage({ locale: 'en-US' });
      page.setDefaultTimeout(15000);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      const { sessionId } = await (await page.request.post(studio.origin + '/api/session', {
        data: { title: 'Refresh test', template: 'snake' },
      })).json();
      await page.goto(studio.origin + '/?session=' + sessionId + '&view=source');
      const editor = page.locator('textarea[aria-busy=false]:not([readonly])');
      await editor.waitFor();
      const draft = '// Keep these unsaved changes\n' + await editor.inputValue();
      await editor.fill(draft);
      const time = await page.evaluate(() => performance.timeOrigin);
      const sheet = path.join(studio.cwd, 'components', 'SourceEditor.module.css');
      const original = fs.readFileSync(sheet, 'utf8');
      const change = (tag: string) => fs.writeFileSync(sheet, original + '\n.editor { --gf-revision: ' + tag + '; }\n');
      const editorRoot = page.getByRole('region', { name: 'Source editor' });
      const revision = () => editorRoot.evaluate(el => getComputedStyle(el).getPropertyValue('--gf-revision').trim());
      await page.getByText('Unsaved changes', { exact: true }).waitFor();

      // Delay the actual replacement request and reproduce the ordering
      // deterministically. Only links tagged by mini-css are removed.
      for (const outcome of ['load', 'error'] as const) {
        await detachDuringUpdate(page, outcome, () => change('pending-' + outcome));
        await page.evaluate(() => new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        expect(errors).toEqual([]);
        change(outcome + '-recovered');
        await expect.poll(revision, { timeout: 15000 }).toBe(outcome + '-recovered');
        expect(await editor.inputValue()).toBe(draft);
      }

      // Rapid writes and a view change must still deliver the newest CSS.
      change('edit-1');
      change('edit-2');
      await page.getByRole('tab', { name: 'Forge', exact: true }).click();
      change('final');
      await page.getByRole('tab', { name: 'Code', exact: true }).click();
      await expect.poll(revision, { timeout: 15000 }).toBe('final');
      expect(await editor.inputValue()).toBe(draft);

      // The editor iframe can be unloaded by a tab switch. The in-memory
      // level and the source buffer must survive the same style rebuild.
      const sceneTab = page.getByRole('tab', { name: 'Three.js 3D' });
      const viewport = page.frameLocator('iframe[title="Three.js editor viewport"]');
      await sceneTab.click();
      await viewport.getByText('EDIT MODE', { exact: true }).waitFor();
      const level = page.getByLabel('Level title');
      await level.fill('Keep this unsaved level');
      const tools = path.join(studio.cwd, 'components', 'StudioTools.module.css');
      fs.appendFileSync(tools, '\n.tool { --gf-level-update: complete; }\n');
      const region = page.getByRole('region', { name: 'Three.js 3D scene studio' });
      await expect.poll(() => region.evaluate(el =>
        getComputedStyle(el).getPropertyValue('--gf-level-update').trim()), { timeout: 15000 }).toBe('complete');
      await page.getByRole('tab', { name: 'Code', exact: true }).click();
      expect(await editor.inputValue()).toBe(draft);
      await sceneTab.click();
      await viewport.getByText('EDIT MODE', { exact: true }).waitFor();
      expect(await level.inputValue()).toBe('Keep this unsaved level');
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(time);
      expect(await page.locator('nextjs-portal [data-nextjs-dialog-overlay]').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await closeResources(() => browser?.close(), () => studio.close());
    }
  }, 120000);
});

async function detachDuringUpdate(page: Page, outcome: 'load' | 'error', change: () => void) {
  const match = /\/_next\/static\/css\/app\/page\.css\?\d+$/;
  let removed = 0;
  await page.route(match, async route => {
    removed = await page.evaluate(url => {
      const current = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter(link =>
        link.href.split('?')[0] === url.split('?')[0] && (link as HTMLLinkElement & { visited?: boolean }).visited);
      current.forEach(link => link.remove());
      return current.length;
    }, route.request().url());
    if (outcome === 'error') await route.abort('failed');
    else await route.continue();
  }, { times: 1 });
  const finished = page.waitForEvent(outcome === 'load' ? 'requestfinished' : 'requestfailed',
    { predicate: r => match.test(r.url()), timeout: 15000 });
  change();
  await finished;
  expect(removed).toBeGreaterThan(0);
}
