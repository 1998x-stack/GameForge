import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { validateWorkspacePath } from '@/lib/security/validation';
import { store } from '@/lib/agent-loop/job-store';
import { recoverPublication } from '@/lib/build/publication';
import { readBuildDownload, readLatestBuild, readSceneSnapshot, storeBuildArtifact } from '@/lib/build/artifacts';
import { inspectLevel, UnplayableLevelError } from './checks';
import { compileScene3DOffline } from './offline';
import { MAX_SCENE_BYTES, parseScene3D, starterScene3D, type Scene3D } from './model';

const FILENAME = 'scene3d.json';
const sha256 = (data: string) => crypto.createHash('sha256').update(data).digest('hex');

export class Scene3DConflictError extends Error {
  constructor() { super('3D scene changed in another tab; reload before saving'); }
}
function safeFile(root: string, name: string): string {
  const filename = validateWorkspacePath(name, root, true);
  // Also reject dangling symlinks (existsSync follows and hides them).
  try {
    if (fs.lstatSync(filename).isSymbolicLink()) throw new Error('Scene files cannot be symlinks');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return filename;
}
function readRaw(root: string): string | null {
  const filename = safeFile(root, FILENAME);
  if (!fs.existsSync(filename)) return null;
  if (!fs.lstatSync(filename).isFile()) throw new Error('Invalid 3D scene file type');
  if (fs.statSync(filename).size > MAX_SCENE_BYTES) throw new Error('Scene exceeds size limit');
  return fs.readFileSync(filename, 'utf8');
}
export function loadScene3D(root: string): { scene: Scene3D; revision: string } {
  recoverPublication(root);
  const raw = readRaw(root);
  return { scene: raw === null ? starterScene3D() : parseScene3D(JSON.parse(raw)),
    revision: sha256(raw ?? '') };
}
/** Exclusive lock + compare-and-swap + atomic rename avoids stale-tab lost updates. */
function writeScene<T>(root: string, raw: unknown, expected: string,
  commit: (scene: Scene3D, data: string, filename: string) => T) {
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error('Scene revision must be a SHA-256 digest');
  }
  const scene = parseScene3D(raw);
  const data = JSON.stringify(scene, null, 2) + '\n';
  if (Buffer.byteLength(data, 'utf8') > MAX_SCENE_BYTES) throw new Error('Scene exceeds size limit');
  const filename = safeFile(root, FILENAME);
  return store().transaction(() => {
    // An older server may still own its lock. New writers share the SQLite
    // lock with publication and lose it automatically on process exit.
    if (fs.existsSync(safeFile(root, 'scene3d.lock'))) throw new Scene3DConflictError();
    recoverPublication(root);
    if (sha256(readRaw(root) ?? '') !== expected) throw new Scene3DConflictError();
    const result = commit(scene, data, filename);
    return { scene, revision: sha256(data), ...result };
  });
}

export function saveScene3D(root: string, raw: unknown, expected: string) {
  return writeScene(root, raw, expected, (_scene, data, filename) => {
    const temp = safeFile(root, 'scene3d.' + crypto.randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, filename);
    } finally {
      if (fs.existsSync(temp)) fs.rmSync(temp, { force: true });
    }
    return {};
  });
}

/** Hold the revision check through publication. Failed builds must not save drafts. */
export function buildScene3D(root: string, raw: unknown, expected: string) {
  return writeScene(root, raw, expected, (scene, data) => {
    const issues = inspectLevel(scene);
    if (issues.some(i => i.severity === 'error')) throw new UnplayableLevelError(issues);
    const html = compileScene3DOffline(scene);
    if (expected === sha256(data)) {
      // Repeated Export must not fill the version list with identical files.
      // The runtime, live preview, saved scene and both downloads must agree.
      try {
        const latest = readLatestBuild(root);
        const index = safeFile(root, 'output/index.html');
        if (latest?.sceneSha256 === expected && latest.htmlSha256 === sha256(html) &&
            fs.lstatSync(index).isFile() && fs.statSync(index).size === latest.htmlBytes &&
            fs.readFileSync(index, 'utf8') === html) {
          readSceneSnapshot(root, latest.buildId);
          readBuildDownload(root, latest.buildId, 'html');
          readBuildDownload(root, latest.buildId, 'zip');
          return { buildId: latest.buildId, issues, success: true, reused: true };
        }
      } catch { /* A missing or damaged archive needs a new version. */ }
    }
    const artifact = storeBuildArtifact(root, html, 'threejs', crypto.randomUUID(), true, data);
    return { buildId: artifact.buildId, issues, success: true, reused: false };
  });
}

export function loadSceneVersion(root: string, buildId: string) {
  const { scene } = readSceneSnapshot(root, buildId);
  readBuildDownload(root, buildId, 'html');
  return { buildId, scene: parseScene3D(scene) };
}

export function listSceneVersions(root: string) {
  recoverPublication(root);
  const folder = safeFile(root, 'output/builds');
  if (!fs.existsSync(folder)) return [];
  const versions: { buildId: string; title: string; createdAt: string }[] = [];
  for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!item.isDirectory()) continue;
    try {
      const { scene, manifest } = readSceneSnapshot(root, item.name);
      if (typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt))) continue;
      versions.push({ buildId: manifest.buildId, title: parseScene3D(scene).title, createdAt: manifest.createdAt });
    } catch { /* 2D, legacy and incomplete archives are not editable 3D versions. */ }
  }
  return versions.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
}
/** Writes only the dedicated game output, never the agent's source files. */
export function writeScene3DPreview(root: string, html: string): void {
  const dir = validateWorkspacePath('output', root, true);
  if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) {
    throw new Error('Workspace output directory is unavailable');
  }
  const filename = safeFile(root, 'output/index.html');
  const temporary = safeFile(root, 'output/.scene3d-' + crypto.randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temporary, html, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, filename);
  } finally {
    if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
  }
}
