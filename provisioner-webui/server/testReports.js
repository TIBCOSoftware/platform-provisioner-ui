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

'use strict';

// Post-install test reports of a deployment, for the status page (PCP-27522).
//
// The deploy pipeline (gcp-k3s, with the MCP Hub / o11y-service tests selected) waits for the
// test console's auto-runs, then uploads each run's bundle to the reports bucket (reportsS3.js
// has the layout). This module lists them for a run and serves their files, read only:
// - the list: one entry per package and run, with the outcome and counts from its report.json;
// - a file: a path under <package>/<runId>/, only through a run the caller is authorized for
//   (the route checks that on every request), with a Content-Type from its extension.
//
// The files come from the test instance, so they are not trusted. Every one of them (report.html,
// index.html, the step pages, an SVG) is served with SANDBOX_CSP: an opaque origin, without
// allow-same-origin, so no page of a report can read this origin's session or call its API.
//
// A sandboxed page has no cookie to send (opaque origin), so a report is opened through a signed
// link, /cic2-ws/v1/test-report-files/<token>/report.html, whose relative URLs all carry the
// token: it names the run, the report and the user, expires after LINK_TTL_MS, and each request
// is still authorized as that user against the run's account. The pages' fetches come from an
// opaque origin (Origin: null), hence Access-Control-Allow-Origin: * on these responses; the
// token is the credential, so that lets nobody read what they could not already open.

const crypto = require('crypto');
const reportsS3 = require('./reportsS3');
const k8s = require('./k8s');
const { signingKeys } = require('./secret');

const CACHE_SIZE = 200;
// A finished run's reports are final (the upload runs inside the run), but "none yet" is
// re-checked after a while.
const NONE_TTL_MS = 10 * 60 * 1000;
// A listing whose report.json could not be read (S3 trouble, not a missing file) is retried soon.
const RETRY_TTL_MS = 60 * 1000;
// report.json is 30-150 KB for a full run.
const MAX_REPORT_JSON_BYTES = 4 * 1024 * 1024;
// An HTML page is read whole to add the storage shim; report.html is 1-2 MB, a Playwright report a few MB.
const MAX_SANDBOXED_HTML_BYTES = 32 * 1024 * 1024;
const MAX_PATH = 1024;
const OUTCOMES = ['passed', 'failed', 'incomplete', 'cancelled', 'error'];
const COUNT_KEYS = ['passed', 'failed', 'flaky', 'skipped', 'notRun', 'total'];

// The response header of every report file: an opaque origin, scripts and downloads only.
// Same value as tp-mcp-hub automation/runner/report-sandbox.mjs REPORT_SANDBOX_CSP. No
// allow-popups: report.html then opens a step page in the same tab (its window.open('') popup
// would be another opaque origin, which report.html cannot drive).
const SANDBOX_CSP = 'sandbox allow-scripts allow-downloads';

// A memory-only window.localStorage / sessionStorage for a sandboxed page, where the real ones
// throw (Playwright's report reads its settings from localStorage on load: a blank page
// without it). Copied from tp-mcp-hub automation/runner/report-sandbox.mjs STORAGE_SHIM
// (PCP-25395 H2); keep the two in step.
const STORAGE_SHIM = `<script>(function () {
  try { window.localStorage; return; } catch (e) { /* sandboxed: no storage of its own */ }
  var mem = function () {
    var m = new Map();
    var api = {
      getItem: function (k) { k = String(k); return m.has(k) ? m.get(k) : null; },
      setItem: function (k, v) { m.set(String(k), String(v)); },
      removeItem: function (k) { m.delete(String(k)); },
      clear: function () { m.clear(); },
      key: function (i) { var ks = Array.from(m.keys()); return i < ks.length ? ks[i] : null; }
    };
    return new Proxy(api, {
      get: function (t, k) { if (k === 'length') return m.size; if (k in t) return t[k]; return typeof k === 'string' && m.has(k) ? m.get(k) : undefined; },
      set: function (t, k, v) { m.set(String(k), String(v)); return true; },
      deleteProperty: function (t, k) { m.delete(String(k)); return true; }
    });
  };
  Object.defineProperty(window, 'localStorage', { value: mem(), configurable: true });
  Object.defineProperty(window, 'sessionStorage', { value: mem(), configurable: true });
})();</script>`;

/** `html` with STORAGE_SHIM as the first thing its page runs (after `<head>`, else at the very start). */
function withStorageShim(html) {
  const s = String(html);
  const m = /<head(\s[^>]*)?>/i.exec(s);
  return m ? `${s.slice(0, m.index + m[0].length)}${STORAGE_SHIM}${s.slice(m.index + m[0].length)}` : `${STORAGE_SHIM}${s}`;
}

const CONTENT_TYPES = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  webm: 'video/webm',
  mp4: 'video/mp4',
  zip: 'application/zip',
  gz: 'application/gzip',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

/** The Content-Type of a report file from its name; the extension-less `log` is text. */
function contentTypeOf(path) {
  const name = path.split('/').pop();
  if (name === 'log') {
    return CONTENT_TYPES.log;
  }
  const dot = name.lastIndexOf('.');
  return (dot > 0 && CONTENT_TYPES[name.slice(dot + 1).toLowerCase()]) || 'application/octet-stream';
}

const isHtml = (path) => /\.html?$/i.test(path);

/**
 * A path inside a report, as relative segments: no empty, "." or ".." segment, no backslash,
 * no control character, not absolute. null when it is not one.
 * @param {string|string[]} raw the route's wildcard (a string, or the decoded segments)
 */
function reportPath(raw) {
  const segments = Array.isArray(raw) ? raw : String(raw ?? '').split('/');
  const path = segments.join('/');
  if (path === '' || path.length > MAX_PATH) {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  const bad = (s) => s === '' || s === '.' || s === '..' || /[\\\u0000-\u001f\u007f]/.test(s);
  return segments.some(bad) ? null : path;
}

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

// ---- signed report links ----
const LINK_TTL_MS = 8 * 60 * 60 * 1000;
// A bundle link goes to an agent, which fetches it at once; its URL ends up in transcripts and
// logs far more often than a report link in a browser, so it lives minutes, not hours (PCP-28261).
const BUNDLE_LINK_TTL_MS = 15 * 60 * 1000;
const LINK_PURPOSE = 'pcp-27522/test-report-link/v1';
const LINK_PREFIX = '/cic2-ws/v1/test-report-files';
const MAX_TOKEN = 2048;
const b64u = (buf) => Buffer.from(buf).toString('base64url');
// One key per session-signing key (rotation: sign with the first, accept any), separated by purpose.
const linkKeys = () => deps.signingKeys('SESSION_SECRET').map((k) => crypto.createHmac('sha256', k).update(LINK_PURPOSE).digest());
const mac = (key, payload) => crypto.createHmac('sha256', key).update(payload).digest();

/**
 * A token for one report of one run, for one user.
 * bundle: a token for the report's bundle only (k: 'b'); without it, for the report's files only.
 */
function signLink({ email, runName, pkg, runId, bundle }, now = Date.now()) {
  const ttl = bundle ? BUNDLE_LINK_TTL_MS : LINK_TTL_MS;
  const payload = b64u(JSON.stringify({ e: email, r: runName, p: pkg, i: runId, x: now + ttl, ...(bundle ? { k: 'b' } : {}) }));
  return `${payload}.${b64u(mac(linkKeys()[0], payload))}`;
}

/**
 * The claims of a link token: {email, runName, pkg, runId}, plus bundle: true for a bundle token.
 * @throws 403 when the token is malformed, not signed by us or expired
 */
function verifyLink(token, now = Date.now()) {
  const invalid = () => httpError(403, 'This test report link is not valid. Open the report again from the Status page.');
  if (typeof token !== 'string' || token.length > MAX_TOKEN || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    throw invalid();
  }
  const [payload, sig] = token.split('.');
  const given = Buffer.from(sig, 'base64url');
  const signed = linkKeys().some((key) => {
    const expected = mac(key, payload);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  });
  if (!signed) {
    throw invalid();
  }
  let c;
  try {
    c = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch (e) {
    throw invalid();
  }
  if (typeof c?.e !== 'string' || !c.e || typeof c.r !== 'string' || !deps.reportsS3.isTestReportId(c.p) || !deps.reportsS3.isTestReportId(c.i) || typeof c.x !== 'number'
    || (c.k !== undefined && c.k !== 'b')) {
    throw invalid();
  }
  if (c.x <= now) {
    throw httpError(403, 'This test report link has expired. Open the report again from the Status page.');
  }
  return { email: c.e, runName: c.r, pkg: c.p, runId: c.i, ...(c.k === 'b' ? { bundle: true } : {}) };
}

/** The URL a user opens a report's report.html with (its relative URLs keep the token). */
const reportLink = (claims, now) => `${LINK_PREFIX}/${signLink(claims, now)}/report.html`;

// PCP-28261: under a link, this reserved path is the report's bundle (<base>.tar.gz, as openBundle
// serves it), not a file inside the report: an agent (the MCP listTestReports tool) downloads it
// with curl, without a session cookie. The console's bundle has no file of that name at its root.
// A bundle has its own token (k: 'b'): a report.html token sits in the URL of a page that runs the
// test instance's scripts, and must not open more than that report's files did before.
const BUNDLE_PATH = 'bundle.tar.gz';

/** Whether a link's path (the route's wildcard) asks for the bundle. */
const isBundlePath = (raw) => reportPath(raw) === BUNDLE_PATH;

/**
 * What a verified link may open at a path: 'bundle' (a bundle token at BUNDLE_PATH) or 'file'
 * (a report token anywhere else).
 * @throws 403 when the token is for the other one
 */
function linkTarget(claims, rawPath) {
  const wantsBundle = isBundlePath(rawPath);
  if (wantsBundle !== Boolean(claims?.bundle)) {
    throw httpError(403, 'This test report link is not valid for this file.');
  }
  return wantsBundle ? 'bundle' : 'file';
}

/** The URL of a report's bundle, for one user. */
const bundleLink = (claims, now) => `${LINK_PREFIX}/${signLink({ ...claims, bundle: true }, now)}/${BUNDLE_PATH}`;

const str = (v, max = 200) => (typeof v === 'string' && v.trim() !== '' ? v.slice(0, max) : undefined);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** The fields of a report.json the status page shows, type-checked. */
function summarize(report) {
  if (!report || typeof report !== 'object') {
    return {};
  }
  const counts = {};
  for (const k of COUNT_KEYS) {
    if (num(report.counts?.[k]) !== undefined) {
      counts[k] = report.counts[k];
    }
  }
  const out = {
    title: str(report.title),
    outcome: OUTCOMES.includes(report.outcome) ? report.outcome : undefined,
    counts: Object.keys(counts).length ? counts : undefined,
    durationMs: num(report.durationMs),
    startedAt: num(report.startedAt),
    endedAt: num(report.endedAt),
  };
  Object.keys(out).forEach((k) => out[k] === undefined && delete out[k]);
  return out;
}

const isFinished = (run) => Boolean(run?.status?.completionTime) || ['True', 'False'].includes(run?.status?.conditions?.[0]?.status);
const runKey = (run) => run.metadata?.uid || run.metadata?.name;

// Listings of finished runs, by run uid (a name can be reused after a delete); oldest out.
const cache = new Map();

function cached(key) {
  const entry = cache.get(key);
  if (entry && entry.expiresAt && entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return entry?.value;
}

function remember(key, value, ttlMs) {
  cache.set(key, { value, expiresAt: ttlMs ? Date.now() + ttlMs : 0 });
  if (cache.size > CACHE_SIZE) {
    cache.delete(cache.keys().next().value);
  }
  return value;
}

/** The run's reports with their S3 key prefixes (server side only). */
async function findReports(run) {
  const key = `list:${runKey(run)}`;
  const hit = cached(key);
  if (hit) {
    return hit;
  }
  const name = run.metadata?.name;
  // The key embeds the instance name from the run's recipe, as for the failure analysis.
  const recipe = await deps.k8s.getPipelineRunRecipe(name);
  const instance = deps.reportsS3.instanceName(recipe);
  const entries = await deps.reportsS3.listTestReports(name, instance, run.status?.startTime, run.status?.completionTime || new Date().toISOString());
  let summaryFailed = false;
  const reports = await Promise.all(entries.map(async (e) => {
    const [report, hasReport, hasBundle] = await Promise.all([
      // Best effort: the report is still listed without its summary.
      deps.reportsS3.readJson(`${e.base}/report.json`, MAX_REPORT_JSON_BYTES).catch(() => {
        summaryFailed = true;
        return null;
      }),
      deps.reportsS3.objectExists(`${e.base}/report.html`),
      deps.reportsS3.objectExists(`${e.base}.tar.gz`),
    ]);
    return { package: e.package, runId: e.runId, base: e.base, hasReport, hasBundle, ...summarize(report) };
  }));
  if (!reports.length) {
    return remember(key, reports, NONE_TTL_MS);
  }
  return summaryFailed ? remember(key, reports, RETRY_TTL_MS) : remember(key, reports);
}

/**
 * The status-page listing of a run's test reports.
 * @param {object} run a PipelineRun the caller is authorized for
 * @param {{email: string}} user the caller: each report with a report.html gets a signed link (href) for them
 * @param {{bundleLinks?: boolean}} [options] bundleLinks: also a signed bundle download link (bundleHref)
 *   for each report with a bundle — for the MCP tool only; the Status page downloads through its
 *   cookie route, so it is not handed bearer links it never uses
 * @returns {Promise<{state: 'ready'|'none'|'pending'|'disabled'|'error', reports: object[], message?: string}>}
 *   pending: the run has not finished (nothing is shown until the upload is done)
 */
async function listForRun(run, user, { bundleLinks = false } = {}) {
  if (!deps.reportsS3.isEnabled()) {
    return { state: 'disabled', reports: [] };
  }
  if (!isFinished(run)) {
    return { state: 'pending', reports: [] };
  }
  try {
    const reports = await findReports(run);
    const now = Date.now();
    // eslint-disable-next-line no-unused-vars
    const visible = reports.map(({ base, ...rest }) => {
      const claims = { email: user?.email, runName: run.metadata.name, pkg: rest.package, runId: rest.runId };
      return {
        ...rest,
        ...(rest.hasReport && user?.email ? { href: reportLink(claims, now) } : {}),
        ...(bundleLinks && rest.hasBundle && user?.email ? { bundleHref: bundleLink(claims, now) } : {}),
      };
    });
    return { state: visible.length ? 'ready' : 'none', reports: visible };
  } catch (e) {
    console.error(`[testReports] listing failed for ${run.metadata?.name}: ${e.message}`);
    return { state: 'error', reports: [], message: 'The test reports could not be read.' };
  }
}

/** The key prefix of one report of the run. @throws 404 when the run has no such report */
async function reportBase(run, pkg, runId) {
  if (!deps.reportsS3.isEnabled()) {
    throw httpError(404, 'Test reports are not available');
  }
  if (!deps.reportsS3.isTestReportId(pkg) || !deps.reportsS3.isTestReportId(runId)) {
    throw httpError(400, 'Not a test report');
  }
  if (!isFinished(run)) {
    throw httpError(404, 'No such test report');
  }
  const found = (await findReports(run)).find((r) => r.package === pkg && r.runId === runId);
  if (!found) {
    throw httpError(404, 'No such test report');
  }
  return found.base;
}

/**
 * A file of a report, ready to send.
 * @param {object} run a PipelineRun the caller is authorized for
 * @param {string} range the request's Range header (ignored for HTML)
 * @returns {Promise<{status: number, headers: object, body: string|import('stream').Readable}>}
 * @throws 400 / 404 / 413 / 416 with statusCode
 */
async function openFile(run, pkg, runId, rawPath, range) {
  const path = reportPath(rawPath);
  if (!path) {
    throw httpError(400, 'Not a report path');
  }
  const base = await reportBase(run, pkg, runId);
  const html = isHtml(path);
  const object = await deps.reportsS3.getObject(`${base}/${path}`, html ? undefined : range);
  if (!object) {
    throw httpError(404, 'No such file in the test report');
  }
  const headers = {
    'Content-Type': contentTypeOf(path),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=300',
    'Accept-Ranges': html ? 'none' : 'bytes',
    // Whatever its type: an SVG runs script too.
    'Content-Security-Policy': SANDBOX_CSP,
    'Access-Control-Allow-Origin': '*',
  };
  if (html) {
    if (object.ContentLength > MAX_SANDBOXED_HTML_BYTES) {
      object.Body.destroy?.();
      throw httpError(413, 'The page is too large to serve');
    }
    return { status: 200, headers, body: withStorageShim(await object.Body.transformToString()) };
  }
  if (object.ContentLength !== undefined) {
    headers['Content-Length'] = String(object.ContentLength);
  }
  if (object.ContentRange) {
    headers['Content-Range'] = object.ContentRange;
  }
  return { status: object.ContentRange ? 206 : 200, headers, body: object.Body };
}

/**
 * The report's bundle (the tar.gz the console exported), as a download.
 * @throws 400 / 404 with statusCode
 */
async function openBundle(run, pkg, runId) {
  const base = await reportBase(run, pkg, runId);
  const object = await deps.reportsS3.getObject(`${base}.tar.gz`);
  if (!object) {
    throw httpError(404, 'The test report has no bundle');
  }
  const headers = {
    'Content-Type': 'application/gzip',
    'Content-Disposition': `attachment; filename="${pkg}-${runId}.tar.gz"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=300',
    // Served on the signed-link route too (PCP-28261), where every response is sandboxed. No
    // Access-Control-Allow-Origin, on purpose: a report page's script cannot read the bundle.
    'Content-Security-Policy': SANDBOX_CSP,
  };
  if (object.ContentLength !== undefined) {
    headers['Content-Length'] = String(object.ContentLength);
  }
  return { status: 200, headers, body: object.Body };
}

// Test seam: replace deps.k8s / deps.reportsS3 / deps.signingKeys; _resetCache between tests.
const deps = { k8s, reportsS3, signingKeys };

module.exports = {
  LINK_PREFIX,
  LINK_TTL_MS,
  BUNDLE_LINK_TTL_MS,
  BUNDLE_PATH,
  isBundlePath,
  linkTarget,
  signLink,
  verifyLink,
  SANDBOX_CSP,
  STORAGE_SHIM,
  withStorageShim,
  contentTypeOf,
  reportPath,
  summarize,
  isFinished,
  listForRun,
  openFile,
  openBundle,
  _deps: deps,
  _resetCache: () => cache.clear(),
};
