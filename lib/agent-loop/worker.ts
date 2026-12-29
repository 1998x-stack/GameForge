import { CONFIG } from '@/lib/config';
import { recoverPending } from './service';
import { recoverSandboxRuns } from '@/lib/sandbox/cleanup';

const shared = globalThis as typeof globalThis & { forgeWorker?: NodeJS.Timeout };

export function startWorker() {
  if (shared.forgeWorker) return;
  function check() {
    try { recoverPending(); }
    catch { console.error('GameForge scheduler unavailable. Check the private data directory.'); }
    if (process.env.AI_GAME_SANDBOX_IMAGE) void recoverSandboxRuns().catch(() => {
      console.warn('GameForge sandbox cleanup pending. Check the local Docker service.');
    });
  }
  check();
  shared.forgeWorker = setInterval(check, CONFIG.forge.recoverMs);
  shared.forgeWorker.unref();
}
