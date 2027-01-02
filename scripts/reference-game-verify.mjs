// Shared isolated browser-contract verifier for reference games.
// Usage: AI_GAME_SANDBOX_IMAGE=sha256:<digest> node scripts/reference-game-verify.mjs <gameDir>
// The script stages a throwaway workspace (scripts/utils.js from workspace/lib),
// builds the candidate HTML and runs the game's game.test.json contract through
// the pinned Docker worker. Long contracts are split into scenario batches so
// each isolated worker stays inside CONFIG.sandbox.timeoutMs (40 s).
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BATCH_WAIT_MS = 16_000;

function fail(message) {
  console.error('VERIFY FAILED: ' + message);
  process.exitCode = 1;
}

function estimateWaitMs(scenarios) {
  let total = 0;
  for (const scenario of scenarios) {
    for (const action of scenario.actions) {
      if (action.type === 'wait') total += action.ms ?? 0;
      else total += 80;
    }
    total += 250;
  }
  return total;
}

export function batchScenarios(scenarios, limitMs = MAX_BATCH_WAIT_MS) {
  const batches = [];
  let current = [];
  for (const scenario of scenarios) {
    if (current.length && estimateWaitMs([...current, scenario]) > limitMs) {
      batches.push(current);
      current = [];
    }
    current.push(scenario);
  }
  if (current.length) batches.push(current);
  return batches;
}

export async function verifyReferenceGame(gameDir) {
  await import(pathToFileURL(path.join(repoRoot, 'scripts/forge-worker-loader.mjs')).href);
  const { buildGame } = await import(pathToFileURL(path.join(repoRoot, 'lib/build/packager.ts')).href);
  const { runIsolatedQuality } = await import(pathToFileURL(path.join(repoRoot, 'lib/sandbox/runner.ts')).href);
  const { parseGameTestContract } = await import(pathToFileURL(path.join(repoRoot, 'lib/runtime/game-contract.ts')).href);
  const { getBrowserPool } = await import(pathToFileURL(path.join(repoRoot, 'lib/runtime/browser-pool.ts')).href);

  const resolvedGameDir = path.resolve(gameDir);
  const gameName = path.basename(resolvedGameDir);
  const contract = parseGameTestContract(
    JSON.parse(fs.readFileSync(path.join(resolvedGameDir, 'game.test.json'), 'utf8')),
  );
  const batches = batchScenarios(contract.scenarios);
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), `${gameName}-workspace-`));
  const durableRoot = fs.mkdtempSync(path.join(os.tmpdir(), `${gameName}-durable-`));
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), `${gameName}-state-`));
  fs.chmodSync(stateRoot, 0o700);
  try {
    fs.mkdirSync(path.join(workspaceRoot, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(workspaceRoot, 'output'), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, 'workspace/lib/utils.js'), path.join(workspaceRoot, 'scripts/utils.js'));
    fs.copyFileSync(path.join(resolvedGameDir, 'game.js'), path.join(workspaceRoot, 'scripts/game.js'));

    process.env.AI_GAME_DURABLE_ROOT = durableRoot;
    // Keep the quality slot table out of the repository checkout.
    process.env.AI_GAME_STATE_ROOT = stateRoot;
    process.env.AI_GAME_SANDBOX_MODE = 'required';
    if (!process.env.AI_GAME_SANDBOX_IMAGE) {
      fail('set AI_GAME_SANDBOX_IMAGE to a locally cached sha256: image digest');
      return;
    }

    const build = buildGame(workspaceRoot, { candidate: true });
    console.log('game=' + gameName);
    console.log('build.success=' + build.success + ' errors=' + JSON.stringify(build.errors));
    console.log('html.bytes=' + Buffer.byteLength(build.html, 'utf8'));
    console.log('scenarios=' + contract.scenarios.length + ' batches=' + batches.length);
    if (!build.success || build.errors.length) throw new Error('Build reported errors: ' + build.errors.join('; '));

    let failed = false;
    for (const [index, scenarioBatch] of batches.entries()) {
      const batchContract = { ...contract, name: contract.name + ' [batch ' + (index + 1) + '/' + batches.length + ']',
        scenarios: scenarioBatch };
      const result = await runIsolatedQuality({
        workspaceRoot,
        html: build.html,
        contract: batchContract,
        forceIsolation: true,
        captureFailures: true,
      });
      console.log('--- batch ' + (index + 1) + '/' + batches.length + ' report ---');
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
      if (result.report.status !== 'passed') failed = true;
      if (process.env.REFERENCE_GAME_EVIDENCE_DIR) {
        const evidenceDir = path.resolve(process.env.REFERENCE_GAME_EVIDENCE_DIR);
        fs.mkdirSync(evidenceDir, { recursive: true });
        const target = path.join(evidenceDir, gameName + '-' + result.report.runId + '.json');
        fs.copyFileSync(path.join(workspaceRoot, result.reportPath), target);
        console.log('evidence=' + target);
      }
    }
    if (failed) fail('one or more scenario batches did not pass');
  } finally {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
    fs.rmSync(durableRoot, { recursive: true, force: true });
    fs.rmSync(stateRoot, { recursive: true, force: true });
    try { await getBrowserPool().shutdown(); } catch { /* pool may never have started */ }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const gameDir = process.argv[2];
  if (!gameDir) {
    console.error('Usage: node scripts/reference-game-verify.mjs <gameDir>');
    process.exit(2);
  }
  try {
    await verifyReferenceGame(gameDir);
  } catch (error) {
    fail(error instanceof Error ? error.stack || error.message : String(error));
  }
}
