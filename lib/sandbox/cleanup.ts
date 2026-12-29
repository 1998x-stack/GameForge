import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { store, type JobStore } from '@/lib/agent-loop/job-store';
import { CONFIG } from '@/lib/config';

export const sandboxLabel = 'dev.gameforge.sandbox';
export const sandboxDirectory = (run: string) => path.join(fs.realpathSync(os.tmpdir()), 'ai-game-sandbox-' + run);
const exec = promisify(execFile);
async function docker(args: string[]) {
  const { stdout } = await exec('docker', args, { timeout: CONFIG.sandbox.cleanupTimeoutMs, maxBuffer: 256_000 });
  return stdout.trim();
}

function abandoned(pid: number) {
  if (pid === 0) return true; // the original CLI already reported an error
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); }
  catch (err) { return (err as NodeJS.ErrnoException).code === 'ESRCH'; }
  return false;
}

// Only the dedicated folder for this exact UUID can be reclaimed. Never
// follow a symlink, expand a path from the DB, or erase unexpected files.
function removeInput(run: string, recorded: string) {
  const dir = sandboxDirectory(run);
  if (dir !== recorded) return false;
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return true;
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) return false;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  if (entries.some(entry => entry.name !== 'input' || !entry.isDirectory())) return false;
  if (entries.length) {
    const input = path.join(dir, 'input');
    const jobs = fs.readdirSync(input, { withFileTypes: true });
    if (jobs.some(item => item.name !== 'job.json' || !item.isFile())) return false;
    if (jobs.length) fs.rmSync(path.join(input, 'job.json'), { force: true });
    fs.rmdirSync(input);
  }
  fs.rmdirSync(dir);
  return true;
}

// Docker's --rm runs on exit. SIGKILL between create and start leaves
// a container that has never run and will never reach the exit handler.
export async function reclaimSandboxes(db: JobStore, command = docker, now = Date.now()) {
  const stale = db.sandboxRuns().filter(row => CONFIG.validation.uuidPattern.test(row.run) &&
    now - row.started >= CONFIG.sandbox.cleanupGraceMs && abandoned(row.pid) &&
    row.directory === sandboxDirectory(row.run));
  if (!stale.length) return;
  const list = await command(['ps', '--all', '--no-trunc', '--filter', 'label=' + sandboxLabel,
    '--format', '{{.ID}} {{.Names}} {{.State}} {{.Label "' + sandboxLabel + '"}}']);
  const entries = list.split('\n').map(line => line.split(' '));
  for (const { run, directory } of stale) {
    const name = 'ai-game-' + run.replace(/-/g, '');
    const container = entries.find(([, candidate]) => candidate === name);
    if (container) {
      const [id, , state, label] = container;
      if (state !== 'created' || label !== name || !/^[a-f0-9]{64}$/.test(id)) continue;
      // A concurrent start or takeover cannot be killed by a non-forced rm.
      await command(['rm', id]);
    }
    if (removeInput(run, directory)) db.forgetSandbox(run);
  }
}

let active = false;
export async function recoverSandboxRuns() {
  if (active) return;
  active = true;
  try { await reclaimSandboxes(store()); }
  finally { active = false; }
}
