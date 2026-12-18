import { validateMeasurement } from '../game-environment/pilot-measurement.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import protocol from '../../sandbox/scoped-protocol.cjs';

// Operator-only. The agent receives public contract feedback, never trace rows.
const feedback = {
  'terminal-restore':
    'The lethal hit ends the tick before another enemy can update its windup. The terminal snapshot rejects itself. Make this legal final state restorable without introducing post-death actions, changing gameplay, or weakening validation of live states. Minimal original line replacements only.',
  'initial-restore':
    'Public GEP failure: restore rejects a fresh Charger shaped exactly like a V0 chaser with kind changed to charger and fsm chase. Repair fresh snapshot compatibility and the ability to restore every phase, including after recovery expires. Preserve strict invalid-state rejection. Check that diagonal charge speed obeys 6 pixels per tick.',
  'checkpoint-restore':
    'A legal checkpoint does not restore. Source inspection shows the recover-to-chase transition retains a nonzero windupUntil, while snapshot validation requires a zero timer in chase. Correct the transition and check the complete cycle. Keep validation strict. Output minimal changed lines only.',
  'replay-divergence':
    'Snapshot replay produced a different next observation. Restore all state and preserve seeded determinism.',
  assertion:
    'The public behavior contract is not satisfied. Audit timing, damage, locked direction, collision stopping, recovery and death cancellation. Keep V0 behavior unchanged for ordinary enemies.',
};
export function repairInput(parent, traceSha, contractSha, measurement) {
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
      (!measurement && summary.behavior !== 'failed') ||
      summary.traceSha !== traceSha ||
      summary.sourceSha !== prior.sha ||
      evidence.report.status !== 'passed' ||
      evidence.traceSha !== traceSha
    )
      throw Error();
    let reproduction = '';
    let failure = evidence.traces.find((t) => typeof t === 'string') ?? 'assertion';
    if (measurement) {
      if (!Array.isArray(summary.checks) || summary.checks.length !== 7 || summary.behavior === 'failed')
        throw Error();
      const { failures } = validateMeasurement(
        parent,
        measurement.id,
        { runId: outcome.runId, projectId: outcome.projectId },
        read('candidate.json'),
        measurement.sha,
      );
      const f = failures.find(
        (row) =>
          row.status === 'restore' &&
          row.hp === 0 &&
          row.cause === 0 &&
          row.expired > 0 &&
          row.windupUntil === row.tick - 1,
      );
      if (!f) throw Error();
      reproduction =
        'GEP regression, seed ' +
        f.seed +
        ' with ' +
        f.policy +
        ' input at tick ' +
        f.tick +
        ', windupUntil ' +
        f.windupUntil +
        '. ';
      failure = 'terminal-restore';
    }
    if (!Object.hasOwn(feedback, failure)) throw Error();
    const files = read('candidate.json').files;
    if (protocol.hash(files) !== prior.sha) throw Error();
    return {
      files,
      goal: reproduction + feedback[failure],
      parent: { depth, measurement, sourceSha: prior.sha, runId: prior.run, traceSha, attempt, failure },
    };
  } catch {
    throw Error('Parent must have intact, failed behavioral evidence and available repair budget');
  }
}
