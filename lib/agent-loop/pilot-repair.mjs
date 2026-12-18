import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import protocol from '../../sandbox/scoped-protocol.cjs';

// Operator-only. The agent receives public contract feedback, never trace rows.
const feedback = {
  'initial-restore':
    'Public GEP failure: restore rejects a fresh Charger shaped exactly like a V0 chaser with kind changed to charger and fsm chase. Repair fresh snapshot compatibility and the ability to restore every phase, including after recovery expires. Preserve strict invalid-state rejection. Check that diagonal charge speed obeys 6 pixels per tick.',
  'checkpoint-restore':
    'A legal checkpoint does not restore. Source inspection shows the recover-to-chase transition retains a nonzero windupUntil, while snapshot validation requires a zero timer in chase. Correct the transition and check the complete cycle. Keep validation strict. Output minimal changed lines only.',
  'replay-divergence':
    'Snapshot replay produced a different next observation. Restore all state and preserve seeded determinism.',
  assertion:
    'The public behavior contract is not satisfied. Audit timing, damage, locked direction, collision stopping, recovery and death cancellation. Keep V0 behavior unchanged for ordinary enemies.',
};
export function repairInput(parent, traceSha, contractSha) {
  if (!path.isAbsolute(parent) || fs.realpathSync(parent) !== parent || !/^[a-f0-9]{64}$/.test(traceSha))
    throw Error('Invalid repair reference');
  try {
    const replay = execFileSync(
      process.execPath,
      [fileURLToPath(new URL('../../scripts/replay-pilot.mjs', import.meta.url)), parent],
      { timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', env: {} },
    );
    const prior = JSON.parse(replay);
    const read = (name) => JSON.parse(fs.readFileSync(path.join(parent, name), 'utf8'));
    const outcome = read('outcome.json');
    const depth = (outcome.parent?.depth ?? 0) + 1;
    if (
      prior.task !== 'mission-001' ||
      outcome.contractSha !== contractSha ||
      depth > 3 ||
      prior.checks.length !== 1
    )
      throw Error();
    const attempt = prior.checks[0].attempt;
    const dir = 'verification-' + attempt;
    const summary = read(dir + '/summary.json'),
      evidence = read(dir + '/evidence.json');
    if (
      summary.behavior !== 'failed' ||
      summary.traceSha !== traceSha ||
      summary.sourceSha !== prior.sha ||
      evidence.report.status !== 'passed' ||
      evidence.traceSha !== traceSha
    )
      throw Error();
    const failure = evidence.traces.find((t) => typeof t === 'string') ?? 'assertion';
    if (!Object.hasOwn(feedback, failure)) throw Error();
    const files = read('candidate.json').files;
    if (protocol.hash(files) !== prior.sha) throw Error();
    return {
      files,
      goal: feedback[failure],
      parent: { depth, sourceSha: prior.sha, runId: prior.run, traceSha, attempt, failure },
    };
  } catch {
    throw Error('Parent must have intact, failed behavioral evidence and available repair budget');
  }
}
