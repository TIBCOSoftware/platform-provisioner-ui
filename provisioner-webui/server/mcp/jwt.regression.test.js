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

// TPSEC-76 integration regression: even when the publicly-exposed GIT_COMMIT is
// present and no explicit MCP_JWT_SECRET is set, the MCP JWT module must NOT sign
// or verify with GIT_COMMIT — proving the vulnerability is closed at the actual
// call site (jwt.js), not just in the secret helper.
//
// The env is arranged BEFORE importing jwt.js so its module-load-time SECRET is
// captured under these conditions.
const PUBLIC_GIT_COMMIT = 'cafebabecafebabecafebabecafebabecafebabe';
// Preserve the original env so this module-scope mutation doesn't leak to other
// test files if Vitest shares a worker process.
const ORIG_MCP_JWT_SECRET = process.env.MCP_JWT_SECRET;
const ORIG_GIT_COMMIT = process.env.GIT_COMMIT;
delete process.env.MCP_JWT_SECRET;
process.env.GIT_COMMIT = PUBLIC_GIT_COMMIT;

import { describe, it, expect, afterAll, vi } from 'vitest';
import jsonwebtoken from 'jsonwebtoken';

// jwt.js -> secret.js emits a console.warn at module-load time when no secret is
// configured (the scenario under test). Stub it before importing so this expected
// warning doesn't pollute CI logs; restore it in afterAll.
const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

const jwt = await import('./jwt.js');

afterAll(() => {
  warnSpy.mockRestore();
  if (ORIG_MCP_JWT_SECRET === undefined) delete process.env.MCP_JWT_SECRET;
  else process.env.MCP_JWT_SECRET = ORIG_MCP_JWT_SECRET;
  if (ORIG_GIT_COMMIT === undefined) delete process.env.GIT_COMMIT;
  else process.env.GIT_COMMIT = ORIG_GIT_COMMIT;
});

describe('MCP JWT — GIT_COMMIT regression (TPSEC-76)', () => {
  it('does NOT verify a token forged with the public GIT_COMMIT secret', () => {
    // An attacker who read GIT_COMMIT (unauthenticated, via /ui-properties) forges
    // a token signed with it. Before the fix this verified; now it must be rejected.
    const forged = jsonwebtoken.sign(
      { sub: 'attacker@example.com', email: 'attacker@example.com', scope: 'mcp' },
      PUBLIC_GIT_COMMIT,
      { algorithm: 'HS256' },
    );
    expect(() => jwt.verifyAccessToken(forged)).toThrow();
  });

  it('still issues tokens that verify with its own (random) secret', () => {
    const token = jwt.createAccessToken({
      email: 'user@example.com',
      name: 'User',
      client_id: 'c1',
      scope: 'mcp',
    });
    const decoded = jwt.verifyAccessToken(token);
    expect(decoded.email).toBe('user@example.com');
  });
});
