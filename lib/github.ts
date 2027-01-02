// ═════════════════════════════════════════════════════════════
// Publish compiled games through an isolated temporary repository
// ═════════════════════════════════════════════════════════════
import { execFileSync } from 'child_process';
import { existsSync, lstatSync, readFileSync, chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import * as path from 'path';
import { validateRepoName, validateWorkspacePath } from '@/lib/security/validation';

interface GitHubPushResult {
  success: boolean;
  repoUrl?: string;
  pagesUrl?: string;
  error?: string;
}

function withGitToken<T>(workspacePath: string, token: string, action: (env: NodeJS.ProcessEnv) => T): T {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ai-game-askpass-'));
  const askpass = path.join(dir, 'askpass.cjs');
  writeFileSync(askpass, '#!/usr/bin/env node\nprocess.stdout.write(/username/i.test(process.argv[2] || "") ? "x-access-token" : (process.env.AI_GAME_GIT_TOKEN || ""));\n', { mode: 0o700 });
  chmodSync(askpass, 0o700);
  try {
    return action({
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: askpass,
      AI_GAME_GIT_TOKEN: token,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_NOGLOBAL: '1',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function gitExec(args: string[], cwd: string, token?: string): string {
  const run = (env?: NodeJS.ProcessEnv) => execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 30_000,
    env,
  }).trim();
  return token ? withGitToken(cwd, token, run) : run();
}

async function createRepoApi(
  token: string,
  repoName: string,
  isPrivate: boolean,
): Promise<{ html_url: string; full_name: string }> {
  const res = await fetch('https://api.github.com/user/repos', {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({
      name: repoName,
      private: isPrivate,
      auto_init: false,
      description: 'Game built with AI Game Studio',
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`GitHub API error (create repo): ${res.status} ${body}`);
  }

  return res.json();
}

async function enablePagesApi(
  token: string,
  owner: string,
  repo: string,
): Promise<string> {
  const res = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/pages`,
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({
        source: { branch: 'main', path: '/' },
      }),
    },
  );

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`GitHub API error (enable pages): ${res.status} ${body}`);
  }

  const data = await res.json();
  return data.html_url as string;
}

async function getPagesUrlApi(
  token: string,
  owner: string,
  repo: string,
): Promise<string | null> {
  try {
    const res = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/pages`,
      {
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      },
    );
    if (!res.ok) return null;
    const data = await res.json();
    return data.html_url as string;
  } catch {
    return null;
  }
}

/**
 * Publish only the built game, not the whole session workspace. The old
 * implementation pushed source/scaffold files and left output/index.html
 * ignored by Git, so Pages often had no root index.html to serve.
 */
export async function githubPush(
  workspacePath: string,
  token: string,
  repoName?: string,
  isPrivate: boolean = false,
): Promise<GitHubPushResult> {
  let outputPath: string;
  try {
    outputPath = validateWorkspacePath('output/index.html', workspacePath, true);
    if (!existsSync(outputPath) || !lstatSync(outputPath).isFile()) {
      return { success: false, error: 'No built game found. Build a game first.' };
    }
  } catch {
    return { success: false, error: 'Invalid game output path or symbolic link' };
  }
  const name = validateRepoName(repoName || `ai-game-${Date.now()}`);
  const publishDir = mkdtempSync(path.join(os.tmpdir(), 'ai-game-publish-'));
  try {
    // This temporary repository deliberately contains only one public file.
    writeFileSync(path.join(publishDir, 'index.html'), readFileSync(outputPath));
    gitExec(['init', '-b', 'main'], publishDir);
    gitExec(['config', 'user.name', 'AI Game Studio'], publishDir);
    gitExec(['config', 'user.email', 'agent@ai-game.local'], publishDir);
    gitExec(['add', 'index.html'], publishDir);
    gitExec(['commit', '-m', 'Publish playable game'], publishDir);
    return await pushWithApi(publishDir, token, name, isPrivate);
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Game publishing failed' };
  } finally {
    rmSync(publishDir, { recursive: true, force: true });
  }
}

async function pushWithApi(
  workspacePath: string,
  token: string,
  repoName: string,
  isPrivate: boolean,
): Promise<GitHubPushResult> {
  const { full_name } = await createRepoApi(token, repoName, isPrivate);

  const remote = `https://github.com/${full_name}.git`;
  try { gitExec(['remote', 'remove', 'origin'], workspacePath); } catch { /* no existing remote */ }
  gitExec(['remote', 'add', 'origin', remote], workspacePath);
  gitExec(['push', '-u', 'origin', 'main'], workspacePath, token);

  const [owner, repo] = full_name.split('/');
  let pagesUrl: string | undefined;
  try {
    pagesUrl = await enablePagesApi(token, owner, repo);
  } catch {
    const existing = await getPagesUrlApi(token, owner, repo);
    if (!existing) {
      return {
        success: false,
        repoUrl: `https://github.com/${full_name}`,
        error: 'Game was pushed, but GitHub Pages could not be enabled or verified. Check the repository Pages settings.',
      };
    }
    pagesUrl = existing;
  }

  return {
    success: true,
    repoUrl: `https://github.com/${full_name}`,
    pagesUrl,
  };
}
