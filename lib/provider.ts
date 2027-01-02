import { CONFIG } from '@/lib/config';
import { validateBaseUrl } from '@/lib/security/validation';

export type ProviderName = 'deepseek' | 'iagent';

const MODEL_ID = /^[a-zA-Z0-9._/-]{1,100}$/;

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

/** Model ids are provider-scoped: iAgent uses `instance/model`, DeepSeek has no slash. */
export function modelAllowedForProvider(provider: string, model: string): boolean {
  if (!MODEL_ID.test(model)) return false;
  return provider.toLowerCase() === 'iagent'
    ? model.includes('/')
    : !model.includes('/');
}

/** The provider a model id belongs to, for requests that omit an endpoint. */
export function providerForModel(model: string): ProviderName | undefined {
  if (!MODEL_ID.test(model)) return undefined;
  if (/^iagent\//i.test(model)) return 'iagent';
  return model.includes('/') ? undefined : 'deepseek';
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

/** Fetch implementation for SDK clients: never follow redirects away from the
 * allow-listed endpoint host, since redirects could forward credentials. */
export function providerFetch(): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    // Callers cannot opt back into following a redirect: that would forward
    // the provider credential to whatever host the 30x response names.
    return fetch(input, { ...init, redirect: 'error' });
  }) as typeof fetch;
}

/** Resolve and bind a provider endpoint. Every SDK client builds its base URL
 * through this helper so a credential can only reach its own provider host:
 * the endpoint must be allow-listed and match the declared provider. */
export function providerEndpoint(provider: string, baseUrl?: string): string {
  const name = provider.toLowerCase();
  if (!CONFIG.providers.allowed.has(name)) {
    throw new Error(`Unsupported provider: "${provider}". Supported providers: deepseek, iagent`);
  }
  const resolved = validateBaseUrl(
    baseUrl || providerDefaults(name).defaultBaseUrl,
    CONFIG.providers.allowedBaseHosts,
  );
  if (providerForBaseUrl(resolved) !== name) {
    throw new Error(`Provider ${provider} cannot use ${resolved}`);
  }
  return resolved;
}
