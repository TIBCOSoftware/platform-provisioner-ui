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

// Capture the original MCP_JWT_SECRET so afterAll can restore it — otherwise this
// module-scope mutation could leak into other suites when vitest shares a worker
// process (mirrors jwt.regression.test.js).
const ORIG_MCP_JWT_SECRET = process.env.MCP_JWT_SECRET;
process.env.MCP_JWT_SECRET = 'test-secret';

import { describe, it, expect, vi, afterAll } from 'vitest';
import jsonwebtoken from 'jsonwebtoken';

const jwt = await import('./jwt.js');

afterAll(() => {
  if (ORIG_MCP_JWT_SECRET === undefined) delete process.env.MCP_JWT_SECRET;
  else process.env.MCP_JWT_SECRET = ORIG_MCP_JWT_SECRET;
});

describe('createAccessToken', () => {
  it('should return a non-empty string', () => {
    const token = jwt.createAccessToken({
      email: 'user@example.com',
      name: 'Test User',
      client_id: 'test-client',
      scope: 'mcp',
    });
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThan(0);
  });

  it('should be verifiable with verifyAccessToken', () => {
    const token = jwt.createAccessToken({
      email: 'user@example.com',
      name: 'Test User',
      client_id: 'test-client',
      scope: 'mcp',
    });
    const decoded = jwt.verifyAccessToken(token);
    expect(decoded).toBeDefined();
  });

  it('should contain email, name, client_id, scope, sub, token_use, exp, iat in decoded token', () => {
    const token = jwt.createAccessToken({
      email: 'user@example.com',
      name: 'Test User',
      client_id: 'test-client',
      scope: 'mcp',
    });
    const decoded = jwt.verifyAccessToken(token);
    expect(decoded.email).toBe('user@example.com');
    expect(decoded.name).toBe('Test User');
    expect(decoded.client_id).toBe('test-client');
    expect(decoded.scope).toBe('mcp');
    expect(decoded.sub).toBe('user@example.com');
    expect(decoded.token_use).toBe('access');
    expect(decoded.exp).toEqual(expect.any(Number));
    expect(decoded.iat).toEqual(expect.any(Number));
  });
});

describe('verifyAccessToken', () => {
  it('should return decoded payload for valid token', () => {
    const token = jwt.createAccessToken({
      email: 'verify@example.com',
      name: 'Verify User',
      client_id: 'verify-client',
      scope: 'mcp',
    });
    const decoded = jwt.verifyAccessToken(token);
    expect(decoded.email).toBe('verify@example.com');
    expect(decoded.name).toBe('Verify User');
  });

  it('should throw for invalid token', () => {
    expect(() => jwt.verifyAccessToken('not-a-valid-token')).toThrow();
  });

  it('should throw for token signed with different secret', () => {
    const token = jsonwebtoken.sign(
      { email: 'wrong@example.com', sub: 'wrong@example.com' },
      'wrong-secret',
      { algorithm: 'HS256' },
    );
    expect(() => jwt.verifyAccessToken(token)).toThrow();
  });

  // token_use guard: refresh tokens and the (public) client_id are signed with the
  // same key as access tokens, so verifyAccessToken must reject them to stop one
  // artifact being replayed as a bearer access token.
  it('should throw when a refresh token is presented as an access token', () => {
    const refresh = jwt.createRefreshToken('user@example.com', 'client-1');
    expect(() => jwt.verifyAccessToken(refresh)).toThrow();
  });

  it('should throw when a client_id is presented as an access token', () => {
    const clientId = jwt.createClientId({
      redirect_uris: ['https://example.com/callback'],
      client_name: 'App',
    });
    expect(() => jwt.verifyAccessToken(clientId)).toThrow();
  });

  // A validly-signed token with NO token_use is still accepted as an access token
  // (backward-compatible; forging one already requires the signing key). Only the
  // wrong token_use ('refresh'/'client') is rejected.
  it('should accept a validly-signed token that lacks token_use', () => {
    const claimless = jsonwebtoken.sign(
      { email: 'user@example.com', sub: 'user@example.com', scope: 'mcp' },
      'test-secret',
      { algorithm: 'HS256' },
    );
    expect(() => jwt.verifyAccessToken(claimless)).not.toThrow();
  });
});

describe('createRefreshToken / verifyRefreshToken', () => {
  it('should create a non-empty string token', () => {
    const token = jwt.createRefreshToken('refresh@example.com', 'client-1');
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThan(0);
  });

  it('should return { email, clientId } for valid token', () => {
    const token = jwt.createRefreshToken('refresh@example.com', 'client-1');
    const result = jwt.verifyRefreshToken(token);
    expect(result).toEqual({
      email: 'refresh@example.com',
      clientId: 'client-1',
    });
  });

  // Stateless: unlike the previous in-memory Map, a refresh token is NOT single-use
  // — it stays valid until it expires (this is what lets it survive a restart).
  it('should remain valid across repeated verification (not single-use)', () => {
    const token = jwt.createRefreshToken('multi@example.com', 'client-2');
    expect(jwt.verifyRefreshToken(token)).toEqual({ email: 'multi@example.com', clientId: 'client-2' });
    expect(jwt.verifyRefreshToken(token)).toEqual({ email: 'multi@example.com', clientId: 'client-2' });
  });

  it('should return null for a malformed token', () => {
    expect(jwt.verifyRefreshToken('nonsense')).toBeNull();
  });

  it('should return null for a token signed with a different secret', () => {
    const forged = jsonwebtoken.sign(
      { email: 'a@b.com', clientId: 'c', token_use: 'refresh' },
      'wrong-secret',
      { algorithm: 'HS256' },
    );
    expect(jwt.verifyRefreshToken(forged)).toBeNull();
  });

  it('should return null when an access token is presented as a refresh token', () => {
    const access = jwt.createAccessToken({
      email: 'user@example.com',
      name: 'User',
      client_id: 'c',
      scope: 'mcp',
    });
    expect(jwt.verifyRefreshToken(access)).toBeNull();
  });

  it('should return null for an expired refresh token', () => {
    const expired = jsonwebtoken.sign(
      { email: 'a@b.com', clientId: 'c', token_use: 'refresh' },
      'test-secret',
      { algorithm: 'HS256', expiresIn: -10 },
    );
    expect(jwt.verifyRefreshToken(expired)).toBeNull();
  });
});

describe('createClientId / verifyClientId', () => {
  it('should round-trip redirect_uris and client_name', () => {
    const clientId = jwt.createClientId({
      redirect_uris: ['https://example.com/callback', 'https://example.com/cb2'],
      client_name: 'My App',
    });
    expect(typeof clientId).toBe('string');
    const decoded = jwt.verifyClientId(clientId);
    expect(decoded).toEqual({
      redirect_uris: ['https://example.com/callback', 'https://example.com/cb2'],
      client_name: 'My App',
    });
  });

  it('should return null for a malformed client_id', () => {
    expect(jwt.verifyClientId('unknown-client')).toBeNull();
  });

  it('should return null for a client_id whose redirect_uris were tampered', () => {
    const clientId = jwt.createClientId({
      redirect_uris: ['https://example.com/callback'],
      client_name: 'App',
    });
    // Flip a character in the payload segment — the HMAC no longer matches.
    const parts = clientId.split('.');
    parts[1] = parts[1].slice(0, -2) + (parts[1].slice(-2) === 'AA' ? 'BB' : 'AA');
    expect(jwt.verifyClientId(parts.join('.'))).toBeNull();
  });

  it('should return null when a refresh token is presented as a client_id', () => {
    const refresh = jwt.createRefreshToken('user@example.com', 'c');
    expect(jwt.verifyClientId(refresh)).toBeNull();
  });
});

// PCP-22798 regression at the jwt layer: with a STABLE MCP_JWT_SECRET, tokens and
// client_ids minted before a "restart" still verify afterwards, because nothing is
// held in per-process memory. Re-importing the module models a pod restart/redeploy
// (fresh module state) that keeps the same signing key.
describe('stateless persistence across a simulated restart (PCP-22798)', () => {
  it('verifies a refresh token and client_id minted by a previous module instance', async () => {
    const before = await import('./jwt.js');
    const refresh = before.createRefreshToken('user@example.com', 'client-1');
    const clientId = before.createClientId({
      redirect_uris: ['https://example.com/callback'],
      client_name: 'App',
    });

    // Simulate a restart: fresh module graph, same MCP_JWT_SECRET still in env.
    vi.resetModules();
    const after = await import('./jwt.js');

    expect(after.verifyRefreshToken(refresh)).toEqual({ email: 'user@example.com', clientId: 'client-1' });
    expect(after.verifyClientId(clientId)).toEqual({
      redirect_uris: ['https://example.com/callback'],
      client_name: 'App',
    });
  });
});
