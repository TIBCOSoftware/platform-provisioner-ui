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

'use strict';

const jwt = require('jsonwebtoken');
const { signingKeys } = require('../secret');

// JWT signing keys — MUST be secret and unpredictable. Read MCP_JWT_SECRET
// (from a Kubernetes Secret), else a random per-process key is generated.
// Never derive from a publicly-disclosed value such as GIT_COMMIT.
// A comma-separated MCP_JWT_SECRET enables key rotation, mirroring SESSION_SECRET:
// sign with the first (primary) key, but verify against ANY configured key so a
// rotation doesn't invalidate tokens signed with the previous key.
const KEYS = signingKeys('MCP_JWT_SECRET');
const SIGNING_KEY = KEYS[0];
const ACCESS_TOKEN_EXPIRY = '8h';
const REFRESH_TOKEN_EXPIRY = '30d';

// token_use pins each JWT to a single purpose so one artifact can never be
// replayed as another (they all share SIGNING_KEY). A refresh token or the
// public client_id must NOT pass as a bearer access token, and vice versa.
const TOKEN_USE_ACCESS = 'access';
const TOKEN_USE_REFRESH = 'refresh';
const TOKEN_USE_CLIENT = 'client';

// Verify against each configured key so a rotated-out (but still-valid) token
// keeps working. Throws the last error only if NO key verifies.
function verifyWithAnyKey(token) {
  let lastErr;
  for (const key of KEYS) {
    try {
      return jwt.verify(token, key, { algorithms: ['HS256'] });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

function createAccessToken(payload) {
  return jwt.sign(
    {
      sub: payload.email,
      email: payload.email,
      name: payload.name,
      client_id: payload.client_id,
      scope: payload.scope,
      token_use: TOKEN_USE_ACCESS,
    },
    SIGNING_KEY,
    { algorithm: 'HS256', expiresIn: ACCESS_TOKEN_EXPIRY },
  );
}

function verifyAccessToken(token) {
  const decoded = verifyWithAnyKey(token);
  // Reject a refresh token or the public client_id (both signed with the same key)
  // being replayed as a bearer access token — they carry token_use 'refresh'/'client'.
  // A token with NO token_use stays accepted: this is what keeps a plain access token
  // (incl. one signed out-of-band with the configured secret, e.g. the TPSEC-79 key
  // tests) valid, and requiring token_use here would add no security — forging a
  // claimless token already needs SIGNING_KEY, and a key holder could just as easily
  // set token_use:'access'.
  if (decoded.token_use && decoded.token_use !== TOKEN_USE_ACCESS) {
    throw new jwt.JsonWebTokenError('unexpected token_use');
  }
  return decoded;
}

// Refresh tokens are stateless, signed JWTs (not a server-side Map): they survive
// pod restarts, redeploys and multiple replicas as long as MCP_JWT_SECRET is
// stable — so a client authenticates once and then silently refreshes for the
// token's full lifetime with no interactive re-auth (PCP-22798). Trade-off: no
// server-side single-use/reuse-detection — a refresh token stays valid until it
// expires (rotation on use still issues a fresh one to slide the window).
function createRefreshToken(email, clientId) {
  return jwt.sign(
    { sub: email, email, clientId, token_use: TOKEN_USE_REFRESH },
    SIGNING_KEY,
    { algorithm: 'HS256', expiresIn: REFRESH_TOKEN_EXPIRY },
  );
}

function verifyRefreshToken(token) {
  try {
    const decoded = verifyWithAnyKey(token);
    if (decoded.token_use !== TOKEN_USE_REFRESH) return null;
    return { email: decoded.email, clientId: decoded.clientId };
  } catch {
    return null;
  }
}

// The client_id is itself a stateless, signed JWT that self-encodes the client's
// registered redirect_uris — so a DCR registration survives restarts/redeploys
// with no server-side client store (PCP-22798, root cause 1). It is not secret
// (returned by /oauth/register and sent on /oauth/authorize); integrity, not
// confidentiality, is what matters — its redirect_uris cannot be forged/tampered
// without SIGNING_KEY. No expiry: a registered client stays usable indefinitely.
function createClientId(metadata) {
  return jwt.sign(
    { redirect_uris: metadata.redirect_uris, client_name: metadata.client_name, token_use: TOKEN_USE_CLIENT },
    SIGNING_KEY,
    { algorithm: 'HS256' },
  );
}

function verifyClientId(clientId) {
  try {
    const decoded = verifyWithAnyKey(clientId);
    if (decoded.token_use !== TOKEN_USE_CLIENT) return null;
    return { redirect_uris: decoded.redirect_uris, client_name: decoded.client_name };
  } catch {
    return null;
  }
}

module.exports = {
  createAccessToken,
  verifyAccessToken,
  createRefreshToken,
  verifyRefreshToken,
  createClientId,
  verifyClientId,
};
