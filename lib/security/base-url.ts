/**
 * Browser-safe provider base-URL validation.
 * Kept free of Node builtins so client components can import lib/provider.ts
 * without bundling fs/path. Server workspace/path checks live in validation.ts.
 */
export function validateBaseUrl(value: string, allowedHosts: readonly string[]): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Invalid provider base URL');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname.includes('..') ||
      parsed.search || parsed.hash || parsed.href.includes('?')) {
    throw new Error('Provider base URL must be a plain HTTPS endpoint without credentials or query parameters');
  }
  if (!allowedHosts.includes(parsed.host)) {
    throw new Error(`Provider base URL is not allowed: ${parsed.host}`);
  }
  return parsed.toString().replace(/\/$/, '');
}
