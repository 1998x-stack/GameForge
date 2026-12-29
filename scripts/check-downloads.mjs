import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { crc32, inflateRawSync } from 'node:zlib';

/** Verify the files obtained by actual clicks in an English test browser. */
export async function checkDownloads(page, buildId, report) {
  async function download(format) {
    const link = page.getByRole('link', { name: 'Download game ' + format });
    const [file] = await Promise.all([page.waitForEvent('download'), link.click()]);
    assert.equal(file.suggestedFilename(), 'ai-game-' + buildId + '.' + format.toLowerCase());
    assert.equal(await file.failure(), null);
    return fs.readFileSync(await file.path());
  }
  const html = await download('HTML');
  const zip = await download('ZIP');
  assert.equal(createHash('sha256').update(html).digest('hex'), report.gameSha256);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  const method = zip.readUInt16LE(8);
  assert([0, 8].includes(method));
  const nameEnd = 30 + zip.readUInt16LE(26);
  assert.equal(zip.subarray(30, nameEnd).toString(), 'index.html');
  const start = nameEnd + zip.readUInt16LE(28);
  const entry = zip.subarray(start, start + zip.readUInt32LE(18));
  const decoded = method === 8 ? inflateRawSync(entry, { maxOutputLength: html.length }) : entry;
  assert.equal(zip.readUInt32LE(22), html.length);
  assert.equal(zip.readUInt32LE(14), crc32(decoded));
  assert(decoded.equals(html), 'Downloaded ZIP and tested HTML must contain the same game');
  return html;
}
