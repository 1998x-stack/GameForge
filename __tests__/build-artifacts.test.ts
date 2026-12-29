import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { inflateRawSync } from 'zlib';
import { buildGame } from '@/lib/build/packager';
import { readBuildDownload, readLatestBuild, storeBuildArtifact } from '@/lib/build/artifacts';
import { compileScene3DOffline } from '@/lib/scene3d/offline';
import { starterScene3D } from '@/lib/scene3d/model';
import { zipFiles } from '@/lib/build/zip';

const roots: string[] = [];
const root = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-game-artifact-'));
  roots.push(dir);
  fs.mkdirSync(path.join(dir, 'output'));
  return dir;
};
afterEach(() => roots.splice(0).forEach(dir => fs.rmSync(dir, { force: true, recursive: true })));

function extractLocalZipEntries(zip: Buffer): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  let cursor = 0;
  while (cursor + 30 < zip.length && zip.readUInt32LE(cursor) === 0x04034b50) {
    const method = zip.readUInt16LE(cursor + 8);
    const packedSize = zip.readUInt32LE(cursor + 18);
    const originalSize = zip.readUInt32LE(cursor + 22);
    const nameSize = zip.readUInt16LE(cursor + 26);
    const extraSize = zip.readUInt16LE(cursor + 28);
    const name = zip.toString('utf8', cursor + 30, cursor + 30 + nameSize);
    const start = cursor + 30 + nameSize + extraSize;
    const packed = zip.subarray(start, start + packedSize);
    const unpacked = method === 8 ? inflateRawSync(packed) : packed;
    expect(unpacked.length).toBe(originalSize);
    result.set(name, unpacked);
    cursor = start + packedSize;
  }
  expect(zip.readUInt32LE(cursor)).toBe(0x02014b50); // central directory
  expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50); // end record
  return result;
}

describe('downloadable game builds', () => {
  it('builds 2D games into immutable HTML and valid ZIP versions', () => {
    const dir = root();
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'scripts/game.js'), 'window.startGame = function() { return 42; };');
    const first = buildGame(dir);
    expect(first.errors).toEqual([]);
    expect(first.success).toBe(true);
    const firstManifest = readLatestBuild(dir);
    expect(firstManifest?.buildId).toBe(first.buildId);
    expect(firstManifest?.engine).toBe('2d');
    expect(firstManifest?.offline).toBe(false);
    const firstHtml = readBuildDownload(dir, first.buildId!, 'html');
    expect(firstHtml.content.toString('utf8')).toBe(fs.readFileSync(first.outputPath, 'utf8'));
    const zip = readBuildDownload(dir, first.buildId!, 'zip');
    const files = extractLocalZipEntries(zip.content);
    expect(files.get('index.html')).toEqual(firstHtml.content);
    expect(JSON.parse(files.get('manifest.json')!.toString()).htmlSha256)
      .toBe(crypto.createHash('sha256').update(firstHtml.content).digest('hex'));
    fs.writeFileSync(path.join(dir, 'scripts/game.js'), 'window.startGame = function() { return 43; };');
    const second = buildGame(dir);
    expect(second.success).toBe(true);
    expect(second.buildId).not.toBe(first.buildId);
    expect(readLatestBuild(dir)?.buildId).toBe(second.buildId);
    expect(readBuildDownload(dir, first.buildId!, 'html').content).toEqual(firstHtml.content);
  });

  it('rejects tampering, symlink artifact files and unsafe ZIP paths', () => {
    const dir = root();
    const manifest = storeBuildArtifact(dir, '<html>SAFE</html>', '2d');
    const htmlPath = path.join(dir, 'output/builds', manifest.buildId, 'index.html');
    fs.writeFileSync(htmlPath, 'modified');
    expect(() => readBuildDownload(dir, manifest.buildId, 'html')).toThrow('integrity');
    expect(() => readBuildDownload(dir, '../escape', 'zip')).toThrow('Invalid build ID');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-game-outside-'));
    roots.push(outside);
    const zipPath = path.join(dir, 'output/builds', manifest.buildId, 'game.zip');
    fs.writeFileSync(zipPath, 'tampered archive');
    expect(() => readBuildDownload(dir, manifest.buildId, 'zip')).toThrow('integrity');
    fs.rmSync(zipPath);
    fs.symlinkSync(path.join(outside, 'secrets'), zipPath);
    expect(() => readBuildDownload(dir, manifest.buildId, 'zip')).toThrow();
    expect(() => zipFiles([{ name: '../evil', data: Buffer.from('no') }])).toThrow();
  });

  it('does not create downloadable versions for failed 2D builds', () => {
    const dir = root();
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.writeFileSync(path.join(dir, 'scripts/game.js'), 'function (');
    const result = buildGame(dir);
    expect(result.success).toBe(false);
    expect(readLatestBuild(dir)).toBeNull();
  });

  it('embeds one pinned core shared by both offline Three.js imports', () => {
    const html = compileScene3DOffline(starterScene3D());
    expect(html).not.toContain('https://cdn.jsdelivr.net');
    expect(html).toContain('The MIT License');
    const outer = /import \* as THREE from "data:text\/javascript;base64,([^"]+)";/.exec(html);
    expect(outer).not.toBeNull();
    const moduleSource = Buffer.from(outer![1], 'base64').toString('utf8');
    expect(moduleSource.match(/from"gameforge\/three-core"/g)).toHaveLength(2);
    expect(html.match(/data:text\/javascript;base64,/g)).toHaveLength(2);
    expect(Buffer.byteLength(html)).toBeLessThan(1_100_000);
    expect(moduleSource).not.toContain('./three.core.min.js');
    expect(moduleSource).toContain('WebGLRenderer');
    const inner = /"gameforge\/three-core":"data:text\/javascript;base64,([^"]+)"/.exec(html);
    expect(inner).not.toBeNull();
    expect(Buffer.from(inner![1], 'base64').toString('utf8'))
      .toContain('SPDX-License-Identifier: MIT');
    const dir = root();
    const scene = JSON.stringify(starterScene3D());
    const artifact = storeBuildArtifact(dir, html, 'threejs', crypto.randomUUID(), true, scene);
    expect(artifact.offline).toBe(true);
    expect(extractLocalZipEntries(readBuildDownload(dir, artifact.buildId, 'zip').content)
      .get('LICENSE-THREE.txt')?.toString()).toContain('The MIT License');
    expect(extractLocalZipEntries(readBuildDownload(dir, artifact.buildId, 'zip').content)
      .get('scene3d.json')?.toString()).toBe(scene);
  });
});
