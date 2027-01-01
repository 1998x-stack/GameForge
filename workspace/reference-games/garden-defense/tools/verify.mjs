// Build and isolate-test Garden Defense from the GameForge repository root:
//   AI_GAME_SANDBOX_IMAGE=sha256:<digest> node workspace/reference-games/garden-defense/tools/verify.mjs
// The script stages a throwaway workspace so the reference directory holds only
// game.js, game.test.json and this runner; utils.js comes from workspace/lib.
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const gameDir = path.resolve(here, '..');
const repoRoot = path.resolve(here, '../../../..');
await import(pathToFileURL(path.join(repoRoot, 'scripts/forge-worker-loader.mjs')).href);

const { buildGame } = await import(pathToFileURL(path.join(repoRoot, 'lib/build/packager.ts')).href);
const { runIsolatedQuality } = await import(pathToFileURL(path.join(repoRoot, 'lib/sandbox/runner.ts')).href);
const { parseGameTestContract } = await import(pathToFileURL(path.join(repoRoot, 'lib/runtime/game-contract.ts')).href);
const { getBrowserPool } = await import(pathToFileURL(path.join(repoRoot, 'lib/runtime/browser-pool.ts')).href);

function fail(message) {
  console.error('VERIFY FAILED: ' + message);
  process.exitCode = 1;
}

async function main() {
  const contract = parseGameTestContract(JSON.parse(fs.readFileSync(path.join(gameDir, 'game.test.json'), 'utf8')));
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garden-defense-workspace-'));
  const durableRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garden-defense-durable-'));
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garden-defense-state-'));
  fs.chmodSync(stateRoot, 0o700);
  try {
    fs.mkdirSync(path.join(workspaceRoot, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(workspaceRoot, 'output'), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, 'workspace/lib/utils.js'), path.join(workspaceRoot, 'scripts/utils.js'));
    fs.copyFileSync(path.join(gameDir, 'game.js'), path.join(workspaceRoot, 'scripts/game.js'));

    process.env.AI_GAME_DURABLE_ROOT = durableRoot;
    // Keep the quality slot store out of the repository checkout.
    process.env.AI_GAME_STATE_ROOT = stateRoot;
    process.env.AI_GAME_SANDBOX_MODE = 'required';
    if (!process.env.AI_GAME_SANDBOX_IMAGE) {
      fail('set AI_GAME_SANDBOX_IMAGE to a locally cached sha256: image digest');
      return;
    }

    const build = buildGame(workspaceRoot, { candidate: true });
    console.log('build.success=' + build.success + ' errors=' + JSON.stringify(build.errors));
    console.log('html.bytes=' + Buffer.byteLength(build.html, 'utf8'));
    if (!build.success || build.errors.length) throw new Error('Build reported errors: ' + build.errors.join('; '));

    const result = await runIsolatedQuality({
      workspaceRoot,
      html: build.html,
      contract,
      forceIsolation: true,
      captureFailures: true,
    });

    console.log('--- report ---');
    console.log(result.text);
    console.log('isolated=' + result.isolated);
    console.log('reportPath=' + result.reportPath);
    console.log('runId=' + result.report.runId);
    console.log('status=' + result.report.status);
    for (const scenario of result.report.scenarios) {
      console.log('trace[' + scenario.id + ']=' + JSON.stringify(scenario.trace));
      if (scenario.pageErrors.length) {
        console.log('pageErrors[' + scenario.id + ']=' + JSON.stringify(scenario.pageErrors));
      }
    }
    if (result.report.status !== 'passed') fail('report status is ' + result.report.status);

    // Optional: keep the verified report as reviewable evidence outside the temp workspace.
    if (process.env.GARDEN_DEFENSE_EVIDENCE_DIR) {
      const evidenceDir = path.resolve(process.env.GARDEN_DEFENSE_EVIDENCE_DIR);
      fs.mkdirSync(evidenceDir, { recursive: true });
      const target = path.join(evidenceDir, 'garden-defense-' + result.report.runId + '.json');
      fs.copyFileSync(path.join(workspaceRoot, result.reportPath), target);
      console.log('evidence=' + target);
    }
  } finally {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
    fs.rmSync(durableRoot, { recursive: true, force: true });
    fs.rmSync(stateRoot, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  fail(error instanceof Error ? error.stack || error.message : String(error));
} finally {
  try { await getBrowserPool().shutdown(); } catch { /* the pool may never have started */ }
}
