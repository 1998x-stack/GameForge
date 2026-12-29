import { imageReference } from '@/lib/sandbox/runner';
import { CommandError, executeCommand } from '@/lib/agent-loop/commands';
import { currentStore, projectKey } from '@/lib/agent-loop/job-store';
import fs from 'fs';
import path from 'path';
import { CONFIG } from '@/lib/config';
import { projectRequestGuard } from '@/lib/security/request';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';
import { validateWorkspacePath } from '@/lib/security/validation';
import { isRunning } from '@/lib/agent-loop/service';
import { isTerminal, loadLoopState, readLoopSource, recentRuns, sha256 } from '@/lib/agent-loop/state';
import { parseGameDesignDocument } from '@/lib/game-design/gdd';
import { compileGameDesign } from '@/lib/game-design/compiler';
import type { QualityReport } from '@/lib/runtime/quality-evaluator';
import { approveDurableVerify, cancelDurableVerify, durableMetadata, durableReport, durableQueuePaused, durableVerifyEnabled, enqueueDurableVerify, readDurableProject } from '@/lib/agent-loop/durable-verify';

type Context = { params: { sessionId: string } };
const json = (data: unknown, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});
const error = (message: string, status = 409) => json({ error: message }, status);

function authorize(request: Request, id: string) {
  const rejected = projectRequestGuard(request, id, request.method === 'POST');
  if (rejected) return rejected;
  const root = existingWorkspaceRoot(id);
  if (!root) return error('Project unavailable', 404);
  for (const name of ['scripts/game.js', 'game.design.json', 'output/agent-loop/state.json',
    'output/agent-loop/baseline-game.js']) validateWorkspacePath(name, root, true);
  return root;
}

function readJson(file: string, limit: number, digest?: string) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid evidence file');
  const raw = fs.readFileSync(file, 'utf8');
  if (digest && sha256(raw) !== digest) throw new Error('Evidence changed');
  return JSON.parse(raw);
}

export async function GET(request: Request, { params }: Context) {
  try {
    const root = authorize(request, params.sessionId);
    if (typeof root !== 'string') return root;
    const state = loadLoopState(root);
    const args = new URL(request.url).searchParams;
    const reportId = args.get('report');
    if (reportId) {
      if (!CONFIG.validation.uuidPattern.test(reportId)) return error('Invalid report', 400);
      const persisted = durableReport(params.sessionId, reportId);
      if (persisted) return args.has('screenshot') ? error('Screenshot unavailable', 404) : json(persisted);
      const filename = validateWorkspacePath('output/playtests/' + reportId + '.json', root, true);
      const evidence = readJson(filename, CONFIG.forge.maxReportBytes,
        state?.reportId === reportId ? state.reportSha : undefined) as QualityReport;
      if (evidence.runId !== reportId) return error('Evidence unavailable', 404);
      const scenario = args.get('screenshot');
      if (!scenario) return json(evidence);
      const relative = 'output/playtests/' + reportId + '-' + scenario + '.jpg';
      if (!/^[a-z0-9_-]{1,64}$/i.test(scenario) ||
          !evidence.scenarios.some(s => s.id === scenario && s.screenshot === relative)) {
        return error('Screenshot unavailable', 404);
      }
      const file = validateWorkspacePath(relative, root, true);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > CONFIG.forge.maxScreenshotBytes) return error('Invalid screenshot', 404);
      return new Response(fs.readFileSync(file), { headers: {
        'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
      } });
    }
    const designFile = path.join(root, 'game.design.json');
    const design = fs.existsSync(designFile)
      ? parseGameDesignDocument(readJson(designFile, CONFIG.forge.maxDesignBytes)) : null;
    const durable = readDurableProject(params.sessionId);
    if (durable) return json({ ...durable, history:[...durable.history,...recentRuns(root)],
      versions: [], sourceRevision: sha256(readLoopSource(root)), jobStatus: durable.running ? 'running' : 'idle',
      sourceChanged: durable.state.activeSha !== sha256(readLoopSource(root)),
      hasSource:!!readLoopSource(root).trim(), design:design && {title:design.title,genre:design.genre,controls:design.controls,acceptance:design.acceptance,coverage:compileGameDesign(design).coverage} });
    let report: QualityReport | null = null;
    if (state?.reportId && CONFIG.validation.uuidPattern.test(state.reportId)) {
      const file = validateWorkspacePath('output/playtests/' + state.reportId + '.json', root, true);
      try {
        const candidate = readJson(file, CONFIG.forge.maxReportBytes, state.reportSha);
        if (candidate.runId === state.reportId && candidate.gameSha256 === state.htmlSha &&
            candidate.contractSha256 === state.contractSha && Array.isArray(candidate.scenarios) &&
            candidate.scenarios.every((item: QualityReport['scenarios'][number]) =>
              item && Array.isArray(item.checks) && Array.isArray(item.pageErrors))) {
          report = candidate;
        }
      } catch { /* Keep the recovery UI available if test evidence is missing. */ }
    }
    const source = readLoopSource(root);
    const job = currentStore()?.job(projectKey(root));
    return json({
      versions: currentStore()?.versions(projectKey(root), state?.acceptedBuildId) ?? [],
      jobStatus: job?.status ?? 'idle',
      lastHeartbeat: job?.status === 'running' ? new Date(job.updated).toISOString() : undefined,
      execution: job?.epoch,
      state, history: recentRuns(root), running: isRunning(root), hasSource: !!source.trim(), report,
      sourceChanged: !!state && state.activeSha !== sha256(source), sourceRevision: sha256(source),
      design: design && { title: design.title, genre: design.genre, controls: design.controls, acceptance: design.acceptance,
        coverage: compileGameDesign(design).coverage },
    });
  } catch {
    return error('Unable to read workflow. Check game.design.json and saved evidence.');
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const root = authorize(request, params.sessionId);
    if (typeof root !== 'string') return root;
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return error('Expected action object', 400);
    const { action } = body;
    const durable = durableMetadata(params.sessionId);
    const state = durable ? null : loadLoopState(root);
    if (durable || (durableVerifyEnabled() && action==='verify')) {
      if (!durableVerifyEnabled() || durableQueuePaused()) return error('Durable Verify is paused.',503);
      if (action==='verify') {
        if (!durable && ((state?.id??null)!==body.runId || (state && !isTerminal(state.phase)) || isRunning(root))) return error('Finish the legacy run first.');
        if (body.sourceRevision !== undefined && body.sourceRevision !== sha256(readLoopSource(root))) return error('Source changed. Refresh before verifying.');
        try { imageReference(process.env.AI_GAME_SANDBOX_IMAGE); }
        catch { return error('Isolated testing unavailable. Configure a pinned Docker image before starting.',503); }
        if (typeof body.commandId!=='string' || !('expectedDurableRunId' in body) || !('expectedRevision' in body)) return error('Refresh for durable command identity.',400);
        const started=enqueueDurableVerify(params.sessionId,root,body.commandId,body.expectedDurableRunId,body.expectedRevision);
        return json({id:started.runId},202);
      }
      if (action==='approve') {
        if (body.reviewed!==true) return error('Review required.');
        return json(approveDurableVerify(params.sessionId,root,body));
      }
      if (action==='stop' || action==='cancel') return json(cancelDurableVerify(params.sessionId,body));
      return error('Durable Verify owns this project. Automatic recovery needs no resume command; development is not enabled yet.');
    }
    const result = executeCommand(root, body);
    return json(result.body, result.status);
  } catch (failure) {
    if (failure instanceof CommandError) return error(failure.message, failure.status);
    if (failure instanceof Error && failure.message==='Verify queue capacity exceeded') return error('Verify queue capacity exceeded. Try again after existing tasks finish.',429);
    if (failure instanceof Error && failure.message==='Durable Verify queue is paused') return error('Durable Verify is paused.',503);
    return error('Action unavailable. Check the design, run status and model settings.');
  }
}
