// Run from any directory. Only checked-in application areas are copied, never
// live projects, .next, .gameforge, .git or environment files.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const flags = new Set(process.argv.slice(2));
const usage = [
  'npm run test:all [-- --require-docker | --stress]',
  '  Default          Local checks plus Docker if AI_GAME_SANDBOX_IMAGE is pinned.',
  '  --require-docker Fail if no immutable local Docker image was configured.',
  '  --stress         Require Docker and run 100 restart and 100 takeover cycles.',
].join('\n');
if (flags.has('--help')) {
  console.log(usage);
  process.exit(0);
}
if ([...flags].some(f => !['--require-docker', '--stress'].includes(f))) {
  console.error(usage);
  process.exit(2);
}

const stress = flags.has('--stress');
const image = process.env.AI_GAME_SANDBOX_IMAGE || '';
const project = fileURLToPath(new URL('..', import.meta.url));
const deps = path.join(project, 'node_modules');
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) throw Error('GameForge needs Node.js >= 22.13');
if (!fs.existsSync(path.join(deps, 'next', 'package.json'))) throw Error('Run npm ci and npx playwright install chromium first');
if (!image && (stress || flags.has('--require-docker'))) {
  throw Error('Set AI_GAME_SANDBOX_IMAGE to the immutable local image ID. See docs/local-delivery.md.');
}

const env = { NEXT_TELEMETRY_DISABLED: '1', AI_GAME_SESSION_SECRET: randomUUID() };
for (const [key, value] of Object.entries(process.env)) {
  if (/^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TEMP|TMP|LANG|LC_.+|TZ|TERM|CI|XDG_.+|PLAYWRIGHT_.+|DOCKER_.+|SystemRoot|USERPROFILE|LOCALAPPDATA)$/i.test(key)) {
    env[key] = value;
  }
}
if (image) {
  if (!/^(?:sha256:[0-9a-f]{64}|[a-z0-9][a-z0-9./_:-]*@sha256:[0-9a-f]{64})$/.test(image)) {
    throw Error('AI_GAME_SANDBOX_IMAGE must be an immutable SHA-256 reference, not a tag.');
  }
  const check = spawnSync('docker', ['image', 'inspect', '--format={{.Id}}', image], { env, encoding: 'utf8', timeout: 15000 });
  if (check.status !== 0 || !check.stdout.trim()) {
    throw Error('Cannot inspect the pinned local worker. Check the Docker daemon and build sandbox/Dockerfile.');
  }
  console.log('Local worker', check.stdout.trim());
} else {
  console.warn('Docker checks excluded. Use --require-docker for complete verification.');
}

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gameforge-verify-'));
const results = [];
const started = Date.now();
const npm = process.env.npm_execpath ? [process.execPath, process.env.npm_execpath] : ['npm'];
const exclude = new Set(['node_modules', '.next', '.gameforge', '.git', 'user_space', '.DS_Store',
  'AGENTS.md', 'INDEX.md', 'DIRECTORY.md']);
const workerEnv = { AI_GAME_SANDBOX_IMAGE: image, AI_GAME_SANDBOX_MODE: 'required' };

function step(title, [command, ...args], extra = {}) {
  console.log('\n== ' + title + ' ==');
  const start = Date.now();
  const child = spawnSync(command, args, { cwd, env: { ...env, ...extra }, stdio: 'inherit' });
  results.push({ check: title, result: child.status === 0 ? 'passed' : 'failed', seconds: ((Date.now() - start) / 1000).toFixed(1) });
  if (child.error) throw child.error;
  if (child.status !== 0) throw Error(title + ' failed (' + (child.signal || child.status) + ')');
}

try {
  for (const name of [
    'contracts', 'verifier', 'app', 'components', 'lib', 'public', 'workspace', 'vendor', 'sandbox', 'scripts', '__tests__',
    'package.json', 'package-lock.json', 'next.config.js', 'instrumentation.ts', 'tsconfig.json',
    'postcss.config.js', 'tailwind.config.ts', 'vitest.config.ts', '.eslintrc.json',
  ]) {
    fs.cpSync(path.join(project, name), path.join(cwd, name), {
      recursive: true,
      filter: file => !exclude.has(path.basename(file)) && !path.basename(file).startsWith('.env')
        && !fs.lstatSync(file).isSymbolicLink(),
    });
  }
  fs.symlinkSync(fs.realpathSync(deps), path.join(cwd, 'node_modules'), 'junction');
  step('TypeScript', [...npm, 'run', 'typecheck']);
  step('ESLint', [...npm, 'run', 'lint']);
  step('Vitest', [...npm, 'test']);
  step('Chromium workflows and gameplay', [...npm, 'run', 'test:browser']);
  step('Development interruption recovery', [process.execPath, 'scripts/studio-recovery-smoke.mjs', '2']);
  step('Production build', [...npm, 'run', 'build']);
  step('3D interrupted builds and saves', [process.execPath, 'scripts/projects-smoke.mjs', '--scene-recovery']);
  step('Production restarts and refusal without a worker',
    [process.execPath, 'scripts/projects-smoke.mjs', stress ? '100' : '5']);
  if (image) {
    step('Docker isolation and starters', [...npm, 'run', 'test:docker'], workerEnv);
    step('Production approval and downloads', [process.execPath, 'scripts/projects-smoke.mjs', '1'], workerEnv);
    step('Competing production workers',
      [process.execPath, 'scripts/studio-recovery-smoke.mjs', stress ? '100' : '2', '--production', '--contend'], workerEnv);
  } else {
    results.push({ check: 'Docker isolation, approval and takeover', result: 'SKIPPED', seconds: '-' });
  }
} finally {
  console.table(results);
  console.log('Total seconds', ((Date.now() - started) / 1000).toFixed(1));
  fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
}
