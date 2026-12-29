import crypto from 'node:crypto';
import fs from 'node:fs';
import { CONFIG } from '@/lib/config';
import { validateWorkspacePath } from '@/lib/security/validation';
import { parseGameDesignDocument } from '@/lib/game-design/gdd';
import { compileGameDesign } from '@/lib/game-design/compiler';
import type { GameTestContract } from '@/lib/runtime/game-contract';
import { readBuildDownload } from '@/lib/build/artifacts';
import { listAssets, validateCatalog, type AssetCatalog } from '@/lib/assets/catalog';
import { currentStore, projectKey, type VersionRow } from './job-store';
import { sha256, type LoopState } from './state';

export function loadDesign(root: string): { serialized: string; contract: GameTestContract } {
  const filename = validateWorkspacePath('game.design.json', root, true);
  if (!fs.existsSync(filename) || !fs.lstatSync(filename).isFile() || fs.statSync(filename).size > CONFIG.forge.maxDesignBytes) {
    throw new Error('An existing, bounded game.design.json is required');
  }
  const document = parseGameDesignDocument(JSON.parse(fs.readFileSync(filename, 'utf8')));
  const compiled = compileGameDesign(document);
  if (!compiled.contract) throw new Error('GDD has no automated acceptance tests');
  const contract = compiled.contract;
  // Each advance is intended to complete within the 30s agent tool timeout.
  if (contract.scenarios.length > 2 ||
      contract.scenarios.reduce((ms, s) => ms + s.actions.reduce(
        (sum, a) => sum + (a.type === 'wait' ? a.ms :
          a.type === 'key' ? (a.holdMs ?? 0) : 0), 0), 0) > 6_000 ||
      contract.scenarios.some(s => s.actions.length > 12)) {
    throw new Error('Stage 2.3 requires <=2 scenarios, <=12 actions each, <=6000ms waits/holds');
  }
  return { serialized: JSON.stringify(document), contract };
}
// Match the exact top-level inputs consumed by the Canvas packager.
type FileEntry = [string, string];
type Inputs = { design: string; files: FileEntry[]; catalog?: AssetCatalog; catalogSha?: string };
const ignoredAssets = new Set(['AGENTS.md', 'INDEX.md', 'DIRECTORY.md', '.DS_Store']);
const digest = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
function readInputs(root: string, excludeMain: boolean, snapshot?: FileEntry[]) {
  const entries: [string, string][] = [];
  let assetBytes = 0;
  for (const folder of ['scripts', 'assets']) {
    const dir = validateWorkspacePath(folder, root, true);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      if (folder === 'scripts' && !name.endsWith('.js')) continue;
      if (excludeMain && folder === 'scripts' && name === 'game.js') continue;
      if (folder === 'assets' && ignoredAssets.has(name)) continue;
      const key = folder + '/' + name;
      const file = validateWorkspacePath(key, root, true);
      const stat = fs.lstatSync(file);
      if (stat.isDirectory() && folder === 'assets') continue;
      if (!stat.isFile() || stat.size > (folder === 'scripts' ? CONFIG.build.maxScriptBytes : CONFIG.build.maxAssetBytes)) {
        throw new Error('Invalid build input');
      }
      if (folder === 'assets') {
        assetBytes += stat.size;
        if (assetBytes > CONFIG.build.maxTotalAssetBytes) throw new Error('Asset budget exceeded');
      }
      const bytes = fs.readFileSync(file);
      entries.push([key, digest(bytes)]);
      snapshot?.push([key, bytes.toString('base64')]);
    }
  }
  const design = loadDesign(root).serialized;
  return { design, inputsSha: sha256(JSON.stringify([design, entries])) };
}

export function inputsDigest(root: string, excludeMain = false) {
  return readInputs(root, excludeMain).inputsSha;
}

// Only playable inputs are included. No workspace metadata, chat, history or credentials.
export function snapshotVersion(root: string, state: LoopState): VersionRow {
  const { buildId, htmlSha } = state;
  if (!buildId || !htmlSha) throw new Error('Missing build identity');
  const files: FileEntry[] = [];
  const { inputsSha, design } = readInputs(root, false, files);
  if (inputsSha !== state.inputsSha) throw new Error('Build inputs changed during verification');
  const catalog = listAssets(root);
  const catalogSha = sha256(JSON.stringify(catalog));
  return { buildId, htmlSha, inputsSha, createdAt: new Date().toISOString(),
    payload: JSON.stringify({ design, files, catalog, catalogSha }) };
}

export function readVersion(root: string, buildId: string) {
  if (!CONFIG.validation.uuidPattern.test(buildId)) throw new Error('Invalid build ID');
  const version = currentStore()?.version(projectKey(root), buildId);
  if (!version || digest(readBuildDownload(root, buildId, 'html').content) !== version.htmlSha) {
    throw new Error('Verified build unavailable');
  }
  const { design, files, catalog, catalogSha } = JSON.parse(version.payload) as Inputs;
  if (typeof design !== 'string' || Buffer.byteLength(design) > CONFIG.forge.maxDesignBytes ||
      JSON.stringify(parseGameDesignDocument(JSON.parse(design))) !== design || !Array.isArray(files)) {
    throw new Error('Invalid version data');
  }
  const playable = new Map<string, Buffer>();
  const entries: FileEntry[] = [];
  for (const item of files) {
    if (!Array.isArray(item) || item.length !== 2) throw new Error('Invalid version entry');
    const [key, content] = item;
    if (typeof key !== 'string' || typeof content !== 'string' || playable.has(key) ||
        !/^(scripts\/[^/\\]+\.js|assets\/[^/\\]+)$/.test(key) || key.includes('..') ||
        key.includes('\0') || ignoredAssets.has(key.split('/')[1])) throw new Error('Invalid version path');
    const bytes = Buffer.from(content, 'base64');
    if (bytes.toString('base64') !== content) throw new Error('Invalid version file');
    playable.set(key, bytes);
    entries.push([key, digest(bytes)]);
  }
  const main = playable.get('scripts/game.js');
  if (!main || main.length > CONFIG.forge.maxSourceBytes ||
      sha256(JSON.stringify([design, entries])) !== version.inputsSha) {
    throw new Error('Version integrity check failed');
  }
  if (catalog !== undefined || catalogSha !== undefined) {
    const metadata = validateCatalog(catalog);
    if (sha256(JSON.stringify(metadata)) !== catalogSha ||
        metadata.entries.some(entry => {
          const bytes = playable.get(entry.path);
          return !bytes || bytes.length !== entry.bytes || digest(bytes) !== entry.id;
        })) throw new Error('Asset metadata does not match the version');
    if (metadata.entries.length) playable.set('assets.catalog.json', Buffer.from(JSON.stringify(metadata)));
  }
  return { design, playable, source: main.toString('utf8'), inputsSha: version.inputsSha };
}

// Call only on a freshly allocated workspace. Exclusive writes reject existing files.
export function installVersion(root: string, version: ReturnType<typeof readVersion>) {
  const files = [...version.playable, ['game.design.json', Buffer.from(version.design)] as const];
  for (const [name, data] of files) {
    fs.writeFileSync(validateWorkspacePath(name, root, true), data, { flag: 'wx', mode: 0o600 });
  }
  if (inputsDigest(root) !== version.inputsSha) throw new Error('Copied project inputs do not match');
}
