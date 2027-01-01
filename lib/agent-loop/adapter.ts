import { CONFIG } from '@/lib/config';
import { providerDefaults, providerFetch, providerLabel, withProviderExtras } from '@/lib/provider';
import { redactSecrets } from '@/lib/security/validation';
import OpenAI from 'openai';
import { buildGame } from '@/lib/build/packager';
import { runIsolatedQuality } from '@/lib/sandbox/runner';
import type { AgentConfig } from '@/lib/agent/types';
import type { LoopDriver } from './engine';

function stripFence(text: string): string {
  const source = text.trim();
  const matched = source.match(/^```(?:javascript|js)?\s*\n([\s\S]*?)\n```$/);
  return matched ? matched[1] : source;
}

function requestFailure(error: unknown, config: AgentConfig, aborted: boolean): Error {
  if (aborted) return new Error('Generation stopped');
  const status = typeof (error as { status?: unknown })?.status === 'number'
    ? (error as { status: number }).status : undefined;
  const detail = error instanceof Error ? error.message : String(error);
  const safe = redactSecrets(detail, [config.apiKey, config.githubToken]).slice(0, 300);
  return new Error(
    `${providerLabel(config.provider)} request failed` + (status ? ` (HTTP ${status})` : '') +
    `. Check credentials, connection and provider limits. ${safe}`,
  );
}

/** Role-scoped: the model has no tools and cannot write files or approve builds. */
export function createProductionLoopDriver(root: string, config: AgentConfig): LoopDriver {
  const defaults = providerDefaults(config.provider);
  return {
    async generate(input) {
      const client = new OpenAI({
        apiKey: config.apiKey,
        baseURL: config.baseUrl || defaults.defaultBaseUrl,
        timeout: CONFIG.forge.modelTimeoutMs, maxRetries: 0, fetch: providerFetch(),
      });
      const system = [
        'You implement a standalone HTML5 Canvas game in one scripts/game.js file.',
        'Return ONLY the complete valid JavaScript module source, no markdown or comments outside code.',
        'The project has preloaded utils.js; use GameLoop, InputManager, setupCanvas, etc.',
        'Canvas element id must remain gameCanvas.',
        'Expose window.__GAME_TEST__ = {getState:()=>({phase,score,gameOver})}.',
        'No new imports, network requests, shell commands, eval, dynamic imports or secrets.',
        'Do not claim a game passes tests; the independent test runner decides.',
      ].join('\n');
      // The provider bills prompt and completion against the same run budget, so the
      // prompt must leave room for a complete source file. Shrink the context until
      // the estimated prompt plus a usable completion fits what is left.
      const remaining = input.remainingTokens ?? 8000;
      let maxTokens = 0;
      let prompt = '';
      for (const scale of [1, 0.75, 0.5, 0.35, 0.25]) {
        prompt = [
          'Goal:\n' + input.goal,
          'Versioned GDD:\n' + input.design.slice(0, Math.floor(8_000 * scale)),
          'Previous complete source:\n' + input.current.slice(0, Math.floor(12_000 * scale)),
          'Failure evidence:\n' + input.failure.slice(0, 400),
          'Attempt ' + input.attempt + '. Produce the complete revised scripts/game.js.',
        ].join('\n\n');
        // ASCII costs ~3.5 characters per token; CJK is closer to one token per character.
        // Estimate the two separately so non-English goals do not blow the budget.
        const ascii = (prompt + system).replace(/[^\x00-\x7F]/g, '').length;
        const nonAscii = (prompt.length + system.length) - ascii;
        const promptTokens = Math.ceil(ascii / 3) + nonAscii + 200;
        maxTokens = Math.min(4500, remaining - promptTokens);
        if (maxTokens >= 1200) break;
      }
      if (maxTokens < 600) {
        // No request was dispatched: do not let the loop claim a possible charge.
        const error = new Error('Model/token budget too small for another generation');
        (error as Error & { dispatched?: boolean }).dispatched = false;
        throw error;
      }
      const result = await client.chat.completions.create(withProviderExtras(config.provider, {
        model: config.model,
        messages: [{ role: 'system', content: system },
          { role: 'user', content: prompt }],
        max_tokens: maxTokens,
        temperature: 0.2,
      }), { signal: input.signal }).catch(error => {
        throw requestFailure(error, config, !!input.signal?.aborted);
      });
      const source = stripFence(result.choices[0]?.message?.content || '');
      if (!source || Buffer.byteLength(source) > CONFIG.forge.maxSourceBytes) {
        const spent = result.usage?.total_tokens ? ` (used ${result.usage.total_tokens} tokens)` : '';
        throw new Error('Empty or oversized model source' + spent);
      }
      if ([config.apiKey, config.githubToken].some(secret => secret && source.includes(secret))) {
        throw new Error('Unsafe model output');
      }
      const usage = result.usage?.total_tokens;
      // Providers may omit usage: conservatively estimate to avoid free retry loops.
      // Reuse the ASCII/CJK split so CJK output is not underpriced.
      let tokens: number;
      if (usage && Number.isSafeInteger(usage) && usage > 0) tokens = usage;
      else {
        const combined = prompt + system + source;
        const asciiChars = combined.replace(/[^\x00-\x7F]/g, '').length;
        tokens = Math.ceil(asciiChars / 3) + (combined.length - asciiChars);
      }
      return { source, tokens };
    },
    async build() {
      const result = buildGame(root, { candidate: true });
      return { success: result.success === true, buildId: result.buildId, staged: true, errors: result.errors, html: result.html };
    },
    async test(html, contract, context) {
      const result = await runIsolatedQuality({
        workspaceRoot: root, html, contract, captureFailures: true, signal: config.signal,
        taskId: context?.taskId, attempt: context?.attempt, sourceSha: context?.sourceSha,
      });
      return {
        report: { status: result.report.status, runId: result.report.runId,
          contractSha256: result.report.contractSha256 },
        reportPath: result.reportPath, summary: result.text.slice(0, 400),
      };
    },
  };
}
