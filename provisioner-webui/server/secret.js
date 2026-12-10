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

// Values that must never be used as a signing secret: empty, or the historical
// insecure fallbacks. GIT_COMMIT is a publicly-disclosed build identifier
// (exposed via /ui-properties, the vite APP_VERSION bundle, and the public image
// tag), so it can never serve as an HMAC/JWT key. 'dev' is a world-known static.
const INSECURE_SECRETS = new Set(['', 'dev']);

// Random secrets generated per env-var name, so that distinct callers (e.g. the
// koa-session key vs the MCP JWT secret) never accidentally share the same key,
// while a single caller stays stable for the lifetime of the process.
const generated = new Map();

/**
 * Resolve one or more signing keys from an environment variable.
 *
 * Precedence:
 *   1. If the env var yields at least one safe key, use it. A comma-separated
 *      value is split into multiple keys (koa `app.keys` accepts an array;
 *      Keygrip signs with the first and verifies against any — this enables key
 *      rotation). Empty/insecure entries — and any key equal to the public
 *      GIT_COMMIT — are dropped per key, so they never become live keys.
 *   2. Otherwise generate a cryptographically-random per-process secret and warn.
 *
 * It NEVER falls back to a publicly-derivable value (e.g. GIT_COMMIT) or 'dev'.
 *
 * @param {string} envVarName - name of the environment variable to read.
 * @returns {string[]} a non-empty array of signing keys.
 */
function signingKeys(envVarName) {
  // Split into candidate keys (a comma-separated value enables key rotation),
  // then drop any that are empty or insecure. Filtering AFTER the split — and
  // per key — means a bad entry inside a list (e.g. "dev,real-secret", or a key
  // equal to the publicly-exposed GIT_COMMIT) can never slip through as a live
  // signing key.
  const publicCommit = (process.env.GIT_COMMIT || '').trim();
  const keys = (process.env[envVarName] || '')
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k && !INSECURE_SECRETS.has(k) && k !== publicCommit);
  if (keys.length) {
    return keys;
  }

  if (!generated.has(envVarName)) {
    generated.set(envVarName, crypto.randomBytes(32).toString('hex'));
    console.warn(
      `[secret] ${envVarName} is not set to a secure value; generated a random ` +
      `signing secret for this process. Sessions/tokens will NOT persist across ` +
      `restarts or multiple replicas. Set ${envVarName} (from a Kubernetes Secret) ` +
      `for a stable, multi-replica deployment.`,
    );
  }
  return [generated.get(envVarName)];
}

/**
 * Resolve a single signing secret (the first/primary key) from an env variable.
 * See {@link signingKeys} for resolution rules.
 *
 * @param {string} envVarName - name of the environment variable to read.
 * @returns {string} the primary signing secret.
 */
function signingSecret(envVarName) {
  return signingKeys(envVarName)[0];
}

module.exports = { signingKeys, signingSecret };
