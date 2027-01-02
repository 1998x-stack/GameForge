// Verify Orbital Stack from the repository root:
//   AI_GAME_SANDBOX_IMAGE=sha256:<digest> node --experimental-strip-types \
//     workspace/reference-games/orbital-stack/tools/verify.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyReferenceGame } from '../../../../scripts/reference-game-verify.mjs';

const gameDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  await verifyReferenceGame(gameDir);
} catch (error) {
  console.error('VERIFY FAILED: ' + (error instanceof Error ? error.stack || error.message : String(error)));
  process.exitCode = 1;
}
