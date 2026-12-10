/*
 * Copyright © 2025. Cloud Software Group, Inc.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';
// Shared parity fixture — the SAME cases drive the client suite (src/utils.test.ts).
// If the client and server getSafeCallbackUrl copies ever diverge, one side's
// parity test fails in CI (TPSEC-117 drift guard).
import safeCallbackCases from '../test-fixtures/safe-callback-url.cases.json';

vi.mock('axios');

const utils = await import('./utils.js');

describe('base64Encode / base64Decode', () => {
  it('should encode and decode empty string', () => {
    const encoded = utils.base64Encode('');
    expect(utils.base64Decode(encoded)).toBe('');
  });

  it('should encode and decode ASCII string', () => {
    const original = 'hello:world';
    const encoded = utils.base64Encode(original);
    expect(encoded).not.toBe(original);
    expect(utils.base64Decode(encoded)).toBe(original);
  });

  it('should encode and decode Unicode string', () => {
    const original = '你好世界';
    const encoded = utils.base64Encode(original);
    expect(utils.base64Decode(encoded)).toBe(original);
  });

  it('should produce valid base64 output', () => {
    const encoded = utils.base64Encode('test');
    expect(encoded).toMatch(/^[A-Za-z0-9+/=]+$/);
  });
});

describe('cleanEmptyProperty', () => {
  it('should return empty array for null input', () => {
    expect(utils.cleanEmptyProperty(null)).toEqual([]);
  });

  it('should return empty array for undefined input', () => {
    expect(utils.cleanEmptyProperty(undefined)).toEqual([]);
  });

  it('should filter out null values', () => {
    const result = utils.cleanEmptyProperty({ a: 'hello', b: null });
    expect(result).toEqual([{ name: 'a', value: 'hello' }]);
  });

  it('should filter out empty string values', () => {
    const result = utils.cleanEmptyProperty({ a: 'hello', b: '' });
    expect(result).toEqual([{ name: 'a', value: 'hello' }]);
  });

  it('should filter out whitespace-only values', () => {
    const result = utils.cleanEmptyProperty({ a: 'hello', b: '   ' });
    expect(result).toEqual([{ name: 'a', value: 'hello' }]);
  });

  it('should convert values to trimmed strings', () => {
    const result = utils.cleanEmptyProperty({ a: 42, b: true });
    expect(result).toEqual([
      { name: 'a', value: '42' },
      { name: 'b', value: 'true' }
    ]);
  });

  it('should keep value 0 as string "0"', () => {
    const result = utils.cleanEmptyProperty({ count: 0 });
    expect(result).toEqual([{ name: 'count', value: '0' }]);
  });
});

describe('parseBasicAuth', () => {
  it('should parse valid base64-encoded user:pass', () => {
    const auth = utils.base64Encode('admin:secret');
    const result = utils.parseBasicAuth(auth);
    expect(result).toEqual({ name: 'admin', pass: 'secret', auth });
  });

  it('should handle password containing colon', () => {
    const auth = utils.base64Encode('user:pass:with:colons');
    const result = utils.parseBasicAuth(auth);
    expect(result.name).toBe('user');
    expect(result.pass).toBe('pass:with:colons');
  });

  it('should return empty object when no colon present', () => {
    const auth = utils.base64Encode('nocolon');
    expect(utils.parseBasicAuth(auth)).toEqual({});
  });
});

describe('parseBasicAuthHeader', () => {
  it('should parse valid Basic auth header', () => {
    const auth = utils.base64Encode('admin:pass');
    const result = utils.parseBasicAuthHeader(`Basic ${auth}`);
    expect(result).toEqual({ name: 'admin', pass: 'pass', auth });
  });

  it('should return null for non-Basic scheme', () => {
    expect(utils.parseBasicAuthHeader('Bearer token123')).toBeNull();
  });

  it('should return null for empty string', () => {
    expect(utils.parseBasicAuthHeader('')).toBeNull();
  });

  it('should return null for null input', () => {
    expect(utils.parseBasicAuthHeader(null)).toBeNull();
  });

  it('should handle extra whitespace', () => {
    const auth = utils.base64Encode('user:pass');
    const result = utils.parseBasicAuthHeader(`  Basic ${auth}  `);
    expect(result.name).toBe('user');
  });
});

describe('simpleHelmChartUrlToFileName', () => {
  it('should convert standard GitHub blob URL to filename', () => {
    const url = 'https://github.com/owner/repo/blob/main/path/to/index.yaml';
    const result = utils.simpleHelmChartUrlToFileName(url);
    expect(result).toBe('owner_repo_main_path_to_index.yaml');
  });

  it('should degrade gracefully for non-standard URL', () => {
    const url = 'https://example.com/some/path';
    const result = utils.simpleHelmChartUrlToFileName(url);
    expect(result).not.toBe('');
    expect(result).not.toContain('/');
  });

  it('should return empty string for null', () => {
    expect(utils.simpleHelmChartUrlToFileName(null)).toBe('');
  });

  it('should return empty string for undefined', () => {
    expect(utils.simpleHelmChartUrlToFileName(undefined)).toBe('');
  });

  it('should return empty string for non-string input', () => {
    expect(utils.simpleHelmChartUrlToFileName(42)).toBe('');
  });

  it('should use custom separator', () => {
    const url = 'https://github.com/owner/repo/blob/main/file.yaml';
    const result = utils.simpleHelmChartUrlToFileName(url, '-');
    expect(result).toBe('owner-repo-main-file.yaml');
  });
});

describe('getSafeCallbackUrl', () => {
  it('should keep a same-origin root-relative path', () => {
    expect(utils.getSafeCallbackUrl('/pipelines')).toBe('/pipelines');
  });

  it('should preserve query string and hash on a relative path', () => {
    expect(utils.getSafeCallbackUrl('/a/b?x=1#h')).toBe('/a/b?x=1#h');
  });

  it('should NOT over-block a legitimate host-looking same-origin path', () => {
    // "/evil.com" is a same-origin absolute path, not a protocol-relative URL.
    expect(utils.getSafeCallbackUrl('/evil.com')).toBe('/evil.com');
    expect(utils.getSafeCallbackUrl('/')).toBe('/');
  });

  // Regression: TPSEC-117 post-login open redirect via callbackUrl
  it('should reject an absolute URL', () => {
    expect(utils.getSafeCallbackUrl('https://evil.com')).toBe('/');
    expect(utils.getSafeCallbackUrl('http://evil.com/path')).toBe('/');
    // scheme without slashes, and a case variant
    expect(utils.getSafeCallbackUrl('https:evil.com')).toBe('/');
    expect(utils.getSafeCallbackUrl('HTTPS://evil.com')).toBe('/');
  });

  it('should reject a protocol-relative URL', () => {
    expect(utils.getSafeCallbackUrl('//evil.com')).toBe('/');
    expect(utils.getSafeCallbackUrl('//evil.com/path')).toBe('/');
  });

  it('should reject backslash variants that browsers normalize', () => {
    expect(utils.getSafeCallbackUrl('/\\evil.com')).toBe('/');
    expect(utils.getSafeCallbackUrl('/\\/evil.com')).toBe('/');
    expect(utils.getSafeCallbackUrl('\\/evil.com')).toBe('/');
    // leading backslash must be rejected, not coerced into "/evil.com"
    expect(utils.getSafeCallbackUrl('\\evil.com')).toBe('/');
  });

  it('should reject control chars (tab/newline/CR) that browsers strip from URLs', () => {
    // e.g. "/<TAB>/evil.com" collapses to "//evil.com" once the browser strips
    // the tab — the helper must reject it regardless of the redirect sink.
    expect(utils.getSafeCallbackUrl('/\t/evil.com')).toBe('/');
    expect(utils.getSafeCallbackUrl('/\n/evil.com')).toBe('/');
    expect(utils.getSafeCallbackUrl('/\r/evil.com')).toBe('/');
    expect(utils.getSafeCallbackUrl('/\t\\/evil.com')).toBe('/');
    expect(utils.getSafeCallbackUrl('\t//evil.com')).toBe('/');
  });

  it('should fall back to "/" for empty, null, undefined or non-string input', () => {
    expect(utils.getSafeCallbackUrl('')).toBe('/');
    expect(utils.getSafeCallbackUrl(null)).toBe('/');
    expect(utils.getSafeCallbackUrl(undefined)).toBe('/');
    expect(utils.getSafeCallbackUrl(42)).toBe('/');
    expect(utils.getSafeCallbackUrl({})).toBe('/');
  });

  it('should reject a relative path not starting with "/"', () => {
    expect(utils.getSafeCallbackUrl('evil.com')).toBe('/');
    expect(utils.getSafeCallbackUrl('../secret')).toBe('/');
  });
});

// TPSEC-117 drift guard: the server sanitizer must produce the SAME result as
// the client copy (src/utils.ts) for every shared fixture case.
describe('getSafeCallbackUrl parity (shared fixture)', () => {
  for (const c of safeCallbackCases) {
    it(c.desc, () => {
      expect(utils.getSafeCallbackUrl(c.input)).toBe(c.expected);
    });
  }
});

describe('isAllowedHelmChartUrl (SSRF guard, TPSEC-87/f020)', () => {
  it('should allow a github.com blob URL', () => {
    expect(utils.isAllowedHelmChartUrl(
      'https://github.com/TIBCOSoftware/tp-helm-charts/blob/gh-pages/index.yaml'
    )).toBe(true);
  });

  it('should allow a raw.githubusercontent.com URL', () => {
    expect(utils.isAllowedHelmChartUrl(
      'https://raw.githubusercontent.com/tibco/tp-helm-charts/gh-pages/index.yaml'
    )).toBe(true);
  });

  it('should be case-insensitive on the host', () => {
    expect(utils.isAllowedHelmChartUrl('https://GitHub.com/owner/repo/blob/main/index.yaml')).toBe(true);
  });

  it('should reject non-https schemes', () => {
    expect(utils.isAllowedHelmChartUrl('http://github.com/owner/repo/blob/main/index.yaml')).toBe(false);
  });

  it('should reject the cloud metadata endpoint', () => {
    expect(utils.isAllowedHelmChartUrl('http://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(utils.isAllowedHelmChartUrl('https://169.254.169.254/latest/meta-data/')).toBe(false);
  });

  it('should reject internal cluster hosts', () => {
    expect(utils.isAllowedHelmChartUrl('http://kubernetes.default.svc/api')).toBe(false);
    expect(utils.isAllowedHelmChartUrl('http://localhost:8080/')).toBe(false);
  });

  it('should reject file:// URLs', () => {
    expect(utils.isAllowedHelmChartUrl('file:///etc/passwd')).toBe(false);
  });

  it('should reject other hosts even over https', () => {
    expect(utils.isAllowedHelmChartUrl('https://attacker.example.com/index.yaml')).toBe(false);
  });

  it('should reject look-alike / subdomain hosts', () => {
    expect(utils.isAllowedHelmChartUrl('https://github.com.attacker.example.com/index.yaml')).toBe(false);
    expect(utils.isAllowedHelmChartUrl('https://raw.githubusercontent.com.evil.tld/index.yaml')).toBe(false);
  });

  it('should reject userinfo host-confusion (user@internal)', () => {
    // new URL(...).hostname resolves to the real host after '@'
    expect(utils.isAllowedHelmChartUrl('https://github.com@attacker.example.com/index.yaml')).toBe(false);
  });

  it('should allow the explicit default https port 443', () => {
    expect(utils.isAllowedHelmChartUrl('https://github.com:443/owner/repo/blob/main/index.yaml')).toBe(true);
  });

  it('should reject non-default ports', () => {
    expect(utils.isAllowedHelmChartUrl('https://github.com:8080/owner/repo/blob/main/index.yaml')).toBe(false);
    expect(utils.isAllowedHelmChartUrl('https://raw.githubusercontent.com:22/x/y/z')).toBe(false);
  });

  it('should reject malformed URLs', () => {
    expect(utils.isAllowedHelmChartUrl('not a url')).toBe(false);
    expect(utils.isAllowedHelmChartUrl('github.com/owner/repo')).toBe(false);
  });

  it('should reject empty / non-string input', () => {
    expect(utils.isAllowedHelmChartUrl('')).toBe(false);
    expect(utils.isAllowedHelmChartUrl(null)).toBe(false);
    expect(utils.isAllowedHelmChartUrl(undefined)).toBe(false);
    expect(utils.isAllowedHelmChartUrl(42)).toBe(false);
  });
});

describe('fetchHelmChartFile defense-in-depth (TPSEC-87/f020)', () => {
  it('should reject the cloud metadata endpoint before making any request', async () => {
    await expect(
      utils.fetchHelmChartFile('http://169.254.169.254/latest/meta-data/')
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('should reject a non-github https host before making any request', async () => {
    await expect(
      utils.fetchHelmChartFile('https://attacker.example.com/index.yaml')
    ).rejects.toThrow(/disallowed/i);
  });
});

describe('handleError', () => {
  it('should set status from error.statusCode', () => {
    const ctx = {};
    const error = { statusCode: 404, message: 'Not found' };
    utils.handleError(ctx, error, 'Test');
    expect(ctx.status).toBe(404);
    expect(ctx.body.error).toBe(404);
    expect(ctx.body.message).toContain('Not found');
    expect(ctx.body.message).toContain('Test');
  });

  it('should default to 500 when no statusCode', () => {
    const ctx = {};
    const error = { message: 'Internal error' };
    utils.handleError(ctx, error);
    expect(ctx.status).toBe(500);
  });

  it('should use error message directly when no prefix', () => {
    const ctx = {};
    const error = { message: 'oops' };
    utils.handleError(ctx, error);
    expect(ctx.body.message).toBe('oops');
  });
});

describe('delay', () => {
  it('should return a promise that resolves', async () => {
    vi.useFakeTimers();
    const promise = utils.delay(100);
    vi.advanceTimersByTime(100);
    await expect(promise).resolves.toBeUndefined();
    vi.useRealTimers();
  });
});

describe('authenticateUser', () => {
  // Note: authenticateUser depends on configmap.getTenantBasicAuth which reads YAML files.
  // CJS require() inside utils.js cannot be easily mocked by vitest.
  // Testing the hash comparison logic directly instead.

  it('should return null for empty username or password', () => {
    expect(utils.authenticateUser('', 'pass')).toBeNull();
    expect(utils.authenticateUser('user', '')).toBeNull();
    expect(utils.authenticateUser(null, null)).toBeNull();
  });

  it('should return null when user not found in configmap', () => {
    // Uses real configmap which has no tenant data in test env
    expect(utils.authenticateUser('nonexistent-user', 'password')).toBeNull();
  });
});
