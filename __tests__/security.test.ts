import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { containsSecret, isSensitiveWorkspacePath, redactError, redactSecrets, secretValues, validateBaseUrl, validateRepoName, validateWorkspacePath } from '@/lib/security/validation';

describe('security validation', () => {
  it('rejects shell-sensitive repository names', () => {
    expect(() => validateRepoName('game;touch-pwned')).toThrow();
    expect(validateRepoName('my-game_01')).toBe('my-game_01');
  });

  it('allows only configured HTTPS provider hosts', () => {
    expect(validateBaseUrl('https://api.deepseek.com/', ['api.deepseek.com'])).toBe('https://api.deepseek.com');
    expect(() => validateBaseUrl('http://api.deepseek.com', ['api.deepseek.com'])).toThrow();
    expect(() => validateBaseUrl('https://127.0.0.1', ['api.deepseek.com'])).toThrow();
  });

  it('redacts all occurrences of secrets', () => {
    expect(redactSecrets('key=secret secret', ['secret'])).toBe('key=[REDACTED] [REDACTED]');
  });

  it('rejects sensitive paths and symlinked write targets', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-game-security-'));
    fs.mkdirSync(path.join(root, 'scripts'));
    expect(isSensitiveWorkspacePath('.git/config')).toBe(true);
    expect(() => validateWorkspacePath('.git/config', root)).toThrow();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-game-outside-'));
    fs.symlinkSync(outside, path.join(root, 'linked'));
    expect(() => validateWorkspacePath('linked/new.txt', root, true)).toThrow();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  it('supports deeply nested new files but rejects symlinked ancestors', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-game-deep-path-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-game-deep-outside-'));
    try {
      expect(validateWorkspacePath('levels/first/scene.js', root, true))
        .toBe(path.join(fs.realpathSync(root), 'levels', 'first', 'scene.js'));
      fs.symlinkSync(outside, path.join(root, 'linked'));
      expect(() => validateWorkspacePath('linked/first/scene.js', root)).toThrow();
      expect(() => validateWorkspacePath('linked/first/scene.js', root, true)).toThrow();
      expect(() => validateWorkspacePath('../escaped.js', root, true)).toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('provider endpoint hardening', () => {
  it('rejects query strings, fragments and embedded credentials in base URLs', () => {
    expect(() => validateBaseUrl('https://api.deepseek.com/?debug=1', ['api.deepseek.com'])).toThrow();
    expect(() => validateBaseUrl('https://api.deepseek.com/#frag', ['api.deepseek.com'])).toThrow();
    expect(() => validateBaseUrl('https://user:pass@api.deepseek.com', ['api.deepseek.com'])).toThrow();
    expect(validateBaseUrl('https://iagent.iauto.com/v1', ['iagent.iauto.com'])).toBe('https://iagent.iauto.com/v1');
  });
});

describe('shared secret handling', () => {
  it('collects only non-empty configured credentials', () => {
    expect(secretValues({ apiKey: 'k-1', githubToken: 'gh-2' })).toEqual(['k-1', 'gh-2']);
    expect(secretValues({ apiKey: 'k-1' })).toEqual(['k-1']);
    expect(secretValues({ apiKey: '', githubToken: undefined })).toEqual([]);
    expect(secretValues(undefined)).toEqual([]);
  });

  it('detects and redacts every configured secret in errors', () => {
    const config = { apiKey: 'sk-test-value', githubToken: 'ghp_test_token' };
    expect(containsSecret('leaked ghp_test_token here', config)).toBe(true);
    expect(containsSecret('nothing sensitive', config)).toBe(false);
    const message = redactError(new Error('bad sk-test-value and ghp_test_token'), config);
    expect(message).not.toContain('sk-test-value');
    expect(message).not.toContain('ghp_test_token');
    expect(message).toBe('bad [REDACTED] and [REDACTED]');
  });

  it('redacts secrets hidden in an error cause chain', () => {
    const config = { apiKey: 'sk-caused-secret' };
    const root = new Error('fetch failed', { cause: new Error('header Authorization: Bearer sk-caused-secret') });
    const message = redactError(root, config);
    expect(message).not.toContain('sk-caused-secret');
    expect(message).toContain('fetch failed');
    expect(message).toContain('[REDACTED]');
  });
  it('falls back when the thrown value carries no message', () => {
    expect(redactError(undefined, { apiKey: 'sk-test-value' }, 'Internal server error')).toBe('Internal server error');
    expect(redactError('', { apiKey: 'sk-test-value' }, 'Fallback')).toBe('Fallback');
    expect(redactError('provider said sk-test-value', { apiKey: 'sk-test-value' }))
      .toBe('provider said [REDACTED]');
  });
});

describe('provider credential binding', () => {
  it('resolves the default endpoint per provider and rejects mismatched hosts', async () => {
    const { providerEndpoint } = await import('@/lib/provider');
    expect(providerEndpoint('deepseek')).toBe('https://api.deepseek.com');
    expect(providerEndpoint('iagent')).toBe('https://iagent.iauto.com/v1');
    expect(providerEndpoint('DeepSeek', 'https://api.deepseek.com')).toBe('https://api.deepseek.com');
    expect(() => providerEndpoint('deepseek', 'https://iagent.iauto.com/v1')).toThrow(/cannot use/);
    expect(() => providerEndpoint('iagent', 'https://api.deepseek.com')).toThrow(/cannot use/);
    expect(() => providerEndpoint('deepseek', 'https://evil.example.com')).toThrow(/not allowed/);
    expect(() => providerEndpoint('gemini')).toThrow(/Unsupported provider/);
    expect(() => providerEndpoint('iagent', 'http://iagent.iauto.com/v1')).toThrow(/HTTPS/);
  });
});
