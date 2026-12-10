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

// Regression: TPSEC-91 follow-up — an MCP session is authorized as the user who
// initialized it (its tool handlers close over that user). A different
// authenticated caller must NOT be able to drive an existing session by
// presenting its mcp-session-id, or they would act with the initializer's
// account authorization. handleMcpRequest must bind a session to its owner.

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Stub the MCP SDK server so createMcpServer() just registers tools + connects.
vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => ({
  McpServer: class {
    tool() {}
    async connect() {}
  },
}));

// Stub the streamable-HTTP transport. Each instance gets a deterministic id;
// its handleRequest registers the session on first (initialize) call.
let counter = 0;
const transports = [];
vi.mock('@modelcontextprotocol/sdk/server/streamableHttp.js', () => ({
  StreamableHTTPServerTransport: class {
    constructor(opts) {
      this.opts = opts;
      this.sessionId = `sess-${++counter}`;
      this._initialized = false;
      this.handleRequest = vi.fn(async () => {
        if (!this._initialized) {
          this._initialized = true;
          // Mimic the real transport registering the session id on init.
          this.opts.onsessioninitialized(this.sessionId);
        }
      });
      this.close = vi.fn(async () => {});
      transports.push(this);
    }
  },
}));

const { handleMcpRequest } = await import('./server.js');

function makeCtx({ method = 'POST', sessionId, user }) {
  return {
    method,
    get: (name) => (name === 'mcp-session-id' ? sessionId : undefined),
    state: { mcpUser: user },
    req: {},
    res: {},
    request: { body: { jsonrpc: '2.0', method: 'initialize', id: 1 } },
    status: undefined,
    body: undefined,
    respond: undefined,
  };
}

const alice = { email: 'alice@example.com', name: 'Alice' };
const bob = { email: 'bob@example.com', name: 'Bob' };

describe('handleMcpRequest — session is bound to its initializing user (TPSEC-91)', () => {
  beforeEach(() => {
    counter = 0;
    transports.length = 0;
  });

  it('does not let another authenticated user drive an existing session', async () => {
    // Alice initializes a session -> transports[0], registered as sess-1.
    await handleMcpRequest(makeCtx({ user: alice }));
    const aliceTransport = transports[0];
    expect(aliceTransport.handleRequest).toHaveBeenCalledTimes(1);
    expect(aliceTransport.sessionId).toBe('sess-1');

    // Bob (valid token) POSTs with Alice's session id.
    await handleMcpRequest(makeCtx({ sessionId: 'sess-1', user: bob }));

    // Alice's transport must NOT have been reused to serve Bob's request.
    expect(aliceTransport.handleRequest).toHaveBeenCalledTimes(1);
    // Bob's request fell through to a brand-new (properly-bound) transport.
    expect(transports.length).toBe(2);
    expect(transports[1]).not.toBe(aliceTransport);
  });

  it('lets the owning user reuse their own session', async () => {
    await handleMcpRequest(makeCtx({ user: alice }));
    const aliceTransport = transports[0];

    await handleMcpRequest(makeCtx({ sessionId: 'sess-1', user: alice }));

    // Same transport reused; no new session created.
    expect(aliceTransport.handleRequest).toHaveBeenCalledTimes(2);
    expect(transports.length).toBe(1);
  });

  it('rejects a GET (SSE) against a session owned by another user', async () => {
    await handleMcpRequest(makeCtx({ user: alice }));
    const aliceTransport = transports[0];
    aliceTransport.handleRequest.mockClear();

    const ctx = makeCtx({ method: 'GET', sessionId: 'sess-1', user: bob });
    await handleMcpRequest(ctx);

    expect(ctx.status).toBe(400);
    expect(aliceTransport.handleRequest).not.toHaveBeenCalled();
  });

  it('does not let another user DELETE (close) a session they do not own', async () => {
    await handleMcpRequest(makeCtx({ user: alice }));
    const aliceTransport = transports[0];

    const ctx = makeCtx({ method: 'DELETE', sessionId: 'sess-1', user: bob });
    await handleMcpRequest(ctx);

    // Bob gets a benign OK but Alice's session is left intact (not closed).
    expect(aliceTransport.close).not.toHaveBeenCalled();

    // Alice can still reuse her session afterwards.
    await handleMcpRequest(makeCtx({ sessionId: 'sess-1', user: alice }));
    expect(aliceTransport.handleRequest).toHaveBeenCalledTimes(2);
  });
});
