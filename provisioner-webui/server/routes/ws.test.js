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
import crypto from 'crypto';
import { createRequire } from 'module';

// vi.mock does NOT reliably intercept ws.js's CommonJS require('../configmap')
// (the CJS dep is externalized to Node's native require cache, so vi.mock only
// swaps the copy the test's ESM import sees — not the instance the route holds;
// symptom on Windows: spy has 0 calls + real code runs). So DON'T mock configmap:
// grab the SAME instance the route holds via createRequire and vi.spyOn it
// per-test. (memory: vitest-server-mock-cjs; ref: TPSEC-107 ws.test.js)
const nodeRequire = createRequire(import.meta.url);
const configMap = nodeRequire('../configmap');
// Same native k8s instance the route AND the shared authz helper hold (authz's
// deps.k8s === this object), so spying here controls both the authz label check
// and ws.js's own k8s calls. (Same createRequire rationale as configMap above.)
const k8sReal = nodeRequire('../k8s');
// Same native instance ws.js requires, so its exports can be spied on per test.
const failureAnalysis = nodeRequire('../failureAnalysis');
// Same native instance ws.js requires (PCP-27522 test reports).
const testReports = nodeRequire('../testReports');

// Heavy deps the route just needs loaded (not asserted on) stay vi.mock'd.
vi.mock('../k8s', () => ({}));
// Keep the REAL isAllowedHelmChartUrl so the route SSRF guard is exercised against
// the actual allowlist (case-insensitive host, :443, new URL() parsing) — only the
// network/disk-touching helpers are stubbed so the guarded routes never hit I/O.
vi.mock('../utils', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    handleError: vi.fn(),
    httpGet: vi.fn(),
    simpleHelmChartUrlToFileName: vi.fn(() => 'x'),
    fetchHelmChartFile: vi.fn()
  };
});

const ws = await import('./ws.js');
// Import the SAME specifier that is mocked (and that ws.js require()s) so the
// assertions run against the exact mocked function the handler calls.
const utils = await import('../utils');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('generateEtag', () => {
  it('should generate a quoted MD5 hash', () => {
    const result = ws.generateEtag({ key: 'value' });
    expect(result).toMatch(/^"[a-f0-9]{32}"$/);
  });

  it('should return same ETag for same content', () => {
    const a = ws.generateEtag({ x: 1 });
    const b = ws.generateEtag({ x: 1 });
    expect(a).toBe(b);
  });

  it('should return different ETag for different content', () => {
    const a = ws.generateEtag({ x: 1 });
    const b = ws.generateEtag({ x: 2 });
    expect(a).not.toBe(b);
  });

  it('should match manual MD5 computation', () => {
    const content = { hello: 'world' };
    const expected = `"${crypto.createHash('md5').update(JSON.stringify(content)).digest('hex')}"`;
    expect(ws.generateEtag(content)).toBe(expected);
  });

  it('should handle empty object', () => {
    const result = ws.generateEtag({});
    expect(result).toMatch(/^"[a-f0-9]{32}"$/);
  });

  it('should handle string content', () => {
    const result = ws.generateEtag('simple string');
    expect(result).toMatch(/^"[a-f0-9]{32}"$/);
  });
});

describe('getSsoUser', () => {
  it('should return passport user when session has passport data', () => {
    const ctx = {
      session: {
        passport: {
          user: { email: 'user@example.com', tenant: 'tenant1' }
        }
      }
    };
    const result = ws.getSsoUser(ctx);
    expect(result).toEqual({ email: 'user@example.com', tenant: 'tenant1' });
  });

  it('should return null when session has no passport', () => {
    const ctx = { session: {} };
    const result = ws.getSsoUser(ctx);
    expect(result).toBeNull();
  });

  it('should return null when session is undefined', () => {
    const ctx = {};
    const result = ws.getSsoUser(ctx);
    expect(result).toBeNull();
  });
});

describe('getAccountBySsoUser route (TPSEC-107)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should resolve the account from the SESSION email, ignoring a client-supplied ?email', async () => {
    const spy = vi
      .spyOn(configMap, 'getAccountBySsoUser')
      .mockReturnValue([{ tenant: 'mine' }]);

    // Attacker is logged in as self@example.com but tries to read victim@example.com.
    const ctx = {
      session: { passport: { user: { email: 'self@example.com' } } },
      query: { email: 'victim@example.com' },
      status: 0,
      body: null
    };
    const next = vi.fn();
    await getRouteHandler(ws.secure, '/getAccountBySsoUser')(ctx, next);

    // The lookup MUST use the session email, never the query email.
    expect(spy).toHaveBeenCalledWith('self@example.com');
    expect(spy).not.toHaveBeenCalledWith('victim@example.com');
    expect(ctx.body).toEqual([{ tenant: 'mine' }]);
    expect(next).toHaveBeenCalled();
  });

  it('should return 401 and not look up any account when there is no session user', async () => {
    const spy = vi.spyOn(configMap, 'getAccountBySsoUser').mockReturnValue([]);

    const ctx = { session: {}, query: { email: 'victim@example.com' }, status: 0, body: null };
    const next = vi.fn();
    await getRouteHandler(ws.secure, '/getAccountBySsoUser')(ctx, next);

    expect(ctx.status).toBe(401);
    expect(spy).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it('should return 403 when the session user has no account bindings', async () => {
    const spy = vi.spyOn(configMap, 'getAccountBySsoUser').mockReturnValue([]);

    const ctx = {
      session: { passport: { user: { email: 'self@example.com' } } },
      query: {},
      status: 0,
      body: null
    };
    const next = vi.fn();
    await getRouteHandler(ws.secure, '/getAccountBySsoUser')(ctx, next);

    expect(spy).toHaveBeenCalledWith('self@example.com');
    expect(ctx.status).toBe(403);
    expect(next).toHaveBeenCalled();
  });

  it('should return 403 (not 500) when the session user has no usable email', async () => {
    const spy = vi.spyOn(configMap, 'getAccountBySsoUser').mockReturnValue([]);

    // e.g. a SAML profile that only carries nameID and no email.
    const ctx = {
      session: { passport: { user: { nameID: 'no-email-user' } } },
      query: {},
      status: 0,
      body: null
    };
    const next = vi.fn();
    await getRouteHandler(ws.secure, '/getAccountBySsoUser')(ctx, next);

    expect(ctx.status).toBe(403);
    expect(spy).not.toHaveBeenCalled(); // must not reach getAccountBySsoUser(undefined) -> throw 500
    expect(next).toHaveBeenCalled();
  });
});

function getRouteHandler(router, path) {
  const fullPath = '/cic2-ws/v1' + path;
  const layer = router.stack.find(
    (l) => l.path === fullPath && l.methods.includes('GET')
  );
  return layer ? layer.stack[0] : null;
}

describe('ui-properties route', () => {
  it('should have a GET /ui-properties route', () => {
    const handler = getRouteHandler(ws.public, '/ui-properties');
    expect(handler).toBeDefined();
  });

  it('returns the instance and tests label keys under the create-by prefix (PCP-27736)', async () => {
    const original = process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY;
    process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY = 'env.cloud.tibco.com/create-by';
    try {
      const ctx = { query: {}, status: 0, body: null };
      await getRouteHandler(ws.public, '/ui-properties')(ctx, vi.fn());
      expect(ctx.body).toHaveProperty('PIPELINE_TEMPLATE_LABEL_KEY_INSTANCE', 'env.cloud.tibco.com/instance');
      expect(ctx.body).toHaveProperty('PIPELINE_TEMPLATE_LABEL_KEY_TESTS', 'env.cloud.tibco.com/tests');
    } finally {
      process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY = original;
    }
  });

  it('should return ENABLE_UNRELEASED_FEATURE value from env', async () => {
    const originalValue = process.env.ENABLE_UNRELEASED_FEATURE;
    process.env.ENABLE_UNRELEASED_FEATURE = 'true';

    const ctx = { query: {}, status: 0, body: null };
    const next = vi.fn();
    await getRouteHandler(ws.public, '/ui-properties')(ctx, next);

    expect(ctx.status).toBe(200);
    expect(ctx.body).toHaveProperty('ENABLE_UNRELEASED_FEATURE', 'true');

    if (originalValue === undefined) {
      delete process.env.ENABLE_UNRELEASED_FEATURE;
    } else {
      process.env.ENABLE_UNRELEASED_FEATURE = originalValue;
    }
  });

  it('should return empty string when ENABLE_UNRELEASED_FEATURE is not set', async () => {
    const originalValue = process.env.ENABLE_UNRELEASED_FEATURE;
    delete process.env.ENABLE_UNRELEASED_FEATURE;

    const ctx = { query: {}, status: 0, body: null };
    const next = vi.fn();
    await getRouteHandler(ws.public, '/ui-properties')(ctx, next);

    expect(ctx.status).toBe(200);
    expect(ctx.body).toHaveProperty('ENABLE_UNRELEASED_FEATURE', '');

    if (originalValue !== undefined) {
      process.env.ENABLE_UNRELEASED_FEATURE = originalValue;
    }
  });
});

describe('helmChartUrl SSRF guard (TPSEC-87/f020)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('helm-chart-version should return 400 for a disallowed (internal) URL and not fetch', async () => {
    const ctx = { query: { helmChartUrl: 'http://169.254.169.254/latest/meta-data/' }, status: 0, body: null };
    const next = vi.fn();
    await getRouteHandler(ws.public, '/helm-chart-version')(ctx, next);
    expect(ctx.status).toBe(400);
    // Guard must short-circuit BEFORE any network/disk access.
    expect(utils.fetchHelmChartFile).not.toHaveBeenCalled();
  });

  it('get-helm-chart-file should return 400 for a disallowed (internal) URL and not fetch', async () => {
    const ctx = { query: { helmChartUrl: 'http://kubernetes.default.svc/api' }, status: 0, body: null };
    const next = vi.fn();
    await getRouteHandler(ws.public, '/get-helm-chart-file')(ctx, next);
    expect(ctx.status).toBe(400);
    expect(utils.fetchHelmChartFile).not.toHaveBeenCalled();
  });

  it('get-helm-chart-file should return 400 for a non-github https host', async () => {
    const ctx = { query: { helmChartUrl: 'https://attacker.example.com/index.yaml' }, status: 0, body: null };
    const next = vi.fn();
    await getRouteHandler(ws.public, '/get-helm-chart-file')(ctx, next);
    expect(ctx.status).toBe(400);
  });

  it('helm-chart-version should return 400 when helmChartUrl is missing', async () => {
    const ctx = { query: {}, status: 0, body: null };
    const next = vi.fn();
    await getRouteHandler(ws.public, '/helm-chart-version')(ctx, next);
    expect(ctx.status).toBe(400);
  });
});

describe('file-content route (TPSEC-80 allowlist)', () => {
  const handler = () => getRouteHandler(ws.public, '/file-content');

  it('serves a menu-referenced config file', async () => {
    vi.spyOn(configMap, 'isServableConfigFile').mockReturnValue(true);
    vi.spyOn(configMap, 'readYaml').mockReturnValue({ some: 'content' });
    const ctx = { query: { fileName: 'pp-generic-runner.yaml' }, headers: {}, set: vi.fn(), status: 0, body: null };
    await handler()(ctx, vi.fn());
    expect(ctx.status).toBe(200);
    expect(ctx.body).toEqual({ some: 'content' });
  });

  it('forwards the exact fileName to the allowlist check', async () => {
    const spy = vi.spyOn(configMap, 'isServableConfigFile').mockReturnValue(false);
    const ctx = { query: { fileName: 'tenantList.yaml' }, headers: {}, set: vi.fn(), status: 0, body: null };
    await handler()(ctx, vi.fn());
    expect(spy).toHaveBeenCalledWith('tenantList.yaml');
  });

  it('returns 404 for a sensitive same-folder file without reading it', async () => {
    vi.spyOn(configMap, 'isServableConfigFile').mockReturnValue(false);
    const readSpy = vi.spyOn(configMap, 'readYaml');
    const ctx = { query: { fileName: 'sso.yaml' }, headers: {}, set: vi.fn(), status: 0, body: null };
    await handler()(ctx, vi.fn());
    expect(ctx.status).toBe(404);
    expect(ctx.body).toBe('Not found.');
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('returns 404 for a path traversal attempt', async () => {
    vi.spyOn(configMap, 'isServableConfigFile').mockReturnValue(false);
    const ctx = { query: { fileName: '../../../etc/rancher/k3s/k3s.yaml' }, headers: {}, set: vi.fn(), status: 0, body: null };
    await handler()(ctx, vi.fn());
    expect(ctx.status).toBe(404);
    expect(ctx.body).toBe('Not found.');
  });

  it('returns 404 when fileName is missing', async () => {
    const ctx = { query: {}, headers: {}, set: vi.fn(), status: 0, body: null };
    await handler()(ctx, vi.fn());
    expect(ctx.status).toBe(404);
  });
});

describe('REST secureRouter per-account authorization (TPSEC-91 / f062)', () => {
  const ACCOUNT_KEY = 'platform-provisioner/account';

  // Caller (session user a@x.com) is authorized for account-a only.
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT = ACCOUNT_KEY;
    vi.spyOn(configMap, 'getAccountBySsoUser').mockReturnValue([
      { id: 'tenant-a', roles: [{ id: 'account-a' }] },
    ]);
  });

  const run = (account) => ({
    metadata: { name: 'r', labels: account === undefined ? {} : { [ACCOUNT_KEY]: account } },
  });
  const ctxFor = (params, query) => ({
    session: { passport: { user: { email: 'a@x.com' } } },
    params: params || {},
    query: query || {},
    status: 0,
    body: null,
    set: vi.fn(),
  });
  function secureHandler(path, method) {
    const fullPath = '/cic2-ws/v1' + path;
    const layer = ws.secure.stack.find((l) => l.path === fullPath && l.methods.includes(method));
    return layer ? layer.stack[0] : null;
  }
  // The route's catch calls the REAL handleError (vi.mock does not intercept
  // ws.js's CJS require — memory: vitest-server-mock-cjs), which maps the
  // Forbidden error's statusCode → ctx.status. Assert the 403 on ctx directly.
  const denied403 = (ctx) => expect(ctx.status).toBe(403);

  it('GET /pipelineruns/:id denies another tenant\'s run (403)', async () => {
    vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(run('account-b'));
    const ctx = ctxFor({ pipelineRunId: 'x' });
    await secureHandler('/pipelineruns/:pipelineRunId', 'GET')(ctx, vi.fn());
    denied403(ctx);
  });

  it('GET /pipelineruns/:id allows an owned run and returns it', async () => {
    vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(run('account-a'));
    const ctx = ctxFor({ pipelineRunId: 'x' });
    await secureHandler('/pipelineruns/:pipelineRunId', 'GET')(ctx, vi.fn());
    expect(ctx.status).toBe(200);
    expect(ctx.body).toEqual(run('account-a'));
  });

  it('POST /pipelineruns/:id denies + does not cancel another tenant\'s run', async () => {
    vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(run('account-b'));
    const stop = vi.spyOn(k8sReal, 'stopPipelineRun').mockResolvedValue({});
    const ctx = ctxFor({ pipelineRunId: 'x' });
    await secureHandler('/pipelineruns/:pipelineRunId', 'POST')(ctx, vi.fn());
    denied403(ctx);
    expect(stop).not.toHaveBeenCalled();
  });

  it('POST /pipelineruns/:id allows cancelling an owned run', async () => {
    vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(run('account-a'));
    const stop = vi.spyOn(k8sReal, 'stopPipelineRun').mockResolvedValue({ metadata: { name: 'r' } });
    const ctx = ctxFor({ pipelineRunId: 'x' });
    await secureHandler('/pipelineruns/:pipelineRunId', 'POST')(ctx, vi.fn());
    expect(ctx.status).toBe(202);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('DELETE /pipelineruns/:id denies + does not delete another tenant\'s run', async () => {
    vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(run('account-b'));
    const del = vi.spyOn(k8sReal, 'deletePipelineRun').mockResolvedValue({});
    const ctx = ctxFor({ pipelineRunId: 'x' });
    await secureHandler('/pipelineruns/:pipelineRunId', 'DELETE')(ctx, vi.fn());
    denied403(ctx);
    expect(del).not.toHaveBeenCalled();
  });

  it('GET /taskruns/:id denies another tenant\'s task run (403)', async () => {
    vi.spyOn(k8sReal, 'getTaskRun').mockResolvedValue(run('account-b'));
    const ctx = ctxFor({ taskRunId: 'x' });
    await secureHandler('/taskruns/:taskRunId', 'GET')(ctx, vi.fn());
    denied403(ctx);
  });

  it('GET /pod/:pod/:container/log denies + does not read another tenant\'s log', async () => {
    vi.spyOn(k8sReal, 'getPod').mockResolvedValue(run('account-b'));
    const log = vi.spyOn(k8sReal, 'getContainerLog').mockResolvedValue('secret-log');
    const ctx = ctxFor({ pod: 'p', container: 'c' });
    await secureHandler('/pod/:pod/:container/log', 'GET')(ctx, vi.fn());
    denied403(ctx);
    expect(log).not.toHaveBeenCalled();
  });

  it('GET /pod/:pod/:container/log allows reading an owned pod log', async () => {
    vi.spyOn(k8sReal, 'getPod').mockResolvedValue(run('account-a'));
    const log = vi.spyOn(k8sReal, 'getContainerLog').mockResolvedValue('my-log');
    const ctx = ctxFor({ pod: 'p', container: 'c' });
    await secureHandler('/pod/:pod/:container/log', 'GET')(ctx, vi.fn());
    expect(ctx.status).toBe(200);
    expect(ctx.body).toBe('my-log');
    expect(log).toHaveBeenCalledOnce();
  });

  it('GET /pipelineruns filters the list to the caller\'s accounts', async () => {
    vi.spyOn(k8sReal, 'getPipelineRuns').mockResolvedValue({
      items: [run('account-a'), run('account-b'), run('account-a')],
    });
    const ctx = ctxFor({}, { labelSelector: '' });
    await secureHandler('/pipelineruns', 'GET')(ctx, vi.fn());
    expect(ctx.status).toBe(200);
    expect(ctx.body.items).toHaveLength(2);
    expect(ctx.body.items.every((i) => i.metadata.labels[ACCOUNT_KEY] === 'account-a')).toBe(true);
  });

  describe('GET /pipelineruns/:id/analysis (PCP-27520)', () => {
    const failedRun = (account) => ({
      ...run(account),
      status: { conditions: [{ status: 'False', reason: 'Failed' }] },
    });
    const handler = () => secureHandler('/pipelineruns/:pipelineRunId/analysis', 'GET');

    it('denies another tenant\'s run (403) without reading the analysis', async () => {
      vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(failedRun('account-b'));
      const full = vi.spyOn(failureAnalysis, 'getFailureAnalysis');
      const summary = vi.spyOn(failureAnalysis, 'getAnalysisSummary');
      const ctx = ctxFor({ pipelineRunId: 'x' });
      await handler()(ctx, vi.fn());
      denied403(ctx);
      expect(full).not.toHaveBeenCalled();
      expect(summary).not.toHaveBeenCalled();
    });

    it('returns 409 for a run that has not failed', async () => {
      vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue({
        ...run('account-a'),
        status: { conditions: [{ status: 'Unknown', reason: 'Running' }] },
      });
      const full = vi.spyOn(failureAnalysis, 'getFailureAnalysis');
      const ctx = ctxFor({ pipelineRunId: 'x' });
      await handler()(ctx, vi.fn());
      expect(ctx.status).toBe(409);
      expect(full).not.toHaveBeenCalled();
    });

    it('returns the full analysis of an owned failed run', async () => {
      const owned = failedRun('account-a');
      vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(owned);
      const full = vi.spyOn(failureAnalysis, 'getFailureAnalysis').mockResolvedValue({ state: 'ready', step: null, analysis: { category: 'capacity' } });
      const ctx = ctxFor({ pipelineRunId: 'x' });
      await handler()(ctx, vi.fn());
      expect(ctx.status).toBe(200);
      expect(ctx.body.analysis.category).toBe('capacity');
      expect(full).toHaveBeenCalledWith(owned);
    });

    it('returns the row summary when summary=true', async () => {
      vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(failedRun('account-a'));
      const full = vi.spyOn(failureAnalysis, 'getFailureAnalysis');
      vi.spyOn(failureAnalysis, 'getAnalysisSummary').mockResolvedValue({ state: 'ready', category: 'capacity', summary: 'Stockout.' });
      const ctx = ctxFor({ pipelineRunId: 'x' }, { summary: 'true' });
      await handler()(ctx, vi.fn());
      expect(ctx.status).toBe(200);
      expect(ctx.body).toEqual({ state: 'ready', category: 'capacity', summary: 'Stockout.' });
      expect(full).not.toHaveBeenCalled();
    });
  });

  describe('test reports (PCP-27522)', () => {
    const finished = (account) => ({
      ...run(account),
      status: { completionTime: '2026-10-30T00:43:12Z', conditions: [{ status: 'True', reason: 'Succeeded' }] },
    });
    const withGet = (ctx, headers = {}) => Object.assign(ctx, { get: (h) => headers[h] || '' });
    const list = () => secureHandler('/pipelineruns/:pipelineRunId/test-reports', 'GET');
    const bundle = () => secureHandler('/pipelineruns/:pipelineRunId/test-report-bundles/:pkg/:runId', 'GET');
    const publicFile = () => {
      const layer = ws.public.stack.find((l) => l.path === '/cic2-ws/v1/test-report-files/:token/*path' && l.methods.includes('GET'));
      return layer ? layer.stack[0] : null;
    };
    const claims = { email: 'a@x.com', runName: 'r', pkg: 'tp-mcp-hub', runId: 'r1' };
    // The public route: no session at all.
    const anonymous = (params, headers) => withGet({ session: {}, params, query: {}, status: 0, body: null, set: vi.fn() }, headers);

    it('the list and the bundle are on the secure router; the files on the public one (no cookie in a sandbox)', () => {
      expect(list()).toBeTruthy();
      expect(bundle()).toBeTruthy();
      expect(publicFile()).toBeTruthy();
      expect(secureHandler('/pipelineruns/:pipelineRunId/test-reports/:pkg/:runId/*path', 'GET')).toBeNull();
    });

    it('denies another tenant\'s run (403) on the list and the bundle, without touching the reports', async () => {
      vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(finished('account-b'));
      const listSpy = vi.spyOn(testReports, 'listForRun');
      const bundleSpy = vi.spyOn(testReports, 'openBundle');
      for (const [handler, params] of [[list(), { pipelineRunId: 'x' }], [bundle(), { pipelineRunId: 'x', pkg: 'tp-mcp-hub', runId: 'r1' }]]) {
        const ctx = withGet(ctxFor(params));
        await handler(ctx, vi.fn());
        denied403(ctx);
      }
      expect(listSpy).not.toHaveBeenCalled();
      expect(bundleSpy).not.toHaveBeenCalled();
    });

    it('lists the reports of an owned run, with links for the caller', async () => {
      const owned = finished('account-a');
      vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(owned);
      const listSpy = vi.spyOn(testReports, 'listForRun').mockResolvedValue({ state: 'ready', reports: [{ package: 'tp-mcp-hub', runId: 'r1' }] });
      const ctx = ctxFor({ pipelineRunId: 'x' });
      await list()(ctx, vi.fn());
      expect(ctx.status).toBe(200);
      expect(ctx.body.reports[0].runId).toBe('r1');
      expect(listSpy).toHaveBeenCalledWith(owned, expect.objectContaining({ email: 'a@x.com' }));
    });

    it('a file: verifies the link, authorizes ITS user against the run on every request, then sends the file', async () => {
      const owned = finished('account-a');
      const getRun = vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(owned);
      vi.spyOn(testReports, 'verifyLink').mockReturnValue(claims);
      const fileSpy = vi.spyOn(testReports, 'openFile').mockResolvedValue({
        status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': 'sandbox allow-scripts allow-downloads' }, body: '<html>',
      });
      for (let i = 0; i < 2; i++) {
        const ctx = anonymous({ token: 't.s', path: 'steps/01/html-report/index.html' });
        await publicFile()(ctx, vi.fn());
        expect(ctx.status).toBe(200);
        expect(ctx.body).toBe('<html>');
        expect(ctx.set).toHaveBeenCalledWith('Content-Security-Policy', 'sandbox allow-scripts allow-downloads');
      }
      expect(getRun).toHaveBeenCalledTimes(2);
      expect(getRun).toHaveBeenCalledWith({}, { pipelineRunId: 'r' });
      expect(fileSpy).toHaveBeenCalledWith(owned, 'tp-mcp-hub', 'r1', 'steps/01/html-report/index.html', '');
    });

    it('a file: the link\'s user lost access to the run\'s account -> 403, nothing read', async () => {
      vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(finished('account-b'));
      vi.spyOn(testReports, 'verifyLink').mockReturnValue(claims);
      const fileSpy = vi.spyOn(testReports, 'openFile');
      const ctx = anonymous({ token: 't.s', path: 'report.html' });
      await publicFile()(ctx, vi.fn());
      denied403(ctx);
      expect(fileSpy).not.toHaveBeenCalled();
    });

    it('a file: a bad or expired link -> 403 before any run is read', async () => {
      const getRun = vi.spyOn(k8sReal, 'getPipelineRun');
      const ctx = anonymous({ token: 'not-a-token', path: 'report.html' });
      await publicFile()(ctx, vi.fn());
      expect(ctx.status).toBe(403);
      expect(getRun).not.toHaveBeenCalled();
    });

    it('a file: passes the Range header on and does not compress a 206', async () => {
      vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(finished('account-a'));
      vi.spyOn(testReports, 'verifyLink').mockReturnValue(claims);
      const fileSpy = vi.spyOn(testReports, 'openFile').mockResolvedValue({ status: 206, headers: { 'Content-Type': 'application/zip', 'Content-Range': 'bytes 0-1/9' }, body: 'ab' });
      const ctx = anonymous({ token: 't.s', path: 'steps/x/trace.zip' }, { Range: 'bytes=0-1' });
      await publicFile()(ctx, vi.fn());
      expect(fileSpy.mock.calls[0][4]).toBe('bytes=0-1');
      expect(ctx.status).toBe(206);
      expect(ctx.compress).toBe(false);
    });

    it('a file: maps a refused path / missing report to its status code', async () => {
      vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(finished('account-a'));
      vi.spyOn(testReports, 'verifyLink').mockReturnValue(claims);
      vi.spyOn(testReports, 'openFile').mockRejectedValue(Object.assign(new Error('Not a report path'), { statusCode: 400 }));
      const ctx = anonymous({ token: 't.s', path: '../x' });
      await publicFile()(ctx, vi.fn());
      expect(ctx.status).toBe(400);
    });

    describe('the bundle through a signed link (PCP-28261)', () => {
      // Real tokens, signed and verified by testReports itself: only the key is stubbed.
      const bundleClaims = { ...claims, bundle: true };
      const signed = (c = bundleClaims, now) => {
        vi.spyOn(testReports._deps, 'signingKeys').mockReturnValue(['session-key-1']);
        return testReports.signLink(c, now);
      };
      const gz = { status: 200, headers: { 'Content-Type': 'application/gzip', 'Content-Disposition': 'attachment; filename="tp-mcp-hub-r1.tar.gz"' }, body: 'gz' };

      it('a valid link to bundle.tar.gz: authorizes its user against the run, sends the bundle uncompressed', async () => {
        const owned = finished('account-a');
        const getRun = vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(owned);
        const bundleSpy = vi.spyOn(testReports, 'openBundle').mockResolvedValue(gz);
        const fileSpy = vi.spyOn(testReports, 'openFile');
        const ctx = anonymous({ token: signed(), path: 'bundle.tar.gz' });
        await publicFile()(ctx, vi.fn());
        expect(ctx.status).toBe(200);
        expect(ctx.body).toBe('gz');
        expect(ctx.compress).toBe(false);
        expect(ctx.set).toHaveBeenCalledWith('Content-Disposition', 'attachment; filename="tp-mcp-hub-r1.tar.gz"');
        expect(getRun).toHaveBeenCalledWith({}, { pipelineRunId: 'r' });
        expect(bundleSpy).toHaveBeenCalledWith(owned, 'tp-mcp-hub', 'r1');
        expect(fileSpy).not.toHaveBeenCalled();
      });

      it('a bundle.tar.gz below the report root is a file of the report, not the bundle', async () => {
        vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(finished('account-a'));
        const bundleSpy = vi.spyOn(testReports, 'openBundle');
        const fileSpy = vi.spyOn(testReports, 'openFile').mockResolvedValue(gz);
        const ctx = anonymous({ token: signed(claims), path: 'steps/01/bundle.tar.gz' });
        await publicFile()(ctx, vi.fn());
        expect(fileSpy).toHaveBeenCalledOnce();
        expect(bundleSpy).not.toHaveBeenCalled();
      });

      it('a report.html token cannot open the bundle, nor a bundle token the report\'s files (403, no run read)', async () => {
        const getRun = vi.spyOn(k8sReal, 'getPipelineRun');
        const bundleSpy = vi.spyOn(testReports, 'openBundle');
        const fileSpy = vi.spyOn(testReports, 'openFile');
        for (const [token, path] of [[signed(claims), 'bundle.tar.gz'], [signed(bundleClaims), 'report.html']]) {
          const ctx = anonymous({ token, path });
          await publicFile()(ctx, vi.fn());
          expect(ctx.status).toBe(403);
        }
        expect(getRun).not.toHaveBeenCalled();
        expect(bundleSpy).not.toHaveBeenCalled();
        expect(fileSpy).not.toHaveBeenCalled();
      });

      it('an expired link -> 403, before any run is read', async () => {
        const getRun = vi.spyOn(k8sReal, 'getPipelineRun');
        const bundleSpy = vi.spyOn(testReports, 'openBundle');
        const ctx = anonymous({ token: signed(bundleClaims, Date.now() - testReports.BUNDLE_LINK_TTL_MS - 1), path: 'bundle.tar.gz' });
        await publicFile()(ctx, vi.fn());
        expect(ctx.status).toBe(403);
        expect(getRun).not.toHaveBeenCalled();
        expect(bundleSpy).not.toHaveBeenCalled();
      });

      it('a tampered link (another user in the claims) -> 403, before any run is read', async () => {
        const getRun = vi.spyOn(k8sReal, 'getPipelineRun');
        const [, sig] = signed().split('.');
        const forged = Buffer.from(JSON.stringify({ e: 'b@x.com', r: 'r', p: 'tp-mcp-hub', i: 'r1', x: Date.now() + 60000, k: 'b' })).toString('base64url');
        const ctx = anonymous({ token: `${forged}.${sig}`, path: 'bundle.tar.gz' });
        await publicFile()(ctx, vi.fn());
        expect(ctx.status).toBe(403);
        expect(getRun).not.toHaveBeenCalled();
      });

      it('the link\'s user lost access to the run\'s account -> 403, no bundle read', async () => {
        vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(finished('account-b'));
        const bundleSpy = vi.spyOn(testReports, 'openBundle');
        const ctx = anonymous({ token: signed(), path: 'bundle.tar.gz' });
        await publicFile()(ctx, vi.fn());
        denied403(ctx);
        expect(bundleSpy).not.toHaveBeenCalled();
      });

      it('a report without a bundle -> 404', async () => {
        vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(finished('account-a'));
        vi.spyOn(testReports, 'openBundle').mockRejectedValue(Object.assign(new Error('The test report has no bundle'), { statusCode: 404 }));
        const ctx = anonymous({ token: signed(), path: 'bundle.tar.gz' });
        await publicFile()(ctx, vi.fn());
        expect(ctx.status).toBe(404);
      });
    });

    it('sends the bundle as an uncompressed download', async () => {
      vi.spyOn(k8sReal, 'getPipelineRun').mockResolvedValue(finished('account-a'));
      vi.spyOn(testReports, 'openBundle').mockResolvedValue({
        status: 200, headers: { 'Content-Type': 'application/gzip', 'Content-Disposition': 'attachment; filename="tp-mcp-hub-r1.tar.gz"' }, body: 'gz',
      });
      const ctx = withGet(ctxFor({ pipelineRunId: 'x', pkg: 'tp-mcp-hub', runId: 'r1' }));
      await bundle()(ctx, vi.fn());
      expect(ctx.status).toBe(200);
      expect(ctx.compress).toBe(false);
      expect(ctx.set).toHaveBeenCalledWith('Content-Disposition', 'attachment; filename="tp-mcp-hub-r1.tar.gz"');
    });
  });
});

describe('module exports', () => {
  it('should export public router', () => {
    expect(ws.public).toBeDefined();
  });

  it('should export secure router', () => {
    expect(ws.secure).toBeDefined();
  });

  it('should export generateEtag function', () => {
    expect(typeof ws.generateEtag).toBe('function');
  });

  it('should export getSsoUser function', () => {
    expect(typeof ws.getSsoUser).toBe('function');
  });
});
