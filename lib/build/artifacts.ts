import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { CONFIG } from '@/lib/config';
import { MAX_SCENE_BYTES } from '@/lib/scene3d/model';
import { validateWorkspacePath } from '@/lib/security/validation';
import { zipFiles } from './zip';
import { publishBuildFiles, recoverPublication } from './publication';

export type GameEngine = '2d' | 'threejs';
export interface GameBuildManifest {
  schemaVersion: 1;
  buildId: string;
  engine: GameEngine;
  createdAt: string;
  htmlBytes: number;
  htmlSha256: string;
  offline: boolean;
  sceneSha256?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const digest = (value: Buffer) => crypto.createHash('sha256').update(value).digest('hex');

function workspaceFile(root: string, name: string): string {
  // The write validator also rejects existing symlink segments for downloads.
  return validateWorkspacePath(name, root, true);
}
function regularFile(root: string, name: string): string {
  const filename = workspaceFile(root, name);
  if (!fs.lstatSync(filename).isFile()) throw new Error('Build artifact is not a regular file');
  return filename;
}
function requireOutput(root: string): void {
  const output = workspaceFile(root, 'output');
  if (!fs.lstatSync(output).isDirectory()) throw new Error('Workspace output directory is unavailable');
}
function buildDir(root: string, buildId: string): string {
  if (!UUID.test(buildId)) throw new Error('Invalid build ID');
  return workspaceFile(root, 'output/builds/' + buildId);
}
function manifestFile(root: string, buildId: string): GameBuildManifest {
  if (!UUID.test(buildId)) throw new Error('Invalid build ID');
  const file = regularFile(root, 'output/builds/' + buildId + '/manifest.json');
  if (fs.statSync(file).size > 4096) throw new Error('Invalid build manifest');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as GameBuildManifest;
  if (manifest.schemaVersion !== 1 || manifest.buildId !== buildId ||
      !/^[a-f0-9]{64}$/.test(manifest.htmlSha256) ||
      !Number.isSafeInteger(manifest.htmlBytes) || manifest.htmlBytes < 0 ||
      manifest.htmlBytes > CONFIG.build.maxHtmlBytes ||
      !['2d', 'threejs'].includes(manifest.engine) ||
      (manifest.sceneSha256 !== undefined &&
        (manifest.engine !== 'threejs' || !/^[a-f0-9]{64}$/.test(manifest.sceneSha256)))) {
    throw new Error('Invalid build manifest');
  }
  return manifest;
}

/** Materialize immutable, versioned HTML + ZIP from the exact successfully built HTML. */
export function storeBuildArtifact(
  root: string, html: string, engine: GameEngine, buildId = crypto.randomUUID(), activate = true,
  sceneJson?: string,
): GameBuildManifest {
  if (!UUID.test(buildId)) throw new Error('Invalid build ID');
  if (engine !== '2d' && engine !== 'threejs') throw new Error('Unknown game engine');
  requireOutput(root);
  const htmlBuffer = Buffer.from(html, 'utf8');
  const scene = sceneJson === undefined ? undefined : Buffer.from(sceneJson, 'utf8');
  if (scene && (engine !== 'threejs' || !scene.length || scene.length > MAX_SCENE_BYTES)) {
    throw new Error('Invalid scene snapshot');
  }
  if (!htmlBuffer.length || htmlBuffer.length > CONFIG.build.maxHtmlBytes) {
    throw new Error('HTML build exceeds size limit');
  }
  const manifest: GameBuildManifest = {
    schemaVersion: 1, buildId, engine, createdAt: new Date().toISOString(),
    htmlBytes: htmlBuffer.length, htmlSha256: digest(htmlBuffer),
    // 2D game scripts may still request external URLs at runtime.
    offline: engine === 'threejs',
    ...(scene && { sceneSha256: digest(scene) }),
  };
  const builds = workspaceFile(root, 'output/builds');
  fs.mkdirSync(builds, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(builds).isDirectory()) throw new Error('Invalid builds directory');
  const finalDir = buildDir(root, buildId);
  const stageDir = workspaceFile(root, 'output/builds/.staging-' + buildId);
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  const entries = [
    { name: 'index.html', data: htmlBuffer },
    { name: 'manifest.json', data: Buffer.from(manifestText) },
    { name: 'README.txt', data: Buffer.from(
      'AI Game Studio export\nOpen index.html in a current browser with WebGL enabled for 3D games.\n' +
      'The HTML and ZIP contain the same game build. No development server is required.\n',
    ) },
  ];
  if (engine === 'threejs') {
    if (scene) entries.push({ name: 'scene3d.json', data: scene });
    entries.push({
      name: 'LICENSE-THREE.txt',
      data: fs.readFileSync(path.join(process.cwd(), 'vendor', 'THREE_LICENSE.txt')),
    });
  }
  const zip = zipFiles(entries);
  // The staging directory exists only during a single build and is atomically renamed.
  fs.mkdirSync(stageDir, { mode: 0o700 });
  try {
    fs.writeFileSync(path.join(stageDir, 'index.html'), htmlBuffer, { flag: 'wx', mode: 0o600 });
    if (scene) fs.writeFileSync(path.join(stageDir, 'scene3d.json'), scene, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(path.join(stageDir, 'manifest.json'), manifestText, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(path.join(stageDir, 'game.zip'), zip, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(path.join(stageDir, 'game.zip.sha256'), digest(zip) + '\n', { flag: 'wx', mode: 0o600 });
    if (activate) publishBuildFiles(root, manifest, htmlBuffer, scene, true);
    else fs.renameSync(stageDir, finalDir);
  } finally {
    if (fs.existsSync(stageDir)) fs.rmSync(stageDir, { recursive: true, force: true });
  }
  return manifest;
}

/** Promote an immutable candidate only after rechecking it under the worker lease. */
export function activateCandidate(root: string, buildId: string) {
  const manifest = manifestFile(root, buildId);
  const html = readBuildDownload(root, buildId, 'html').content;
  if (manifest.engine !== '2d') throw new Error('Expected a 2D candidate');
  publishBuildFiles(root, manifest, html, undefined, false);
}

export function readSceneSnapshot(root: string, buildId: string) {
  const manifest = manifestFile(root, buildId);
  if (!manifest.sceneSha256) throw new Error('3D snapshot unavailable');
  const file = regularFile(root, 'output/builds/' + buildId + '/scene3d.json');
  if (fs.statSync(file).size > MAX_SCENE_BYTES) throw new Error('Invalid scene snapshot');
  const data = fs.readFileSync(file);
  if (digest(data) !== manifest.sceneSha256) throw new Error('Scene snapshot failed integrity check');
  return { scene: JSON.parse(data.toString('utf8')) as unknown, manifest };
}

export function readLatestBuild(root: string): GameBuildManifest | null {
  requireOutput(root);
  recoverPublication(root);
  const latest = workspaceFile(root, 'output/latest.json');
  if (!fs.existsSync(latest)) return null;
  if (!fs.lstatSync(latest).isFile() || fs.statSync(latest).size > 4096) throw new Error('Invalid latest build pointer');
  const pointer = JSON.parse(fs.readFileSync(latest, 'utf8')) as GameBuildManifest;
  if (!pointer.buildId || !UUID.test(pointer.buildId)) throw new Error('Invalid latest build ID');
  const actual = manifestFile(root, pointer.buildId);
  if (actual.htmlSha256 !== pointer.htmlSha256) throw new Error('Build manifest mismatch');
  return actual;
}

export function readBuildDownload(
  root: string, buildId: string, format: 'html' | 'zip',
): { content: Buffer; filename: string; mediaType: string } {
  requireOutput(root);
  if (!UUID.test(buildId)) throw new Error('Invalid build ID');
  const manifest = manifestFile(root, buildId);
  const name = format === 'html' ? 'index.html' : 'game.zip';
  const file = regularFile(root, 'output/builds/' + buildId + '/' + name);
  const stat = fs.statSync(file);
  if (stat.size > CONFIG.build.maxHtmlBytes + 5_000_000) throw new Error('Build file too large');
  const content = fs.readFileSync(file);
  if (format === 'html' &&
      (content.length !== manifest.htmlBytes || digest(content) !== manifest.htmlSha256)) {
    throw new Error('Built HTML failed integrity check');
  }
  if (format === 'zip') {
    const digestPath = regularFile(root, 'output/builds/' + buildId + '/game.zip.sha256');
    if (fs.statSync(digestPath).size > 128) throw new Error('Invalid ZIP checksum');
    const checksum = fs.readFileSync(digestPath, 'utf8').trim();
    if (!/^[a-f0-9]{64}$/.test(checksum) || digest(content) !== checksum) {
      throw new Error('Built ZIP failed integrity check');
    }
  }
  return {
    content,
    filename: 'ai-game-' + buildId + '.' + (format === 'html' ? 'html' : 'zip'),
    mediaType: format === 'html' ? 'text/html; charset=utf-8' : 'application/zip',
  };
}
