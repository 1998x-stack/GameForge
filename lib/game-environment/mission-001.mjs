import { createHash } from 'node:crypto';
import fs from 'node:fs';

export const contractSha = '33fa31f49b98b9e6cb25168e6a9bac203e467b3dc80f8912adfe04610e45f09d';
function read(relative, sha) {
  const bytes = fs.readFileSync(new URL(relative, import.meta.url));
  if (createHash('sha256').update(bytes).digest('hex') !== sha) throw Error('Frozen mission input changed');
  return bytes.toString('utf8');
}
export function frozenMission() {
  const contract = JSON.parse(read('../../contracts/mission-001.json', contractSha));
  read('./gep-v1.mjs', contract.gepSha);
  const files = Object.entries(contract.baseline).map(([path, sha]) => ({
    path,
    text: read('../../workspace/reference-games/roguelite/' + path, sha),
  }));
  const goal = [
    contract.intent,
    JSON.stringify(contract.rules),
    contract.interface,
    'Return JSON only. Include the complete replacement text for each changed file. No code fences.',
  ].join('\n');
  return { contractSha, files, writePaths: contract.writePaths, goal };
}
