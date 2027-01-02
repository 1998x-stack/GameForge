/**
 * Shared secrecy helpers. Every provider error, tool error and loop error must
 * be redacted through this module so a credential cannot leak through a code
 * path that forgot its own ad-hoc secret list.
 */

export interface SecretSource {
  apiKey?: string;
  githubToken?: string;
}

/** Collect the secret values carried by an agent/provider config. */
export function secretValues(source?: SecretSource | null): string[] {
  if (!source) return [];
  return [source.apiKey, source.githubToken]
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
}

export function redactSecrets(message: string, secrets: readonly (string | undefined)[]): string {
  return secrets.filter((secret): secret is string => Boolean(secret)).reduce(
    (result, secret) => result.split(secret).join('[REDACTED]'),
    message,
  );
}

/** True when a string still contains one of the known secrets. */
export function containsSecret(value: string, source?: SecretSource | null): boolean {
  return secretValues(source).some((secret) => value.includes(secret));
}

/**
 * Flatten an error and its `cause` chain into one redacted string. Node's
 * undici/fetch errors keep the real detail in `cause`, so redacting only
 * `error.message` would leave the secret-bearing part of the chain intact for
 * anything that later prints `cause` or `stack`.
 */
export function redactError(error: unknown, source?: SecretSource | null, fallback = 'Unknown error'): string {
  const secrets = secretValues(source);
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    const message = current instanceof Error
      ? current.message
      : typeof current === 'string' ? current : '';
    if (message) parts.push(message);
    current = current instanceof Error ? (current as Error & { cause?: unknown }).cause : undefined;
  }
  const text = parts.join(' | ').replace(/\s+/g, ' ').trim();
  return redactSecrets(text || fallback, secrets);
}
