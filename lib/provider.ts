import { CONFIG } from '@/lib/config';

export type ProviderName = 'deepseek' | 'iagent';

/** Extra request fields a provider needs. iAgent serves vLLM reasoning models:
 * without `thinking: false` the reasoning trace consumes the whole completion
 * budget and the response comes back with empty content. */
export interface ProviderRequestExtras {
  chat_template_kwargs?: { thinking: boolean };
}

/** Provider defaults are keyed by the allow-listed endpoint host. */
export function providerForBaseUrl(baseUrl: string): ProviderName {
  try {
    const host = new URL(baseUrl).host;
    return host === new URL(CONFIG.providers.iagent.defaultBaseUrl).host ? 'iagent' : 'deepseek';
  } catch {
    return 'deepseek';
  }
}

export function providerDefaults(provider: string) {
  return provider.toLowerCase() === 'iagent'
    ? CONFIG.providers.iagent
    : CONFIG.providers.deepseek;
}

export function providerLabel(provider: string) {
  return provider.toLowerCase() === 'iagent' ? 'iAgent' : 'DeepSeek';
}

export function providerRequestExtras(provider: string): ProviderRequestExtras {
  return provider.toLowerCase() === 'iagent' ? { chat_template_kwargs: { thinking: false } } : {};
}

/** Merge provider-specific request fields into a typed SDK request body.
 * The OpenAI SDK forwards unknown top-level fields verbatim. */
export function withProviderExtras<T extends object>(provider: string, params: T): T {
  return { ...params, ...providerRequestExtras(provider) } as T;
}
