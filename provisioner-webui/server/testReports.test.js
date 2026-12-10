/*
 * Copyright © 2026. Cloud Software Group, Inc.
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
import { createRequire } from 'module';
import { Readable } from 'stream';

// Native require: the same CJS instance the route uses (memory: vitest-server-mock-cjs).
const nodeRequire = createRequire(import.meta.url);
const testReports = nodeRequire('./testReports');

const RUN = 'generic-runner-gcp-98372901679-1793320866875';
const BASE = `reports/2026/10/30/${RUN}-ins-owen-mcp-88/test-reports/tp-mcp-hub/r1`;
const finishedRun = (overrides = {}) => ({
  metadata: { name: RUN, uid: `uid-${Math.random()}` },
  status: { startTime: '2026-10-29T14:41:06Z', completionTime: '2026-10-30T00:43:12Z', conditions: [{ status: 'True', reason: 'Succeeded' }] },
  ...overrides,
});
const REPORT = {
  title: 'Full regression', outcome: 'failed', durationMs: 24345917, startedAt: 1, endedAt: 2,
  counts: { passed: 934, failed: 2, flaky: 1, skipped: 39, notRun: 0, total: 976 },
  cases: [{ huge: 'not passed on' }], environment: { secret: 'not passed on' },
};

let s3;
let k8s;
const realDeps = { ...testReports._deps };

beforeEach(() => {
  testReports._resetCache();
  k8s = { getPipelineRunRecipe: vi.fn().mockResolvedValue({ meta: { guiEnv: { GUI_GCP_INSTANCE_NAME: 'ins-owen-mcp-88' } } }) };
  s3 = {
    isEnabled: vi.fn(() => true),
    instanceName: vi.fn(() => 'ins-owen-mcp-88'),
    isTestReportId: (s) => /^[A-Za-z0-9_.-]{1,128}$/.test(s) && s !== '.' && s !== '..',
    listTestReports: vi.fn().mockResolvedValue([{ package: 'tp-mcp-hub', runId: 'r1', base: BASE }]),
    readJson: vi.fn().mockResolvedValue(REPORT),
    objectExists: vi.fn().mockResolvedValue(true),
    getObject: vi.fn(),
  };
  testReports._deps.k8s = k8s;
  testReports._deps.reportsS3 = s3;
  testReports._deps.signingKeys = () => ['session-key-1'];
});

afterEach(() => {
  Object.assign(testReports._deps, realDeps);
});

describe('listForRun', () => {
  it('lists the run\'s reports with the outcome and counts of report.json, and nothing else of it', async () => {
    const out = await testReports.listForRun(finishedRun(), { email: 'a@x.com' });
    expect(out.reports[0].href).toMatch(/^\/cic2-ws\/v1\/test-report-files\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\/report\.html$/);
    delete out.reports[0].href;
    // No bundle link for the Status page (PCP-28261): it downloads through its cookie route.
    expect(out).toEqual({
      state: 'ready',
      reports: [{
        package: 'tp-mcp-hub', runId: 'r1', hasReport: true, hasBundle: true,
        title: 'Full regression', outcome: 'failed', durationMs: 24345917, startedAt: 1, endedAt: 2,
        counts: { passed: 934, failed: 2, flaky: 1, skipped: 39, notRun: 0, total: 976 },
      }],
    });
    // The S3 key prefix stays on the server.
    expect(JSON.stringify(out)).not.toContain('reports/2026');
    expect(s3.readJson).toHaveBeenCalledWith(`${BASE}/report.json`, expect.any(Number));
    expect(s3.objectExists).toHaveBeenCalledWith(`${BASE}/report.html`);
    expect(s3.objectExists).toHaveBeenCalledWith(`${BASE}.tar.gz`);
  });

  it('looks under the instance from the run\'s recipe, over the days the run spanned', async () => {
    await testReports.listForRun(finishedRun());
    expect(k8s.getPipelineRunRecipe).toHaveBeenCalledWith(RUN);
    expect(s3.listTestReports).toHaveBeenCalledWith(RUN, 'ins-owen-mcp-88', '2026-10-29T14:41:06Z', '2026-10-30T00:43:12Z');
  });

  it('says whether report.html exists (no "Open report" for an older console)', async () => {
    s3.objectExists.mockImplementation(async (key) => !key.endsWith('/report.html'));
    const out = await testReports.listForRun(finishedRun());
    expect(out.reports[0]).toMatchObject({ hasReport: false, hasBundle: true });
  });

  it('shows nothing while the run is still going (pending), without reading S3', async () => {
    const out = await testReports.listForRun(finishedRun({ status: { startTime: 'x', conditions: [{ status: 'Unknown' }] } }));
    expect(out).toEqual({ state: 'pending', reports: [] });
    expect(s3.listTestReports).not.toHaveBeenCalled();
  });

  it('is disabled when the bucket is not configured', async () => {
    s3.isEnabled.mockReturnValue(false);
    expect(await testReports.listForRun(finishedRun())).toEqual({ state: 'disabled', reports: [] });
  });

  it('says none when the run uploaded no report', async () => {
    s3.listTestReports.mockResolvedValue([]);
    expect(await testReports.listForRun(finishedRun())).toEqual({ state: 'none', reports: [] });
  });

  it('keeps a report whose report.json is unreadable, without its summary', async () => {
    s3.readJson.mockRejectedValue(new Error('not JSON'));
    const out = await testReports.listForRun(finishedRun());
    expect(out.reports[0]).toEqual({ package: 'tp-mcp-hub', runId: 'r1', hasReport: true, hasBundle: true });
  });

  it('drops report.json fields of the wrong type or an unknown outcome', async () => {
    s3.readJson.mockResolvedValue({ title: 42, outcome: '<script>', counts: { passed: '1', failed: 3 }, durationMs: 'x' });
    const out = await testReports.listForRun(finishedRun());
    expect(out.reports[0]).toEqual({ package: 'tp-mcp-hub', runId: 'r1', hasReport: true, hasBundle: true, counts: { failed: 3 } });
  });

  it('answers error (not a throw) when S3 cannot be read, and does not cache it', async () => {
    s3.listTestReports.mockRejectedValueOnce(new Error('AccessDenied'));
    const run = finishedRun();
    expect(await testReports.listForRun(run)).toEqual({ state: 'error', reports: [], message: 'The test reports could not be read.' });
    expect((await testReports.listForRun(run)).state).toBe('ready');
  });

  it('caches a finished run\'s listing', async () => {
    const run = finishedRun();
    await testReports.listForRun(run);
    await testReports.listForRun(run);
    expect(s3.listTestReports).toHaveBeenCalledTimes(1);
  });

  it('re-reads a listing whose report.json failed (S3 trouble) after a minute, not never', async () => {
    const t0 = Date.parse('2026-10-30T12:00:00Z');
    const now = vi.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      s3.readJson.mockRejectedValueOnce(new Error('TimeoutError'));
      const run = finishedRun();
      expect((await testReports.listForRun(run)).reports[0].outcome).toBeUndefined();
      now.mockReturnValue(t0 + 30 * 1000);
      expect((await testReports.listForRun(run)).reports[0].outcome).toBeUndefined();
      expect(s3.listTestReports).toHaveBeenCalledTimes(1);
      now.mockReturnValue(t0 + 61 * 1000);
      expect((await testReports.listForRun(run)).reports[0]).toMatchObject({ outcome: 'failed', counts: { passed: 934 } });
      expect(s3.listTestReports).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('keeps a listing whose report.json is merely missing (an older console) cached', async () => {
    s3.readJson.mockResolvedValue(null);
    const run = finishedRun();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-30T12:00:00Z'));
    try {
      await testReports.listForRun(run);
      now.mockReturnValue(Date.parse('2026-10-31T12:00:00Z'));
      await testReports.listForRun(run);
      expect(s3.listTestReports).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });
});

describe('reportPath', () => {
  it('accepts a relative path, as a string or as segments', () => {
    expect(testReports.reportPath('report.html')).toBe('report.html');
    expect(testReports.reportPath(['steps', '01-x', 'html-report', 'index.html'])).toBe('steps/01-x/html-report/index.html');
    expect(testReports.reportPath('steps/a b/x.png')).toBe('steps/a b/x.png');
  });

  it.each([
    ['', 'empty'], ['../ai-analysis/analysis.json', '..'], ['steps/../../x', '.. inside'], ['./log', '.'],
    ['/etc/passwd', 'absolute'], ['steps//x', 'empty segment'], ['steps\\x', 'backslash'], ['x\u0000y', 'NUL'],
    ['a'.repeat(1025), 'too long'],
  ])('refuses %j (%s)', (raw) => {
    expect(testReports.reportPath(raw)).toBeNull();
  });
});

describe('contentTypeOf', () => {
  it.each([
    ['report.html', 'text/html; charset=utf-8'], ['log', 'text/plain; charset=utf-8'], ['meta.json', 'application/json; charset=utf-8'],
    ['steps/x/trace.zip', 'application/zip'], ['a/b.PNG', 'image/png'], ['steps/x/video.webm', 'video/webm'],
    ['unknown.bin', 'application/octet-stream'], ['noext', 'application/octet-stream'], ['.html', 'application/octet-stream'],
  ])('%s -> %s', (path, type) => {
    expect(testReports.contentTypeOf(path)).toBe(type);
  });
});

describe('openFile', () => {
  const object = (text) => ({ ContentLength: Buffer.byteLength(text), Body: Object.assign(Readable.from([text]), { transformToString: async () => text }) });

  it('serves report.html sandboxed too, with the storage shim, nosniff and CORS for its opaque origin', async () => {
    s3.getObject.mockResolvedValue(object('<html><head></head><body>r</body></html>'));
    const f = await testReports.openFile(finishedRun(), 'tp-mcp-hub', 'r1', 'report.html', 'bytes=0-1');
    expect(s3.getObject).toHaveBeenCalledWith(`${BASE}/report.html`, undefined);
    expect(f.status).toBe(200);
    expect(f.headers).toMatchObject({
      'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox allow-scripts allow-downloads', 'Access-Control-Allow-Origin': '*',
    });
    // report.html's scripts must not run in the webui's origin (they come from the test instance).
    expect(f.headers['Content-Security-Policy']).not.toContain('allow-same-origin');
    // No popups: report.html opens a step in the same tab (a popup would be another opaque origin it cannot drive).
    expect(f.headers['Content-Security-Policy']).not.toContain('allow-popups');
    expect(f.body.startsWith('<html><head><script>(function () {')).toBe(true);
  });

  it.each([['index.html'], ['steps/01-x/html-report/data/a.svg'], ['log'], ['steps/01-x/trace.zip']])(
    'sandboxes every file, whatever its type (%s)', async (path) => {
      s3.getObject.mockResolvedValue(object('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
      const f = await testReports.openFile(finishedRun(), 'tp-mcp-hub', 'r1', path);
      expect(f.headers['Content-Security-Policy']).toBe(testReports.SANDBOX_CSP);
      expect(f.headers['Access-Control-Allow-Origin']).toBe('*');
    },
  );

  it('serves a step page sandboxed (no allow-same-origin) with the storage shim first in <head>', async () => {
    s3.getObject.mockResolvedValue(object('<!DOCTYPE html><html><head><title>t</title></head><body><script>localStorage.x</script></body></html>'));
    const f = await testReports.openFile(finishedRun(), 'tp-mcp-hub', 'r1', 'steps/01-x/html-report/index.html');
    expect(f.headers['Content-Security-Policy']).toBe('sandbox allow-scripts allow-downloads');
    expect(f.headers['Content-Security-Policy']).not.toContain('allow-same-origin');
    expect(f.body.startsWith('<!DOCTYPE html><html><head><script>(function () {')).toBe(true);
    expect(f.body).toContain('<title>t</title>');
  });

  it('puts the shim at the very start of a step page without <head>', () => {
    expect(testReports.withStorageShim('<p>x</p>').startsWith(testReports.STORAGE_SHIM)).toBe(true);
  });

  it('streams other files, passing the Range on and answering 206', async () => {
    const body = Readable.from(['abc']);
    s3.getObject.mockResolvedValue({ Body: body, ContentLength: 3, ContentRange: 'bytes 0-2/100' });
    const f = await testReports.openFile(finishedRun(), 'tp-mcp-hub', 'r1', 'steps/01-x/trace.zip', 'bytes=0-2');
    expect(s3.getObject).toHaveBeenCalledWith(`${BASE}/steps/01-x/trace.zip`, 'bytes=0-2');
    expect(f).toMatchObject({ status: 206, body });
    expect(f.headers).toMatchObject({ 'Content-Type': 'application/zip', 'Content-Range': 'bytes 0-2/100', 'Content-Length': '3', 'Accept-Ranges': 'bytes' });
  });

  it('serves log as text next to report.html', async () => {
    s3.getObject.mockResolvedValue({ Body: Readable.from(['x']), ContentLength: 1 });
    const f = await testReports.openFile(finishedRun(), 'tp-mcp-hub', 'r1', 'log');
    expect(s3.getObject).toHaveBeenCalledWith(`${BASE}/log`, undefined);
    expect(f.headers['Content-Type']).toBe('text/plain; charset=utf-8');
  });

  it('refuses a path out of the report (400) without touching S3', async () => {
    await expect(testReports.openFile(finishedRun(), 'tp-mcp-hub', 'r1', '../../ai-analysis/analysis.json')).rejects.toMatchObject({ statusCode: 400 });
    expect(s3.getObject).not.toHaveBeenCalled();
    expect(s3.listTestReports).not.toHaveBeenCalled();
  });

  it('refuses an unusable package or run id (400)', async () => {
    await expect(testReports.openFile(finishedRun(), '..', 'r1', 'log')).rejects.toMatchObject({ statusCode: 400 });
    await expect(testReports.openFile(finishedRun(), 'tp-mcp-hub', 'a b', 'log')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('answers 404 for a report the run does not have (no guessed key is read)', async () => {
    await expect(testReports.openFile(finishedRun(), 'tp-o11y-service', 'r9', 'report.html')).rejects.toMatchObject({ statusCode: 404 });
    expect(s3.getObject).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing file and for a run still going', async () => {
    s3.getObject.mockResolvedValue(null);
    await expect(testReports.openFile(finishedRun(), 'tp-mcp-hub', 'r1', 'nope.html')).rejects.toMatchObject({ statusCode: 404 });
    await expect(testReports.openFile(finishedRun({ status: { conditions: [{ status: 'Unknown' }] } }), 'tp-mcp-hub', 'r1', 'log'))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  it('refuses a page too large to rewrite (413), releasing its unread body', async () => {
    const Body = { transformToString: vi.fn(), destroy: vi.fn() };
    s3.getObject.mockResolvedValue({ ContentLength: 64 * 1024 * 1024, Body });
    await expect(testReports.openFile(finishedRun(), 'tp-mcp-hub', 'r1', 'steps/x/index.html')).rejects.toMatchObject({ statusCode: 413 });
    await expect(testReports.openFile(finishedRun(), 'tp-mcp-hub', 'r1', 'report.html')).rejects.toMatchObject({ statusCode: 413 });
    expect(Body.destroy).toHaveBeenCalledTimes(2);
    expect(Body.transformToString).not.toHaveBeenCalled();
  });

  it('passes a 416 for a range outside the file on', async () => {
    s3.getObject.mockRejectedValue(Object.assign(new Error('Range Not Satisfiable'), { statusCode: 416 }));
    await expect(testReports.openFile(finishedRun(), 'tp-mcp-hub', 'r1', 'log', 'bytes=99999-')).rejects.toMatchObject({ statusCode: 416 });
  });
});

describe('openBundle', () => {
  it('serves <runId>.tar.gz as a download named after the package and run', async () => {
    const body = Readable.from(['gz']);
    s3.getObject.mockResolvedValue({ Body: body, ContentLength: 79051557 });
    const f = await testReports.openBundle(finishedRun(), 'tp-mcp-hub', 'r1');
    expect(s3.getObject).toHaveBeenCalledWith(`${BASE}.tar.gz`);
    expect(f).toMatchObject({ status: 200, body });
    expect(f.headers).toMatchObject({
      'Content-Type': 'application/gzip', 'Content-Length': '79051557',
      'Content-Disposition': 'attachment; filename="tp-mcp-hub-r1.tar.gz"',
      // Sandboxed like every response of the signed-link route, and not readable cross-origin (PCP-28261).
      'Content-Security-Policy': testReports.SANDBOX_CSP,
    });
    expect(f.headers['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('answers 404 when there is no bundle', async () => {
    s3.getObject.mockResolvedValue(null);
    await expect(testReports.openBundle(finishedRun(), 'tp-mcp-hub', 'r1')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('signed report links', () => {
  const claims = { email: 'a@x.com', runName: RUN, pkg: 'tp-mcp-hub', runId: 'r1' };

  it('the listing gives each report with report.html a link for the caller, which verifies back to them', async () => {
    const out = await testReports.listForRun(finishedRun(), { email: 'a@x.com' });
    const token = out.reports[0].href.split('/')[4];
    expect(testReports.verifyLink(token)).toEqual(claims);
  });

  it('no link for a report without report.html, nor without a caller', async () => {
    s3.objectExists.mockImplementation(async (key) => !key.endsWith('/report.html'));
    expect((await testReports.listForRun(finishedRun(), { email: 'a@x.com' })).reports[0].href).toBeUndefined();
    s3.objectExists.mockResolvedValue(true);
    expect((await testReports.listForRun(finishedRun())).reports[0].href).toBeUndefined();
  });

  it('asked for bundle links (the MCP tool), the listing gives each report with a bundle one for the caller, which verifies back to them (PCP-28261)', async () => {
    const out = await testReports.listForRun(finishedRun(), { email: 'a@x.com' }, { bundleLinks: true });
    const [, , , , token, path] = out.reports[0].bundleHref.split('/');
    expect(testReports.verifyLink(token)).toEqual({ ...claims, bundle: true });
    expect(path).toBe(testReports.BUNDLE_PATH);
    expect(testReports.linkTarget(testReports.verifyLink(token), path)).toBe('bundle');
  });

  it('a report token opens the report\'s files but not the bundle; a bundle token the bundle only', async () => {
    const out = await testReports.listForRun(finishedRun(), { email: 'a@x.com' }, { bundleLinks: true });
    const report = testReports.verifyLink(out.reports[0].href.split('/')[4]);
    const bundle = testReports.verifyLink(out.reports[0].bundleHref.split('/')[4]);
    expect(testReports.linkTarget(report, 'report.html')).toBe('file');
    expect(testReports.linkTarget(report, 'steps/01/bundle.tar.gz')).toBe('file');
    expect(() => testReports.linkTarget(report, 'bundle.tar.gz')).toThrow(expect.objectContaining({ statusCode: 403 }));
    expect(() => testReports.linkTarget(bundle, 'report.html')).toThrow(expect.objectContaining({ statusCode: 403 }));
    expect(() => testReports.linkTarget(bundle, 'report.json')).toThrow(expect.objectContaining({ statusCode: 403 }));
  });

  it('no bundle link unless asked (the Status page), nor for a report without a bundle, nor without a caller', async () => {
    const statusPage = (await testReports.listForRun(finishedRun(), { email: 'a@x.com' })).reports[0];
    expect(statusPage.hasBundle).toBe(true);
    expect(statusPage.bundleHref).toBeUndefined();
    s3.objectExists.mockImplementation(async (key) => !key.endsWith('.tar.gz'));
    const noBundle = (await testReports.listForRun(finishedRun(), { email: 'a@x.com' }, { bundleLinks: true })).reports[0];
    expect(noBundle.bundleHref).toBeUndefined();
    expect(noBundle.href).toBeDefined();
    s3.objectExists.mockResolvedValue(true);
    expect((await testReports.listForRun(finishedRun(), undefined, { bundleLinks: true })).reports[0].bundleHref).toBeUndefined();
  });

  it('a bundle link expires after BUNDLE_LINK_TTL_MS (15 min), a report link still after 8 h', () => {
    const t0 = Date.parse('2026-10-30T00:00:00Z');
    const bundle = testReports.signLink({ ...claims, bundle: true }, t0);
    expect(testReports.verifyLink(bundle, t0 + testReports.BUNDLE_LINK_TTL_MS - 1)).toEqual({ ...claims, bundle: true });
    expect(() => testReports.verifyLink(bundle, t0 + testReports.BUNDLE_LINK_TTL_MS)).toThrow(/expired/);
    expect(testReports.BUNDLE_LINK_TTL_MS).toBe(15 * 60 * 1000);
    expect(testReports.verifyLink(testReports.signLink(claims, t0), t0 + testReports.BUNDLE_LINK_TTL_MS)).toEqual(claims);
  });

  it('only the reserved root path is the bundle, as a string or as segments', () => {
    expect(testReports.isBundlePath('bundle.tar.gz')).toBe(true);
    expect(testReports.isBundlePath(['bundle.tar.gz'])).toBe(true);
    for (const p of ['steps/bundle.tar.gz', './bundle.tar.gz', 'bundle.tar.gz/', 'report.html', '', undefined]) {
      expect(testReports.isBundlePath(p)).toBe(false);
    }
  });

  it('a link expires after LINK_TTL_MS (8 h)', () => {
    const t0 = Date.parse('2026-10-30T00:00:00Z');
    const token = testReports.signLink(claims, t0);
    expect(testReports.verifyLink(token, t0 + testReports.LINK_TTL_MS - 1)).toEqual(claims);
    expect(() => testReports.verifyLink(token, t0 + testReports.LINK_TTL_MS)).toThrow(/expired/);
    expect(testReports.LINK_TTL_MS).toBe(8 * 60 * 60 * 1000);
  });

  it('refuses a token whose claims were changed (another user, run or report)', () => {
    const [payload, sig] = testReports.signLink(claims).split('.');
    const body = JSON.parse(Buffer.from(payload, 'base64url').toString());
    for (const change of [{ e: 'b@x.com' }, { r: 'other-run' }, { p: 'tp-o11y-service' }, { i: 'r2' }, { x: body.x + 1 }]) {
      const forged = Buffer.from(JSON.stringify({ ...body, ...change })).toString('base64url');
      expect(() => testReports.verifyLink(`${forged}.${sig}`)).toThrow(expect.objectContaining({ statusCode: 403 }));
    }
  });

  it('refuses a token signed with another key, and accepts one signed with a rotated-out key still listed', () => {
    const token = testReports.signLink(claims);
    testReports._deps.signingKeys = () => ['session-key-2'];
    expect(() => testReports.verifyLink(token)).toThrow(expect.objectContaining({ statusCode: 403 }));
    testReports._deps.signingKeys = () => ['session-key-2', 'session-key-1'];
    expect(testReports.verifyLink(token)).toEqual(claims);
  });

  it('the link key is not the session key itself (a session cookie signature is not a link)', () => {
    const crypto = nodeRequire('crypto');
    const [payload] = testReports.signLink(claims).split('.');
    const sessionSig = crypto.createHmac('sha256', 'session-key-1').update(payload).digest('base64url');
    expect(() => testReports.verifyLink(`${payload}.${sessionSig}`)).toThrow(expect.objectContaining({ statusCode: 403 }));
  });

  it.each([['', 'empty'], ['abc', 'no dot'], ['a.b.c', 'two dots'], ['a b.c', 'space'], ['x'.repeat(3000) + '.y', 'too long'], [undefined, 'missing']])(
    'refuses a malformed token %#', (token) => {
      expect(() => testReports.verifyLink(token)).toThrow(expect.objectContaining({ statusCode: 403 }));
    },
  );

  it('refuses a validly signed token with unusable claims', () => {
    const crypto = nodeRequire('crypto');
    const key = crypto.createHmac('sha256', 'session-key-1').update('pcp-27522/test-report-link/v1').digest();
    const sign = (obj) => {
      const p = Buffer.from(JSON.stringify(obj)).toString('base64url');
      return `${p}.${crypto.createHmac('sha256', key).update(p).digest('base64url')}`;
    };
    const ok = { e: 'a@x.com', r: RUN, p: 'tp-mcp-hub', i: 'r1', x: Date.now() + 60000 };
    expect(testReports.verifyLink(sign(ok)).email).toBe('a@x.com');
    expect(testReports.verifyLink(sign({ ...ok, k: 'b' })).bundle).toBe(true);
    // An unknown scope (PCP-28261) is not a wider one.
    for (const bad of [{ ...ok, e: '' }, { ...ok, p: '..' }, { ...ok, i: 'a/b' }, { ...ok, x: 'later' }, { ...ok, r: 7 }, { ...ok, k: 'all' }, { ...ok, k: null }]) {
      expect(() => testReports.verifyLink(sign(bad))).toThrow(expect.objectContaining({ statusCode: 403 }));
    }
  });
});
