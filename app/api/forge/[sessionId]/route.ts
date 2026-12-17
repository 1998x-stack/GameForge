import { imageReference, sandboxMode } from '@/lib/sandbox/runner';
import fs from 'fs';
import path from 'path';
import { CONFIG } from '@/lib/config';
import { hasSessionCapability } from '@/lib/session/capability';
import { existingWorkspaceRoot } from '@/lib/workspace/projects';
import { validateBaseUrl, validateWorkspacePath } from '@/lib/security/validation';
import { executeHumanLoopDecision, isRunning, launchRun, stopRun } from '@/lib/agent-loop/service';
import { isTerminal, loadLoopState, readLoopSource, recentRuns } from '@/lib/agent-loop/state';
import { parseGameDesignDocument } from '@/lib/game-design/gdd';
import { compileGameDesign } from '@/lib/game-design/compiler';
import { loadGameTemplate } from '@/lib/game-design/registry';
import type { QualityReport } from '@/lib/runtime/quality-evaluator';
import { approveDurableVerify, cancelDurableVerify, durableMetadata, durableReport, durableQueuePaused, durableVerifyEnabled, enqueueDurableVerify, readDurableProject } from '@/lib/agent-loop/durable-verify';

type Context = { params: { sessionId: string } };
const json = (data: unknown, status = 200) => Response.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});
const error = (message: string, status = 409) => json({ error: message }, status);

function authorize(request: Request, id: string) {
  if (!CONFIG.validation.uuidPattern.test(id)) return error('Invalid project', 400);
  if (!hasSessionCapability(id)) return error('Project access required', 403);
  if (request.method === 'POST') {
    const url = new URL(request.url);
    const protocol = request.headers.get('x-forwarded-proto')?.split(',')[0].trim() || url.protocol.slice(0, -1);
    if (request.headers.get('origin') !== protocol + '://' + (request.headers.get('host') || url.host) ||
        request.headers.get('sec-fetch-site') === 'cross-site') return error('Invalid origin', 403);
  }
  const root = existingWorkspaceRoot(id);
  if (!root) return error('Project unavailable', 404);
  for (const name of ['scripts/game.js', 'game.design.json', 'output/agent-loop/state.json',
    'output/agent-loop/baseline-game.js']) validateWorkspacePath(name, root, true);
  return root;
}

function readJson(file: string, limit: number) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid evidence file');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export async function GET(request: Request, { params }: Context) {
  try {
    const root = authorize(request, params.sessionId);
    if (typeof root !== 'string') return root;
    const args = new URL(request.url).searchParams;
    const reportId = args.get('report');
    if (reportId) {
      if (!CONFIG.validation.uuidPattern.test(reportId)) return error('Invalid report', 400);
      const persisted = durableReport(params.sessionId, reportId);
      if (persisted) return args.has('screenshot') ? error('Screenshot unavailable', 404) : json(persisted);
      const filename = validateWorkspacePath('output/playtests/' + reportId + '.json', root, true);
      const evidence = readJson(filename, CONFIG.forge.maxReportBytes) as QualityReport;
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
      hasSource:!!readLoopSource(root).trim(), design:design && {title:design.title,acceptance:design.acceptance,coverage:compileGameDesign(design).coverage} });
    const state = loadLoopState(root);
    let report: QualityReport | null = null;
    if (state?.reportId && CONFIG.validation.uuidPattern.test(state.reportId)) {
      const file = validateWorkspacePath('output/playtests/' + state.reportId + '.json', root, true);
      if (fs.existsSync(file)) {
        const candidate = readJson(file, CONFIG.forge.maxReportBytes);
        if (candidate.runId === state.reportId && candidate.gameSha256 === state.htmlSha && candidate.contractSha256 === state.contractSha) {
          report = candidate;
        }
      }
    }
    return json({
      state, history: recentRuns(root), running: isRunning(root), hasSource: !!readLoopSource(root).trim(), report,
      design: design && { title: design.title, acceptance: design.acceptance,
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
    const body = await request.json();
    const { action } = body;
    const durable = durableMetadata(params.sessionId);
    const state = durable ? null : loadLoopState(root);
    if (durable || (durableVerifyEnabled() && action==='verify')) {
      if (!durableVerifyEnabled() || durableQueuePaused()) return error('Durable Verify is paused.',503);
      if (action==='verify') {
        if (!durable && ((state?.id??null)!==body.runId || (state && !isTerminal(state.phase)) || isRunning(root))) return error('Finish the legacy run first.');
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
    if ((state?.id ?? null) !== body.runId) return error('Run changed. Refresh before continuing.');
    if (action === 'stop') {
      stopRun(root);
      return json({ stopping: true });
    }
    if (isRunning(root)) return error('This project is already running.');
    if (action === 'approve' || action === 'cancel') {
      if (!state || (action === 'approve' && body.reviewed !== true)) return error('Review required.');
      const result = JSON.parse(executeHumanLoopDecision(root, action));
      return json(result);
    }
    if (action === 'prepare') {
      if (state && !isTerminal(state.phase)) return error('Finish the active run first.');
      const scaffold = path.join(process.cwd(), 'workspace');
      if (!CONFIG.forge.templates.includes(body.template)) return error('Unknown template', 400);
      const { design } = loadGameTemplate(scaffold, body.template);
      const file = path.join(root, 'game.design.json');
      const source = path.join(root, 'scripts/game.js');
      if (fs.existsSync(file)) return error('Design already exists.');
      const seedSource = !fs.existsSync(source) && !fs.readdirSync(path.dirname(source))
        .some(name => name.endsWith('.js') && name !== 'utils.js');
      fs.writeFileSync(file, JSON.stringify(design, null, 2), { flag: 'wx' });
      if (seedSource) {
        fs.copyFileSync(path.join(scaffold, 'templates', design.genre, 'game.js'), source,
          fs.constants.COPYFILE_EXCL);
      }
      return json({ seedSource });
    }
    if (!['verify', 'develop', 'resume'].includes(action)) return error('Unknown action', 400);
    // Fail before reserving a paid call or modifying editable source.
    try {
      if (sandboxMode() === 'required') imageReference(process.env.AI_GAME_SANDBOX_IMAGE);
    } catch {
      return error('Isolated testing unavailable. Configure a pinned Docker image before starting.', 503);
    }
    const verify = action === 'verify' || (action === 'resume' && state?.verifyOnly);
    if (verify && !readLoopSource(root).trim()) return error('Save scripts/game.js before verifying.');
    const { apiKey, model, baseUrl } = body;
    if (!verify && (typeof apiKey !== 'string' || !apiKey.trim() || apiKey.length > 512 ||
        typeof model !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/.test(model))) {
      return error('Configure DeepSeek in Settings.', 400);
    }
    const id = launchRun(root, {
      mode: action, goal: body.goal,
      config: verify ? undefined : {
        provider: 'deepseek', apiKey, model,
        baseUrl: validateBaseUrl(baseUrl || CONFIG.providers.deepseek.defaultBaseUrl,
          CONFIG.providers.allowedBaseHosts),
      },
    });
    return json({ id }, 202);
  } catch (failure) {
    if (failure instanceof Error && failure.message==='Verify queue capacity exceeded') return error('Verify queue capacity exceeded. Try again after existing tasks finish.',429);
    if (failure instanceof Error && failure.message==='Durable Verify queue is paused') return error('Durable Verify is paused.',503);
    return error('Action unavailable. Check the design, run status and model settings.');
  }
}
