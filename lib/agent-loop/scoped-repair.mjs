import { executeScopedPatch, prepareScopedPatchRequest } from './scoped-model-executor.mjs';

const expected = {
  startup: 'visible 640x480 canvas reset to (160,240) tick 0',
  movement: 'ArrowRight moves the player to x=190..230, y=240',
  pixels: 'before and after screenshots differ',
  pause: 'tick remains fixed while paused',
  restart: 'restart restores position, tick and HP 100',
};

/** Trusted worker only. One dispatch identity per failed attempt, no recursive retry. */
export async function repairScopedAttempt({
  store,
  lease,
  ledger,
  attemptId,
  evidenceSha,
  model,
  maxTokens,
  maxOutputTokens,
  transport,
  authorized = false,
  secrets,
  signal,
}) {
  const snapshot = store.read(lease);
  const { build, report, reportSha } = store.inspectEvidence(
    lease.runId,
    lease.projectId,
    attemptId,
    evidenceSha,
  );
  if (
    build.image !== process.env.AI_GAME_SANDBOX_IMAGE ||
    build.releaseSha !== process.env.AI_GAME_RELEASE_SHA ||
    build.revision !== snapshot.revision ||
    build.sourceSha !== snapshot.sha
  )
    throw Error('Stale repair evidence');
  if (report.status !== 'failed' || report.blockedRequests || report.pageErrors)
    return { state: 'needs-human', reason: 'ineligible-verification' };
  const failed = report.checks.find((check) => !check.passed);
  if (!failed || failed.id === 'startup') return { state: 'needs-human', reason: 'ambiguous-startup' };
  // Expose fixed smoke observations only. Never forward logs, hidden tests or screenshots.
  const feedback = {
    check: failed.id,
    expected: expected[failed.id],
    observed: 'check did not pass',
    seed: 1,
    revision: build.revision,
    reportSha,
    attemptId,
  };
  const goal = 'Repair the arena regression. Keep other gameplay unchanged. ' + JSON.stringify(feedback);
  const request = prepareScopedPatchRequest(store, lease, { goal, model, maxTokens, maxOutputTokens });
  const result = await executeScopedPatch({
    store,
    lease,
    ledger,
    operationId: attemptId,
    request,
    transport,
    authorized,
    secrets,
    signal,
  });
  if (result.state !== 'applied') return result;
  const verification = await store.verify(lease, { signal });
  if (
    verification.build.revision !== result.receipt.revision ||
    verification.build.sourceSha !== result.receipt.sha
  )
    throw Error('Repair verification revision mismatch');
  return { state: 'reverified', feedback, receipt: result.receipt, verification };
}
