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

const crypto = require('crypto');

const authCodes = new Map();

// Bounds for public (unauthenticated) DCR input. Since redirect_uris and
// client_name are signed verbatim into the client_id — a JWT that then travels as
// a URL query param on /oauth/authorize — cap their count/size so a caller cannot
// mint an oversized client_id (URL/header limits) or inflate verification cost.
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH = 2048;
const MAX_CLIENT_NAME_LENGTH = 256;

const deps = {
  configMap: require('../configmap'),
  jwt: require('./jwt'),
};

exports.getProtectedResourceMetadata = function (baseUrl) {
  return {
    resource: baseUrl + '/mcp',
    authorization_servers: [baseUrl],
    bearer_methods_supported: ['header'],
  };
};

exports.getAuthorizationServerMetadata = function (baseUrl) {
  return {
    issuer: baseUrl,
    authorization_endpoint: baseUrl + '/oauth/authorize',
    token_endpoint: baseUrl + '/oauth/token',
    registration_endpoint: baseUrl + '/oauth/register',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    // offline_access advertises that the AS issues long-lived refresh tokens, so
    // an MCP client can silently refresh instead of re-authenticating (PCP-22798).
    scopes_supported: ['mcp', 'offline_access'],
  };
};

exports.registerClient = function (body) {
  if (!Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0) {
    return { error: 'invalid_client_metadata', error_description: 'redirect_uris must be a non-empty array' };
  }

  if (
    body.redirect_uris.length > MAX_REDIRECT_URIS ||
    !body.redirect_uris.every(
      (u) => typeof u === 'string' && u.length > 0 && u.length <= MAX_REDIRECT_URI_LENGTH,
    )
  ) {
    return {
      error: 'invalid_client_metadata',
      error_description:
        'redirect_uris must contain 1-' + MAX_REDIRECT_URIS + ' non-empty strings, each up to ' +
        MAX_REDIRECT_URI_LENGTH + ' characters',
    };
  }

  if (
    body.client_name != null &&
    (typeof body.client_name !== 'string' || body.client_name.length > MAX_CLIENT_NAME_LENGTH)
  ) {
    return {
      error: 'invalid_client_metadata',
      error_description: 'client_name must be a string up to ' + MAX_CLIENT_NAME_LENGTH + ' characters',
    };
  }

  // The client_id is a stateless, signed JWT that self-encodes redirect_uris —
  // no server-side client store, so a registration survives restarts/redeploys
  // and never needs re-registration (PCP-22798, root cause 1).
  const clientId = deps.jwt.createClientId({
    redirect_uris: body.redirect_uris,
    client_name: body.client_name,
  });
  return {
    client_id: clientId,
    redirect_uris: body.redirect_uris,
    client_name: body.client_name,
  };
};

exports.generateAuthCode = function (params) {
  const client = deps.jwt.verifyClientId(params.client_id);
  if (!client) {
    return { error: 'invalid_request', error_description: 'Unknown client_id' };
  }

  if (!client.redirect_uris.includes(params.redirect_uri)) {
    return { error: 'invalid_request', error_description: 'redirect_uri does not match registered URIs' };
  }

  const accounts = deps.configMap.getAccountBySsoUser(params.email);
  if (!accounts || accounts.length === 0) {
    return { error: 'access_denied', error_description: 'No accounts found for this user' };
  }

  const code = crypto.randomBytes(32).toString('hex');
  authCodes.set(code, {
    email: params.email,
    clientId: params.client_id,
    redirectUri: params.redirect_uri,
    codeChallenge: params.code_challenge,
    codeChallengeMethod: params.code_challenge_method,
    expiresAt: Date.now() + 10 * 60 * 1000,
  });

  return {
    code,
    redirectUri: params.redirect_uri,
    state: params.state,
  };
};

exports.exchangeToken = function (body) {
  if (body.grant_type === 'authorization_code') {
    const stored = authCodes.get(body.code);
    if (!stored || stored.expiresAt < Date.now()) {
      authCodes.delete(body.code);
      return { error: 'invalid_grant', error_description: 'Authorization code is invalid or expired' };
    }

    if (body.client_id !== stored.clientId) {
      return { error: 'invalid_grant', error_description: 'client_id mismatch' };
    }

    if (body.redirect_uri !== stored.redirectUri) {
      return { error: 'invalid_grant', error_description: 'redirect_uri mismatch' };
    }

    const hash = crypto.createHash('sha256').update(body.code_verifier).digest();
    const computed = hash.toString('base64url');
    if (computed !== stored.codeChallenge) {
      return { error: 'invalid_grant', error_description: 'PKCE verification failed' };
    }

    authCodes.delete(body.code);

    const accessToken = deps.jwt.createAccessToken({
      email: stored.email,
      name: stored.email,
      client_id: stored.clientId,
      scope: 'mcp',
    });
    const refreshToken = deps.jwt.createRefreshToken(stored.email, stored.clientId);

    return {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 28800,
      refresh_token: refreshToken,
      scope: 'mcp',
    };
  }

  if (body.grant_type === 'refresh_token') {
    const payload = deps.jwt.verifyRefreshToken(body.refresh_token);
    if (!payload) {
      return { error: 'invalid_grant', error_description: 'Refresh token is invalid or expired' };
    }

    // Re-check authorization on every refresh. Since the refresh token is now
    // stateless and long-lived, without this a deprovisioned user could keep
    // minting access tokens for the full refresh lifetime (the old in-memory Maps
    // used to drop that access on restart). Mirrors generateAuthCode's account
    // check so revoking a user's accounts cuts off refresh within one access-token
    // TTL — the practical revocation lever for stateless tokens.
    const accounts = deps.configMap.getAccountBySsoUser(payload.email);
    if (!accounts || accounts.length === 0) {
      return { error: 'access_denied', error_description: 'No accounts found for this user' };
    }

    const accessToken = deps.jwt.createAccessToken({
      email: payload.email,
      name: payload.email,
      client_id: payload.clientId,
      scope: 'mcp',
    });
    const refreshToken = deps.jwt.createRefreshToken(payload.email, payload.clientId);

    return {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 28800,
      refresh_token: refreshToken,
      scope: 'mcp',
    };
  }

  return { error: 'unsupported_grant_type' };
};

exports._deps = deps;
