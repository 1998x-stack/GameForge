import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CONFIG } from '@/lib/config';
import { buildGame } from '@/lib/build/packager';
import { loadGameTemplate } from '@/lib/game-design/registry';
import { compileGameDesign } from '@/lib/game-design/compiler';
import { runIsolatedQuality } from '@/lib/sandbox/runner';
import { getBrowserPool, resetBrowserPool } from '@/lib/runtime/browser-pool';
import { prepareStarter } from '@/lib/workspace/starter';
import { browserTeardownMs } from './browser-teardown';

const docker = process.env.RUN_REAL_DOCKER === '1';
const enabled = docker || process.env.RUN_REAL_PLAYWRIGHT === '1';
describe.skipIf(!enabled)('all four local game starters', () => {
  afterAll(async () => {
    if (!docker) {
      try { await getBrowserPool().shutdown(); }
      finally { resetBrowserPool(); }
    }
  }, browserTeardownMs);
  it.each(CONFIG.forge.templates)('builds and plays %s with a real browser', async genre => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gameforge-starter-'));
    try {
      for (const name of ['scripts','assets','output']) fs.mkdirSync(path.join(root, name));
      fs.copyFileSync('workspace/lib/utils.js', path.join(root, 'scripts/utils.js'));
      expect(prepareStarter(root, genre).seedSource).toBe(true);
      const { design } = loadGameTemplate('workspace', genre);
      const { contract } = compileGameDesign(design);
      const build = buildGame(root);
      expect(build.success, build.errors.join(', ')).toBe(true);
      const { report, isolated } = await runIsolatedQuality({
        workspaceRoot: root, html: build.html, contract: contract!, forceIsolation: docker,
      });
      expect(isolated).toBe(docker);
      expect(report.status, JSON.stringify(report.scenarios)).toBe('passed');
      expect(report.scenarios.length).toBeGreaterThanOrEqual(2);
      expect(report.scenarios.some(s => s.trace.some(f => f.action.type === 'key'))).toBe(true);
    } finally { fs.rmSync(root, { force: true, recursive: true }); }
  }, 60_000);
});
