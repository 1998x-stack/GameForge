import { visibleDurableBuild } from '@/lib/agent-loop/durable-verify';
import { agentSessions, readJsonl, jsonlExists } from '@/lib/session-store';
import type { AgentMessage } from '@/lib/agent/types';
import { existingWorkspaceRoot, projectDetails } from '@/lib/workspace/projects';
import { execSync } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import { NextResponse } from 'next/server';
import { hasSessionCapability } from '@/lib/session/capability';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatMessages(history: AgentMessage[]) {
  // Match only the contiguous tool replies for this turn. IDs may repeat in later turns.
  return history.flatMap((message, index) => {
    if (message.role !== 'assistant' && message.role !== 'user') return [];
    const build = message.tool_calls?.filter(call => call.name === 'build_game').at(-1);
    let buildResult: boolean | undefined;
    if (build?.id) {
      for (let i = index + 1; history[i]?.role === 'tool'; i++) {
        if (history[i].tool_call_id !== build.id) continue;
        const result = history[i].content;
        if (/^BUILD SUCCESS\b/.test(result)) buildResult = true;
        if (/^(BUILD (FAILED|CRASHED)\b|Error:)/.test(result)) buildResult = false;
        break;
      }
    }
    return [{
      role: message.role,
      content: message.content,
      tool_calls: message.tool_calls,
      reasoning_content: message.reasoning_content,
      buildResult,
    }];
  });
}

export async function GET(
  _request: Request,
  { params }: { params: { sessionId: string } },
) {
  const { sessionId } = params;

  // Validate sessionId format — prevent path traversal
  if (!UUID_RE.test(sessionId)) {
    return NextResponse.json({ error: 'Invalid session ID format' }, { status: 400 });
  }
  if (!hasSessionCapability(sessionId)) {
    return NextResponse.json({ error: 'Session capability required' }, { status: 403 });
  }

  const wsPath = existingWorkspaceRoot(sessionId);
  if (!wsPath) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  const history = jsonlExists(sessionId)
    ? await readJsonl(sessionId)
    : (agentSessions.get(sessionId)?.getHistory() ?? []);

  const messages = formatMessages(history);
  const toolCalls = history
    .filter((m) => m.role === 'assistant' && m.tool_calls)
    .flatMap((m) => (m.tool_calls as Array<{ name: string; arguments: Record<string, unknown> }>) ?? [])
    .map((tc) => ({ name: tc.name, arguments: tc.arguments }));

  let gameUrl: string | null = null;
  let gameFiles: string[] = [];
  let hasBuild = false;
  let hasTodo = false;
  let todoContent: string | null = null;
  let gitPagesUrl: string | null = null;

  const { title, surface, buildFailed, genre } = projectDetails(sessionId, wsPath);
  const outputPath = path.join(wsPath, 'output', 'index.html');
  try {
    if (!visibleDurableBuild(sessionId)?.buildId) await fs.access(outputPath);
    gameUrl = `/api/preview/${sessionId}`;
    hasBuild = true;
  } catch {
    // not built yet
  }

  try {
    const scriptsDir = path.join(wsPath, 'scripts');
    const files = await fs.readdir(scriptsDir);
    gameFiles = files.filter((f) => f.endsWith('.js'));
  } catch {
    // no scripts yet
  }

  try {
    const todoPath = path.join(wsPath, 'todo.md');
    await fs.access(todoPath);
    hasTodo = true;
    todoContent = await fs.readFile(todoPath, 'utf-8');
  } catch {
    // no todo.md
  }

  try {
    const remote = execSync('git remote get-url origin 2>/dev/null || true', {
      cwd: wsPath,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 3000,
    }).trim();
    if (remote) {
      const match = remote.match(/github\.com[:/](.+?)(?:\.git)?$/);
      if (match) {
        gitPagesUrl = `https://${match[1].split('/')[0]}.github.io/${match[1].split('/')[1]}`;
      }
    }
  } catch {
    // no git remote
  }

  let createdAt: string | null = null;
  try {
    const stat = await fs.stat(jsonlExists(sessionId) ? path.join(wsPath, 'session.jsonl') : wsPath);
    createdAt = stat.birthtime.toISOString();
  } catch {
    // Creation time is optional for legacy projects.
  }

  return NextResponse.json({
    sessionId,
    title,
    surface,
    buildFailed, genre,
    source: jsonlExists(sessionId) ? 'jsonl' : 'memory',
    createdAt,
    gameUrl,
    gameFiles,
    messages,
    toolCalls,
    hasBuild,
    hasTodo,
    todoContent,
    gitPagesUrl,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
