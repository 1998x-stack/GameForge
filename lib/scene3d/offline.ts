import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compileScene3D } from './player';

const hashes = {
  'three-r180.core.min.js': '61ba0df005b05991361d040d8ff670e1aadfd0ce7aeebd1fdb0725957a8957de',
  'three-r180.module.min.js': 'e2b5ee6bccd38fd6d8a2428546b83c5f2426d84b152ef82be8055556e3b40eb6',
  'THREE_LICENSE.txt': 'bfe119ea4fd413f5f7ca3fcd63adb0c4a073ed39daa2fe7d3e6b769e21272601',
};

function pinned(name: keyof typeof hashes) {
  const data = fs.readFileSync(path.join(process.cwd(), 'vendor', name));
  if (createHash('sha256').update(data).digest('hex') !== hashes[name]) {
    throw new Error('Unexpected Three.js r180 file. Restore the pinned vendor files before building.');
  }
  return data;
}

let runtime: { core: string; module: string; license: string } | undefined;
function localRuntime() {
  if (runtime) return runtime;
  const moduleSource = pinned('three-r180.module.min.js').toString('utf8');
  // Both the import and re-export refer to the same core. Embed it once in
  // the import map to avoid nested, duplicated base64 in every game.
  const renderer = moduleSource.replaceAll('from"./three.core.min.js"', 'from"gameforge/three-core"');
  runtime = {
    module: Buffer.from(renderer).toString('base64'),
    core: pinned('three-r180.core.min.js').toString('base64'),
    license: pinned('THREE_LICENSE.txt').toString('utf8'),
  };
  return runtime;
}

export function compileScene3DOffline(scene: unknown, editable = false): string {
  const { license, ...modules } = localRuntime();
  return compileScene3D(scene, editable, modules)
    .replace('<!doctype html>', () => '<!doctype html>\n<!--\n' + license + '\n-->');
}
