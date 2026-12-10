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

// PCP-22798 end-to-end regression: an MCP client registers once and obtains a
// refresh token, then the server "restarts" (pod restart / redeploy). Because the
// client registration and refresh token are now stateless, signed artifacts (not
// in-memory Maps) and MCP_JWT_SECRET is stable, BOTH must keep working after the
// restart — the client neither re-registers nor re-authenticates. Before the fix,
// the in-memory `clients` and `refreshTokens` Maps were wiped on restart, forcing
// a full interactive re-auth every time.
// Capture the original MCP_JWT_SECRET so afterAll can restore it — otherwise this
// module-scope mutation could leak into other suites when vitest shares a worker
// process (mirrors jwt.regression.test.js).
const ORIG_MCP_JWT_SECRET = process.env.MCP_JWT_SECRET;
process.env.MCP_JWT_SECRET = 'restart-secret';

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';

const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
afterAll(() => {
  warnSpy.mockRestore();
  if (ORIG_MCP_JWT_SECRET === undefined) delete process.env.MCP_JWT_SECRET;
  else process.env.MCP_JWT_SECRET = ORIG_MCP_JWT_SECRET;
});

const REDIRECT_URI = 'https://client.example.com/callback';

function pkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

// A fresh module graph with the same MCP_JWT_SECRET models a pod restart/redeploy:
// every in-memory Map is empty again, but the signing key is unchanged.
async function loadServerInstance() {
  vi.resetModules();
  const oauth = await import('./oauth.js');
  oauth._deps.configMap = { getAccountBySsoUser: () => [{ roles: [] }] };
  return oauth;
}

describe('OAuth state survives a server restart (PCP-22798)', () => {
  let clientId;
  let refreshToken;

  beforeAll(async () => {
    const oauth = await loadServerInstance();

    // 1. Dynamic Client Registration.
    const reg = oauth.registerClient({ redirect_uris: [REDIRECT_URI], client_name: 'MCP Client' });
    clientId = reg.client_id;
    expect(reg).not.toHaveProperty('error');

    // 2. Authorization-code + PKCE flow to mint the first token pair.
    const { verifier, challenge } = pkcePair();
    const auth = oauth.generateAuthCode({
      email: 'user@example.com',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    expect(auth).toHaveProperty('code');

    const token = oauth.exchangeToken({
      grant_type: 'authorization_code',
      code: auth.code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
    });
    expect(token).toHaveProperty('access_token');
    expect(token).toHaveProperty('refresh_token');
    refreshToken = token.refresh_token;
  });

  it('accepts a client_id registered before the restart (no re-registration)', async () => {
    const restarted = await loadServerInstance();
    const { challenge } = pkcePair();

    const auth = restarted.generateAuthCode({
      email: 'user@example.com',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });

    expect(auth).not.toHaveProperty('error');
    expect(auth).toHaveProperty('code');
  });

  it('honors a refresh token issued before the restart (silent refresh, no re-auth)', async () => {
    const restarted = await loadServerInstance();

    const refreshed = restarted.exchangeToken({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });

    expect(refreshed).not.toHaveProperty('error');
    expect(refreshed).toHaveProperty('access_token');
    expect(refreshed).toHaveProperty('refresh_token');
    expect(refreshed).toHaveProperty('scope', 'mcp');
  });
});
