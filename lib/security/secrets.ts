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

/** Redact an error's message (or a string) against a config's secrets. */
export function redactError(error: unknown, source?: SecretSource | null, fallback = 'Unknown error'): string {
  const message = error instanceof Error
    ? error.message
    : typeof error === 'string' && error
      ? error
      : fallback;
  return redactSecrets(message || fallback, secretValues(source));
}
