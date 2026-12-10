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

// Run in on-prem mode so requiring router.js does not pull in ./passport (SSO).
// Capture the prior value and restore it after this file's tests so
// ON_PREM_MODE=true does not leak into other server tests in the same worker.
const PREV_ON_PREM_MODE = process.env.ON_PREM_MODE;
process.env.ON_PREM_MODE = 'true';

import { describe, it, expect, vi, afterAll, beforeEach, afterEach } from 'vitest';

afterAll(() => {
  if (PREV_ON_PREM_MODE === undefined) {
    delete process.env.ON_PREM_MODE;
  } else {
    process.env.ON_PREM_MODE = PREV_ON_PREM_MODE;
  }
});

// router.js requires these siblings at module load; they pull in the k8s client.
// Stub them to keep the import hermetic. Each router stub exposes the koa-router
// surface addRoutes touches (routes/allowedMethods/use) returning noop
// middleware, so addRoutes() can be invoked in full for the app.keys test below.
const noopMw = () => async (ctx, next) => { if (next) await next(); };
const routerStub = () => ({ routes: () => noopMw(), allowedMethods: () => noopMw(), use: () => {} });
vi.mock('./routes/ws', () => ({ public: routerStub(), secure: routerStub() }));
vi.mock('./routes/api', () => routerStub());
vi.mock('./routes/mcp', () => ({ public: routerStub(), secure: routerStub() }));
vi.mock('./swagger', () => ({ swaggerUI: () => {}, specRouter: routerStub() }));

const addRoutes = (await import('./router.js')).default;
const { handleSamlAcsRedirect } = await import('./router.js');

// Minimal Koa-like ctx capturing the redirect target and session mutation.
function createCtx(callbackUrl) {
  return {
    session: callbackUrl === undefined ? {} : { callbackUrl },
    redirectedTo: undefined,
    redirect(url) {
      this.redirectedTo = url;
    },
  };
}

describe('handleSamlAcsRedirect (SAML ACS callback wiring)', () => {
  it('redirects to a legitimate same-origin path stored in the session', () => {
    const ctx = createCtx('/pipelines');
    handleSamlAcsRedirect(ctx);
    expect(ctx.redirectedTo).toBe('/pipelines');
  });

  it('redirects to "/" when no callbackUrl is present', () => {
    const ctx = createCtx(undefined);
    handleSamlAcsRedirect(ctx);
    expect(ctx.redirectedTo).toBe('/');
  });

  // Regression: TPSEC-117 post-login open redirect via callbackUrl.
  // Exercises the real ACS handler, not just the helper, for each bypass vector.
  it.each([
    ['absolute URL', 'https://evil.com'],
    ['protocol-relative URL', '//evil.com'],
    ['backslash variant', '/\\evil.com'],
    ['control-char (tab) variant', '/\t/evil.com'],
  ])('neutralizes a malicious callbackUrl (%s) to "/"', (_label, malicious) => {
    const ctx = createCtx(malicious);
    handleSamlAcsRedirect(ctx);
    expect(ctx.redirectedTo).toBe('/');
  });

  it('deletes callbackUrl from the session after redirecting', () => {
    const ctx = createCtx('/pipelines');
    handleSamlAcsRedirect(ctx);
    expect(ctx.session.callbackUrl).toBeUndefined();
  });
});

// TPSEC-76: the koa-session Keygrip key must come from SESSION_SECRET (secret.js),
// never the publicly-disclosed GIT_COMMIT or 'dev'. Without this, reverting
// router.js:79 to `[GIT_COMMIT || 'dev']` would pass every other test. addRoutes
// is invoked with a minimal app that only records `.keys`/`.use`.
describe('session signing key wiring (TPSEC-76, router.js app.keys)', () => {
  const PREV_SESSION_SECRET = process.env.SESSION_SECRET;
  const PREV_GIT_COMMIT = process.env.GIT_COMMIT;
  let warnSpy;

  beforeEach(() => {
    // secret.js warns when SESSION_SECRET is unset; keep CI logs clean.
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warnSpy.mockRestore();
    if (PREV_SESSION_SECRET === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = PREV_SESSION_SECRET;
    if (PREV_GIT_COMMIT === undefined) delete process.env.GIT_COMMIT;
    else process.env.GIT_COMMIT = PREV_GIT_COMMIT;
  });

  // koa-session's extendContext(app.context, ...) needs a context object.
  const fakeApp = () => ({ use: vi.fn(), keys: undefined, context: {} });

  it('sets app.keys from SESSION_SECRET and never from GIT_COMMIT/"dev"', () => {
    process.env.SESSION_SECRET = 'a-real-high-entropy-session-secret';
    process.env.GIT_COMMIT = 'deadbeefcafe1234'; // publicly disclosed build id
    const app = fakeApp();
    addRoutes(app);
    expect(Array.isArray(app.keys)).toBe(true);
    expect(app.keys).toContain('a-real-high-entropy-session-secret');
    expect(app.keys).not.toContain('deadbeefcafe1234');
    expect(app.keys).not.toContain('dev');
  });

  it('generates a random per-process key (not GIT_COMMIT/"dev") when SESSION_SECRET is unset', () => {
    delete process.env.SESSION_SECRET;
    process.env.GIT_COMMIT = 'deadbeefcafe1234';
    const app = fakeApp();
    addRoutes(app);
    expect(Array.isArray(app.keys)).toBe(true);
    expect(app.keys).not.toContain('deadbeefcafe1234');
    expect(app.keys).not.toContain('dev');
    // a generated 32-byte hex key, not a short public value
    expect(app.keys[0]).toMatch(/^[0-9a-f]{64}$/);
  });
});
