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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// secret.js caches generated random secrets per env-var name at module scope,
// so each test uses a UNIQUE env-var name to avoid cross-test contamination.
const { signingKeys, signingSecret } = await import('./secret.js');

describe('signingKeys — configured value', () => {
  it('returns the configured env value as a single key', () => {
    process.env.TEST_SECRET_SINGLE = 's3cr3t-value';
    expect(signingKeys('TEST_SECRET_SINGLE')).toEqual(['s3cr3t-value']);
    delete process.env.TEST_SECRET_SINGLE;
  });

  it('splits a comma-separated value into multiple keys (rotation)', () => {
    process.env.TEST_SECRET_MULTI = 'new-key, old-key ,older-key';
    expect(signingKeys('TEST_SECRET_MULTI')).toEqual(['new-key', 'old-key', 'older-key']);
    delete process.env.TEST_SECRET_MULTI;
  });
});

describe('signingKeys — insecure / empty values are ignored', () => {
  let warnSpy;
  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("ignores the 'dev' sentinel and generates a random key with a warning", () => {
    process.env.TEST_SECRET_DEV = 'dev';
    const keys = signingKeys('TEST_SECRET_DEV');
    expect(keys[0]).not.toBe('dev');
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/); // 32 random bytes hex-encoded
    expect(warnSpy).toHaveBeenCalledOnce();
    delete process.env.TEST_SECRET_DEV;
  });

  it('generates a random key when the env var is unset', () => {
    delete process.env.TEST_SECRET_UNSET;
    const keys = signingKeys('TEST_SECRET_UNSET');
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("drops an insecure 'dev' entry from within a comma-separated list", () => {
    process.env.TEST_SECRET_MIXED = 'dev, real-secret';
    expect(signingKeys('TEST_SECRET_MIXED')).toEqual(['real-secret']);
    delete process.env.TEST_SECRET_MIXED;
  });

  it('generates a random key when the value is only commas/whitespace', () => {
    process.env.TEST_SECRET_COMMAS = ' , , ';
    const keys = signingKeys('TEST_SECRET_COMMAS');
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
    delete process.env.TEST_SECRET_COMMAS;
  });
});

describe('signingKeys — random fallback stability & isolation', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the SAME generated key across calls within a process', () => {
    delete process.env.TEST_SECRET_STABLE;
    const first = signingKeys('TEST_SECRET_STABLE')[0];
    const second = signingKeys('TEST_SECRET_STABLE')[0];
    expect(second).toBe(first);
  });

  it('generates DISTINCT keys for different env-var names', () => {
    delete process.env.TEST_SECRET_A;
    delete process.env.TEST_SECRET_B;
    const a = signingKeys('TEST_SECRET_A')[0];
    const b = signingKeys('TEST_SECRET_B')[0];
    expect(a).not.toBe(b);
  });
});

describe('signingKeys — GIT_COMMIT regression (TPSEC-76)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never falls back to the publicly-exposed GIT_COMMIT value', () => {
    const publicSha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
    process.env.GIT_COMMIT = publicSha;
    delete process.env.TEST_SECRET_NO_GIT_COMMIT;

    const keys = signingKeys('TEST_SECRET_NO_GIT_COMMIT');
    expect(keys).not.toContain(publicSha);
    expect(keys[0]).not.toBe(publicSha);

    delete process.env.GIT_COMMIT;
  });

  it('rejects a key even when it is explicitly configured to equal GIT_COMMIT', () => {
    const publicSha = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
    process.env.GIT_COMMIT = publicSha;
    process.env.TEST_SECRET_EQ_GIT_COMMIT = publicSha;

    const keys = signingKeys('TEST_SECRET_EQ_GIT_COMMIT');
    expect(keys).not.toContain(publicSha);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/); // fell through to a random key

    delete process.env.GIT_COMMIT;
    delete process.env.TEST_SECRET_EQ_GIT_COMMIT;
  });
});

describe('signingSecret', () => {
  it('returns the first key from signingKeys', () => {
    process.env.TEST_SECRET_FIRST = 'primary,secondary';
    expect(signingSecret('TEST_SECRET_FIRST')).toBe('primary');
    delete process.env.TEST_SECRET_FIRST;
  });
});
