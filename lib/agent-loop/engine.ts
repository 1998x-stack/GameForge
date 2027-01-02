import crypto from 'crypto';
import fs from 'fs';
import { CONFIG } from '@/lib/config';
import { validateWorkspacePath } from '@/lib/security/validation';
import { activateCandidate, readBuildDownload, readLatestBuild, storeBuildArtifact } from '@/lib/build/artifacts';
import { trackBuild } from '@/lib/build/attempts';
import { currentStore, execution, fenced, projectKey, store } from './job-store';
import { imageReference, sandboxMode } from '@/lib/sandbox/runner';
import { parse } from 'acorn';
import { inputsDigest, loadDesign, snapshotVersion } from './versions';
import type { GameTestContract } from '@/lib/runtime/game-contract';
import type { QualityReport } from '@/lib/runtime/quality-evaluator';
import {
  archiveRun, appendLoopEvent, isTerminal, loadLoopState, loopPaths, readLoopSource,
  saveLoopBaseline, saveLoopState, sha256, writeLoopSource,
  type LoopState,
} from './state';

export interface LoopDriver {
  generate(input: { goal: string; current: string; design: string; failure: string;
    attempt: number; remainingTokens?: number; signal?: AbortSignal }): Promise<{ source: string; tokens: number }>;
  build(): Promise<{ success: boolean; errors: string[]; html: string; buildId?: string; staged?: boolean }>;
  test(html: string, contract: GameTestContract, context?: {
    taskId?: string; attempt?: number; sourceSha?: string;
  }): Promise<{
    report: Pick<QualityReport,'status'|'runId'|'contractSha256'>; reportPath: string;
    summary: string;
  }>;
}
export interface LoopStartOptions {
  goal: string;
  maxAttempts?: number;
  tokenBudget?: number;
  durationMinutes?: number;
  verifyOnly?: boolean;
}

export function runnerIdentity() {
  return sandboxMode() === 'required'
    ? 'docker:' + sha256(imageReference(process.env.AI_GAME_SANDBOX_IMAGE))
    : 'development-chromium';
}
function bounded(value: number | undefined, fallback: number, min: number, max: number) {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < min || result > max) {
    throw new Error('Budget must be an integer from ' + min + ' to ' + max);
  }
  return result;
}
function checkedHtml(root: string, s: LoopState, inputs = inputsDigest(root)) {
  const latest = readLatestBuild(root)?.buildId ?? null;
  if (!s.buildId || inputs !== s.inputsSha ||
      (s.runner && s.runner !== runnerIdentity()) ||
      (latest !== s.buildId && !(s.staged && latest === s.previousBuildId))) {
    throw new Error('Build inputs or current build changed. Verify again.');
  }
  const html = readBuildDownload(root, s.buildId, 'html').content.toString('utf8');
  if (sha256(html) !== s.htmlSha) throw new Error('Build digest mismatch');
  return html;
}

function reportDigest(root: string, s: LoopState) {
  if (!s.reportId || s.reportPath !== 'output/playtests/' + s.reportId + '.json') {
    throw new Error('Invalid report identity');
  }
  const file = validateWorkspacePath(s.reportPath, root, true);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > CONFIG.forge.maxReportBytes) throw new Error('Invalid report');
  const raw = fs.readFileSync(file, 'utf8');
  const report = JSON.parse(raw) as QualityReport;
  if (report.runId !== s.reportId || report.status !== 'passed' ||
      report.gameSha256 !== s.htmlSha || report.contractSha256 !== s.contractSha) {
    throw new Error('Report does not match the verified build');
  }
  const identity = report.identity;
  if (!identity || identity.task !== s.id || identity.attempt !== s.attempt ||
      identity.source !== s.activeSha || identity.candidate !== s.htmlSha ||
      identity.seed !== contractSeed(root) ||
      (s.runner && identity.evaluator !== s.runner) ||
      (s.runner?.startsWith('docker:') && identity.image === 'none')) {
    throw new Error('Report identity does not match the verified build');
  }
  return sha256(raw);
}
function contractSeed(root: string): number {
  return loadDesign(root).contract.seed;
}

export function beginLoop(root: string, options: LoopStartOptions): LoopState {
  if (typeof options.goal !== 'string' || options.goal.trim().length < 8 ||
      options.goal.length > 2000) throw new Error('Goal must be 8–2000 characters');
  loadDesign(root);
  const existing = loadLoopState(root);
  if (existing && !isTerminal(existing.phase)) {
    throw new Error('Existing active run must finish or be cancelled');
  }
  if (existing?.phase === 'awaiting-approval') {
    throw new Error('Approve or cancel the current run before starting a new run');
  }
  const baseline = readLoopSource(root);
  const now = Date.now();
  const maxAttempts = bounded(options.maxAttempts, 2, 1, 3);
  const tokenBudget = bounded(options.tokenBudget, 8000, 1000, 20000);
  const durationMinutes = bounded(options.durationMinutes, 5, 1, 10);
  const state: LoopState = {
    schemaVersion: 1, id: crypto.randomUUID(), phase: 'planning',
    goal: options.goal.trim(), createdAt: new Date(now).toISOString(),
    deadlineAt: new Date(now + durationMinutes * 60_000).toISOString(),
    attempt: 0, maxAttempts, modelCalls: 0, maxModelCalls: options.verifyOnly ? 0 : maxAttempts,
    verifyOnly: options.verifyOnly === true,
    acceptedBuildId: existing?.acceptedBuildId,
    initialInputsSha: inputsDigest(root, true), runner: runnerIdentity(),
    tokensUsed: 0, tokenBudget, baselineSha: sha256(baseline),
    activeSha: sha256(baseline), events: [],
  };
  if (existing) archiveRun(root, existing);
  saveLoopBaseline(root, baseline);
  appendLoopEvent(state, 'planning', 'Run created; original game source snapshotted');
  saveLoopState(root, state);
  return state;
}
function failHuman(root: string, s: LoopState, reason: string): LoopState {
  const warning = 'A provider charge may have occurred. Check usage before trying again. ';
  s.lastFailure = ((s.generationReserved && !/charge/i.test(reason) ? warning : '') + reason).slice(0, 400);
  appendLoopEvent(s, 'needs-human', s.lastFailure);
  saveLoopState(root, s);
  return s;
}
function assertNoExternalEdits(root: string, s: LoopState): boolean {
  if (sha256(readLoopSource(root)) !== s.activeSha) {
    failHuman(root, s, 'Game file was modified outside the active loop; manual reconciliation required');
    return false;
  }
  return true;
}
export async function advanceLoop(root: string, driver: LoopDriver, signal?: AbortSignal): Promise<LoopState> {
  const s = loadLoopState(root);
  if (!s) throw new Error('No saved loop. Start one first.');
  if (isTerminal(s.phase) || s.phase === 'awaiting-approval') return s;
  const key = projectKey(root);
  const saved = s.generationReserved ? currentStore()?.candidate(key, s) : undefined;
  const wroteCandidate = saved && sha256(readLoopSource(root)) === sha256(saved.source);
  if (!wroteCandidate && !assertNoExternalEdits(root, s)) return s;
  if (signal?.aborted) return failHuman(root, s, 'Operation was cancelled');
  if (Date.now() > Date.parse(s.deadlineAt)) return failHuman(root, s, 'Run deadline exceeded');

  try {
    if (s.runner && runnerIdentity() !== s.runner) return failHuman(root, s, 'Test runner changed. Verify again.');
    if (s.initialInputsSha && inputsDigest(root, true) !== s.initialInputsSha) {
      return failHuman(root, s, 'Design, supporting scripts or assets changed during this run. Verify again.');
    }
    switch (s.phase) {
      case 'planning': {
        const { contract } = loadDesign(root);
        s.contractSha = sha256(JSON.stringify(contract));
        appendLoopEvent(s, 'generating', 'Validated GDD and executable acceptance');
        break;
      }
      case 'generating': {
        if (s.verifyOnly) {
          appendLoopEvent(s, 'building', 'Verify saved source without generation');
          break;
        }
        if (s.generationReserved && !saved) {
          return failHuman(root, s, 'Interrupted generation. A charge may have occurred. Check provider usage before starting a new run.');
        }
        if (!saved && (s.modelCalls >= s.maxModelCalls || s.tokensUsed >= s.tokenBudget)) {
          return failHuman(root, s, 'Model/token budget exhausted');
        }
        const { serialized, contract } = loadDesign(root);
        if (sha256(JSON.stringify(contract)) !== s.contractSha) {
          return failHuman(root, s, 'Game design changed during run; manual review required');
        }
        // Reserve a call before invoking the model, so a crash cannot repeat an
        // unmetered model call automatically on recovery.
        let output = saved;
        if (!output) {
          s.modelCalls++;
          s.attempt++;
          s.generationReserved = true;
          appendLoopEvent(s, 'generating', 'Reserved model call ' + s.modelCalls);
          saveLoopState(root, s);
          output = await driver.generate({
            goal: s.goal, design: serialized, current: readLoopSource(root),
            failure: s.lastFailure || '', attempt: s.attempt,
            remainingTokens: s.tokenBudget - s.tokensUsed, signal,
          });
        }
        if (!Number.isSafeInteger(output.tokens) || output.tokens < 1 ||
            Buffer.byteLength(output.source) > CONFIG.forge.maxSourceBytes) {
          return failHuman(root, s, 'Invalid model usage or token budget exceeded');
        }
        if (output.tokens > s.tokenBudget - s.tokensUsed) {
          // The provider already produced (and billed) a complete source; keep it
          // as a reviewable candidate instead of discarding paid work, but stop
          // the loop rather than starting another budgeted call. The candidate is
          // written while the reservation is still valid, and the overage is
          // recorded separately so the checkpoint stays within its own invariant
          // (tokensUsed <= tokenBudget) and remains recoverable.
          const overage = output.tokens - (s.tokenBudget - s.tokensUsed);
          if (!saved && execution.getStore()) {
            fenced(root, () => store().rememberCandidate(key, s, output.source, output.tokens));
          }
          s.generationReserved = false;
          s.tokensUsed = s.tokenBudget;
          s.tokensOverBudget = (s.tokensOverBudget ?? 0) + overage;
          if (!wroteCandidate && !assertNoExternalEdits(root, s)) return s;
          if (!wroteCandidate) writeLoopSource(root, output.source);
          s.activeSha = sha256(output.source);
          return failHuman(root, s,
            'Model usage exceeded the reserved token budget by ' + overage + ' tokens; candidate saved for manual review');
        }
        const { source, tokens } = output;
        if (!saved && execution.getStore()) {
          fenced(root, () => store().rememberCandidate(key, s, source, tokens));
        }
        s.tokensUsed += output.tokens;
        s.generationReserved = false;
        if (signal?.aborted) return failHuman(root, s, 'Operation was cancelled after generation');
        if (Date.now() > Date.parse(s.deadlineAt)) return failHuman(root, s, 'Run deadline exceeded');
        try {
          parse(output.source, { ecmaVersion: 'latest', sourceType: 'module' });
        } catch (err) {
          s.lastFailure = 'Syntax validation failed: ' + (err instanceof Error ? err.message : String(err));
          appendLoopEvent(s, 'reviewing', s.lastFailure);
          break;
        }
        // A model cannot change arbitrary files: only a checked JS replacement.
        return fenced(root, () => {
          if (!wroteCandidate && !assertNoExternalEdits(root, s)) return s;
          if (s.initialInputsSha && inputsDigest(root, true) !== s.initialInputsSha) {
            return failHuman(root, s, 'Inputs changed during generation. Source was not replaced.');
          }
          if (!wroteCandidate) writeLoopSource(root, source);
          s.activeSha = sha256(source);
          appendLoopEvent(s, 'building', saved ? 'Recovered saved generation without a new model call' : 'Generated valid JavaScript; next build');
          saveLoopState(root, s);
          return s;
        });
      }
      case 'building': {
        s.buildId = s.inputsSha = s.htmlSha = s.reportId = s.reportPath = s.reportSha = undefined;
        const inputs = inputsDigest(root);
        const previous = fs.existsSync(validateWorkspacePath('output/latest.json', root, true))
          ? readLatestBuild(root)?.buildId ?? null : null;
        const build = await driver.build();
        if (build.success) {
          s.staged = !build.buildId || !!build.staged;
          s.previousBuildId = previous;
          s.inputsSha = inputs;
          s.htmlSha = sha256(build.html);
          // In-memory drivers can supply raw HTML without a persisted archive.
          s.buildId = build.buildId ?? fenced(root, () =>
            storeBuildArtifact(root, build.html, '2d', crypto.randomUUID(), false).buildId);
        }
        s.lastFailure = build.success ? undefined : (build.errors.join('; ').slice(0, 400) || 'Build failed');
        if (build.success) {
          appendLoopEvent(s, 'testing', 'Build succeeded');
        } else {
          appendLoopEvent(s, 'reviewing', 'Build failed: ' + s.lastFailure);
        }
        break;
      }
      case 'testing': {
        const { contract } = loadDesign(root);
        if (sha256(JSON.stringify(contract)) !== s.contractSha) {
          return failHuman(root, s, 'Design changed before testing');
        }
        const result = await driver.test(checkedHtml(root, s), contract, {
          taskId: s.id, attempt: s.attempt, sourceSha: s.activeSha,
        });
        if (signal?.aborted || Date.now() > Date.parse(s.deadlineAt)) {
          return failHuman(root, s, 'Test cancelled or run deadline exceeded');
        }
        if (!assertNoExternalEdits(root, s)) return s;
        checkedHtml(root, s);
        if (result.report.contractSha256 !== s.contractSha) {
          return failHuman(root, s, 'Test evidence contract digest does not match current GDD');
        }
        s.reportId = result.report.runId;
        s.reportPath = result.reportPath;
        if (s.buildId) {
          s.tests = [...(s.tests ?? []), { reportId: s.reportId, buildId: s.buildId, status: result.report.status }];
        }
        if (result.report.status === 'passed') {
          s.reportSha = reportDigest(root, s);
        }
        s.lastFailure = result.report.status === 'passed' ? undefined :
          (result.report.status + ': ' + result.summary).slice(0, 400);
        appendLoopEvent(s, 'reviewing', 'Playtest: ' + result.report.status);
        break;
      }
      case 'reviewing': {
        if (!s.lastFailure) {
          return fenced(root, () => {
            if (!s.reportSha || s.reportSha !== reportDigest(root, s)) {
              return failHuman(root, s, 'Test evidence changed before review. Verify again.');
            }
            // Read and hash the same bytes that are kept for editing this version.
            const snapshot = snapshotVersion(root, s);
            checkedHtml(root, s, snapshot.inputsSha);
            if (execution.getStore()) store().saveVersion(projectKey(root), snapshot);
            if (s.staged) {
              trackBuild(root, () => {
                activateCandidate(root, s.buildId!);
                return { success: true, buildId: s.buildId };
              });
              s.staged = false;
            }
            appendLoopEvent(s, 'awaiting-approval', 'Tests passed; human must approve, no automatic publish');
            saveLoopState(root, s);
            return s;
          });
        } else if (s.verifyOnly) {
          return failHuman(root, s, 'Verification failed. ' + s.lastFailure);
        } else if (s.lastFailure.startsWith('incomplete:')) {
          return failHuman(root, s, 'Unreliable test environment: ' + s.lastFailure);
        } else if (s.modelCalls >= s.maxModelCalls || s.tokensUsed >= s.tokenBudget) {
          return failHuman(root, s, 'Repair budget exhausted: ' + s.lastFailure);
        } else {
          appendLoopEvent(s, 'repairing', 'Failure evidence available for bounded retry');
        }
        break;
      }
      case 'repairing':
        appendLoopEvent(s, 'generating', 'Retry with failure context');
        break;
    }
    saveLoopState(root, s);
    return s;
  } catch (err) {
    if ((err as { dispatched?: unknown } | null)?.dispatched === false) {
      // Preflight rejection: no request left the process, so the reservation
      // is not an uncertain charge.
      s.generationReserved = false;
    }
    return failHuman(root, s, 'Stage failed: ' + (err instanceof Error ? err.message : String(err)));
  }
}
export function finishLoop(root: string, action: 'approve'|'cancel'): LoopState {
  const s = loadLoopState(root);
  if (!s) throw new Error('No saved loop');
  if (action === 'approve') {
    if (s.phase !== 'awaiting-approval') throw new Error('Approval requires passed tests');
    if (!assertNoExternalEdits(root, s)) return s;
    try {
      const html = checkedHtml(root, s);
      if (!s.buildId || s.staged || !s.reportId || s.lastFailure || !s.reportSha ||
          reportDigest(root, s) !== s.reportSha) {
        throw new Error('Missing or changed test evidence');
      }
      readBuildDownload(root, s.buildId, 'zip');
      const preview = validateWorkspacePath('output/index.html', root, true);
      if (!fs.lstatSync(preview).isFile() || fs.statSync(preview).size > CONFIG.build.maxHtmlBytes ||
          fs.readFileSync(preview, 'utf8') !== html) throw new Error('Preview changed');
    } catch {
      return failHuman(root, s, 'Build, source or test evidence changed. Verify again.');
    }
    s.acceptedBuildId = s.buildId;
    appendLoopEvent(s, 'accepted', 'User-approved verified game source');
  } else {
    if (s.phase === 'accepted') throw new Error('Approved runs cannot be cancelled');
    if (!assertNoExternalEdits(root, s)) return s;
    const baseline = fs.readFileSync(loopPaths(root).backup, 'utf8');
    if (sha256(baseline) !== s.baselineSha) {
      return failHuman(root, s, 'Baseline was tampered with; rollback blocked');
    }
    writeLoopSource(root, baseline);
    s.activeSha = s.baselineSha;
    appendLoopEvent(s, 'cancelled', 'Restored baseline game source');
  }
  saveLoopState(root, s);
  return s;
}
