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

// Regression test for TPSEC-79: the MCP JWT signing secret must NOT fall back to a
// publicly-exposed value (GIT_COMMIT is served unauthenticated at
// /cic2-ws/v1/ui-properties, baked into the client bundle, and is the public GHCR
// image tag; 'dev' is a well-known constant). When MCP_JWT_SECRET is empty/unset the
// module must generate a private random secret so tokens forged with those public
// values are rejected; when it IS configured, that exact secret must be used.
//
// jwt.js resolves SECRET once at module-load time, so each scenario re-loads the
// module fresh via vi.resetModules() + a dynamic import, with env set through
// vi.stubEnv (restored in afterEach). This makes the test self-contained and
// independent of file ordering / vitest isolation settings — no top-level env
// mutation leaks to (or from) the sibling jwt.test.js / auth-middleware.test.js.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import jsonwebtoken from 'jsonwebtoken';

// A stand-in for a real deployment's GIT_COMMIT — the public value an attacker knows.
const PUBLIC_GIT_COMMIT = 'deadbeefcafebabe1234567890abcdef12345678';

// Load a fresh copy of jwt.js with the given MCP_JWT_SECRET and a public GIT_COMMIT.
async function loadJwt(mcpJwtSecret) {
  vi.resetModules();
  vi.stubEnv('GIT_COMMIT', PUBLIC_GIT_COMMIT);
  vi.stubEnv('MCP_JWT_SECRET', mcpJwtSecret);
  return import('./jwt.js');
}

function forge(secret) {
  return jsonwebtoken.sign(
    { email: 'attacker@example.com', sub: 'attacker@example.com', scope: 'mcp' },
    secret,
    { algorithm: 'HS256' },
  );
}

// jwt.js -> secret.js warns at module-load time when no secret is configured
// (exercised by several cases below). Stub console.warn so these expected warnings
// don't pollute CI logs; each loadJwt() re-imports the module within a test, so a
// per-test spy captures the load-time warning.
let warnSpy;
beforeEach(() => {
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
  vi.unstubAllEnvs();
});

describe('MCP JWT secret does not fall back to publicly-exposed values (TPSEC-79)', () => {
  it('rejects tokens forged with GIT_COMMIT or "dev" when the secret is empty (Helm default)', async () => {
    const jwt = await loadJwt('');
    expect(() => jwt.verifyAccessToken(forge(PUBLIC_GIT_COMMIT))).toThrow();
    expect(() => jwt.verifyAccessToken(forge('dev'))).toThrow();
  });

  it('rejects tokens forged with GIT_COMMIT when the secret is whitespace-only', async () => {
    const jwt = await loadJwt('   ');
    expect(() => jwt.verifyAccessToken(forge(PUBLIC_GIT_COMMIT))).toThrow();
    expect(() => jwt.verifyAccessToken(forge('   '))).toThrow();
  });

  it('still issues and verifies its own tokens with a generated random secret', async () => {
    const jwt = await loadJwt('');
    const token = jwt.createAccessToken({
      email: 'user@example.com',
      name: 'Test User',
      client_id: 'test-client',
      scope: 'mcp',
    });
    const decoded = jwt.verifyAccessToken(token);
    expect(decoded.email).toBe('user@example.com');
    expect(decoded.scope).toBe('mcp');
  });

  it('uses an explicitly configured MCP_JWT_SECRET (external token with it verifies)', async () => {
    const configured = 'a-private-high-entropy-configured-secret';
    const jwt = await loadJwt(configured);
    // A token signed out-of-band with the configured secret must verify...
    const external = forge(configured);
    expect(() => jwt.verifyAccessToken(external)).not.toThrow();
    // ...while a token forged with the public GIT_COMMIT must still be rejected.
    expect(() => jwt.verifyAccessToken(forge(PUBLIC_GIT_COMMIT))).toThrow();
  });

  it('trims surrounding whitespace from a configured MCP_JWT_SECRET', async () => {
    const core = 'a-private-high-entropy-configured-secret';
    const jwt = await loadJwt(`\n  ${core}  \n`);
    // The effective key is the trimmed value, so a token signed with the trimmed
    // secret verifies and one signed with the raw (untrimmed) value does not.
    expect(() => jwt.verifyAccessToken(forge(core))).not.toThrow();
    expect(() => jwt.verifyAccessToken(forge(`\n  ${core}  \n`))).toThrow();
  });
});

describe('MCP JWT key rotation (comma-separated MCP_JWT_SECRET)', () => {
  const OLD = 'old-private-high-entropy-key-000000';
  const NEW = 'new-private-high-entropy-key-111111';
  const payload = { email: 'u@example.com', name: 'u', client_id: 'c', scope: 'mcp' };

  it('verifies a token signed with a rotated-out key (verify against any configured key)', async () => {
    const jwt = await loadJwt(`${NEW},${OLD}`);
    // A token signed out-of-band with the OLD key still verifies after rotation.
    expect(() => jwt.verifyAccessToken(forge(OLD))).not.toThrow();
    // Newly-issued tokens verify too.
    const issued = jwt.createAccessToken(payload);
    expect(jwt.verifyAccessToken(issued).email).toBe('u@example.com');
  });

  it('signs new tokens with the FIRST (primary) key', async () => {
    const jwt = await loadJwt(`${NEW},${OLD}`);
    const issued = jwt.createAccessToken(payload);
    expect(() => jsonwebtoken.verify(issued, NEW, { algorithms: ['HS256'] })).not.toThrow();
    expect(() => jsonwebtoken.verify(issued, OLD, { algorithms: ['HS256'] })).toThrow();
  });

  it('rejects a token signed with a key not in the configured set', async () => {
    const jwt = await loadJwt(`${NEW},${OLD}`);
    expect(() => jwt.verifyAccessToken(forge('some-other-key-not-configured'))).toThrow();
  });
});
