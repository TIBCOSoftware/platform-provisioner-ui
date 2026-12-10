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

// Native require: the same CJS instance the server uses (memory: vitest-server-mock-cjs).
const nodeRequire = createRequire(import.meta.url);
const reportsS3 = nodeRequire('./reportsS3');

const RUN = 'generic-runner-gcp-98372901679-1793185861309';
const KEY = `reports/2026/10/28/${RUN}-ins-sneha-latest/ai-analysis/analysis.json`;

describe('isEnabled', () => {
  afterEach(() => {
    delete process.env.REPORTS_S3_BUCKET;
  });

  it('is off when REPORTS_S3_BUCKET is unset or blank', () => {
    expect(reportsS3.isEnabled()).toBe(false);
    process.env.REPORTS_S3_BUCKET = '  ';
    expect(reportsS3.isEnabled()).toBe(false);
  });

  it('is on when REPORTS_S3_BUCKET is set', () => {
    process.env.REPORTS_S3_BUCKET = 'reports-bucket';
    expect(reportsS3.isEnabled()).toBe(true);
  });
});

describe('instanceName (the analyzer rules)', () => {
  const recipe = (guiEnv) => ({ meta: { guiEnv } });

  it('takes the GCP instance of an on-prem GCP recipe', () => {
    expect(reportsS3.instanceName(recipe({ GUI_GCP_INSTANCE_NAME: 'ins-sneha-latest', GUI_GCP_REGION: 'us-central1-b' }))).toBe('ins-sneha-latest');
  });

  it('prefers the GUI_ key, then the plain key, AWS before GCP', () => {
    expect(reportsS3.instanceName(recipe({ GUI_GCP_INSTANCE_NAME: 'gcp', GCP_INSTANCE_NAME: 'plain' }))).toBe('gcp');
    expect(reportsS3.instanceName(recipe({ GCP_INSTANCE_NAME: 'plain' }))).toBe('plain');
    expect(reportsS3.instanceName(recipe({ GUI_AWS_INSTANCE_NAME: 'stack', GUI_GCP_INSTANCE_NAME: 'gcp' }))).toBe('stack');
  });

  it('never uses an unexpanded expression', () => {
    expect(reportsS3.instanceName(recipe({ GUI_GCP_INSTANCE_NAME: '${NAME}', GCP_INSTANCE_NAME: 'plain' }))).toBe('plain');
    expect(reportsS3.instanceName(recipe({ GUI_GCP_INSTANCE_NAME: '$(whoami)' }))).toBe('');
  });

  it('drops a value that is not a safe key segment (no fallback to the next cloud)', () => {
    expect(reportsS3.instanceName(recipe({ GUI_AWS_INSTANCE_NAME: '../x', GUI_GCP_INSTANCE_NAME: 'gcp' }))).toBe('');
    expect(reportsS3.instanceName(recipe({ GUI_GCP_INSTANCE_NAME: 'a/b' }))).toBe('');
  });

  it('is empty without a usable guiEnv', () => {
    expect(reportsS3.instanceName(null)).toBe('');
    expect(reportsS3.instanceName({ meta: {} })).toBe('');
    expect(reportsS3.instanceName(recipe({ GUI_GCP_INSTANCE_NAME: { nested: true } }))).toBe('');
  });
});

describe('runDays', () => {
  it('returns each UTC day the run spanned, newest first', () => {
    expect(reportsS3.runDays('2026-10-31T20:00:00Z', '2026-11-01T05:00:00Z')).toEqual(['2026/11/01', '2026/10/31']);
  });

  it('uses the start day without a completion time, caps the scan at 3 days', () => {
    expect(reportsS3.runDays('2026-01-05T00:00:00Z')).toEqual(['2026/01/05']);
    expect(reportsS3.runDays('2026-10-01T00:00:00Z', '2026-10-20T00:00:00Z')).toHaveLength(3);
    expect(reportsS3.runDays('not-a-date')).toEqual([]);
  });
});

describe('analysisKeys', () => {
  it('builds the exact key, with the instance when there is one', () => {
    expect(reportsS3.analysisKeys(RUN, 'ins-sneha-latest', '2026-10-28T11:11:01Z', '2026-10-28T11:12:13Z')).toEqual([KEY]);
    expect(reportsS3.analysisKeys('r', '', '2026-10-28T11:11:01Z')).toEqual(['reports/2026/10/28/r/ai-analysis/analysis.json']);
  });

  it('builds nothing for a run name that is not a key segment', () => {
    expect(reportsS3.analysisKeys('a/b', '', '2026-10-28T11:11:01Z')).toEqual([]);
    expect(reportsS3.analysisKeys('', '', '2026-10-28T11:11:01Z')).toEqual([]);
  });
});

describe('findAnalysis', () => {
  const realGetClient = reportsS3._deps.getClient;
  let send;

  beforeEach(() => {
    process.env.REPORTS_S3_BUCKET = 'reports-bucket';
    send = vi.fn();
    reportsS3._deps.getClient = () => ({ send });
  });

  afterEach(() => {
    reportsS3._deps.getClient = realGetClient;
    delete process.env.REPORTS_S3_BUCKET;
  });

  const object = (text, length = text.length) => ({ ContentLength: length, Body: { transformToString: async () => text } });
  const noSuchKey = () => Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });

  it('reads the exact key (no listing, so no other run can match)', async () => {
    send.mockResolvedValueOnce(object('{"category":"capacity"}'));
    const found = await reportsS3.findAnalysis(RUN, 'ins-sneha-latest', '2026-10-28T11:11:01Z', '2026-10-28T11:12:13Z');
    expect(found).toEqual({ key: KEY, analysis: { category: 'capacity' } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].input).toEqual({ Bucket: 'reports-bucket', Key: KEY });
  });

  it('tries the earlier day when the later one has no object', async () => {
    send.mockRejectedValueOnce(noSuchKey()).mockResolvedValueOnce(object('{}'));
    const found = await reportsS3.findAnalysis('r', '', '2026-10-31T20:00:00Z', '2026-11-01T05:00:00Z');
    expect(found.key).toBe('reports/2026/10/31/r/ai-analysis/analysis.json');
    expect(send.mock.calls[0][0].input.Key).toBe('reports/2026/11/01/r/ai-analysis/analysis.json');
  });

  it('returns null when no analysis exists', async () => {
    send.mockRejectedValue(noSuchKey());
    expect(await reportsS3.findAnalysis(RUN, '', '2026-10-28T11:11:01Z')).toBeNull();
  });

  it('refuses an oversized object, by header or by what was read', async () => {
    send.mockResolvedValueOnce(object('{}', 5 * 1024 * 1024));
    await expect(reportsS3.findAnalysis(RUN, '', '2026-10-28T11:11:01Z')).rejects.toThrow(/too large/);
    send.mockResolvedValueOnce(object('x'.repeat(1024 * 1024 + 1), undefined));
    await expect(reportsS3.findAnalysis(RUN, '', '2026-10-28T11:11:01Z')).rejects.toThrow(/too large/);
  });

  it('propagates any other S3 error', async () => {
    send.mockRejectedValue(Object.assign(new Error('Access Denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }));
    await expect(reportsS3.findAnalysis(RUN, '', '2026-10-28T11:11:01Z')).rejects.toThrow('Access Denied');
  });

  it('gives every read the same deadline, so a slow S3 fails instead of hanging (PCP-27624)', async () => {
    const realTimeout = reportsS3._deps.findTimeoutMs;
    reportsS3._deps.findTimeoutMs = 50;
    // The later day has no object; the earlier day's read hangs until its abortSignal fires, like the SDK does.
    send.mockRejectedValueOnce(noSuchKey()).mockImplementation((command, options) => new Promise((resolve, reject) => {
      options.abortSignal.addEventListener('abort', () => reject(options.abortSignal.reason));
    }));
    try {
      await expect(reportsS3.findAnalysis('r', '', '2026-10-31T20:00:00Z', '2026-11-01T05:00:00Z')).rejects.toMatchObject({ name: 'TimeoutError' });
      expect(send).toHaveBeenCalledTimes(2);
      // One deadline for the whole lookup, not a fresh one per day.
      expect(send.mock.calls[0][1].abortSignal).toBeInstanceOf(AbortSignal);
      expect(send.mock.calls[1][1].abortSignal).toBe(send.mock.calls[0][1].abortSignal);
    } finally {
      reportsS3._deps.findTimeoutMs = realTimeout;
    }
  });
});

describe('S3 timeouts (PCP-27624)', () => {
  const { S3Client } = nodeRequire('@aws-sdk/client-s3');
  const http = nodeRequire('http');
  let server;
  let endpoint;
  let received;
  const sockets = new Set();

  beforeEach(async () => {
    process.env.REPORTS_S3_BUCKET = 'reports-bucket';
    // Accepts the connection and never answers: a hung S3.
    received = 0;
    server = http.createServer(() => {
      received += 1;
    });
    server.on('connection', (socket) => sockets.add(socket));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    sockets.forEach((socket) => socket.destroy());
    sockets.clear();
    await new Promise((resolve) => server.close(resolve));
    delete process.env.REPORTS_S3_BUCKET;
  });

  const localClient = (options) => new S3Client({
    ...options,
    endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
  });

  it('configures connection and request timeouts and bounded retries', () => {
    const options = reportsS3.clientOptions();
    expect(options.requestHandler.connectionTimeout).toBeGreaterThan(0);
    expect(options.requestHandler.requestTimeout).toBeGreaterThan(0);
    expect(options.requestHandler.requestTimeout).toBeLessThanOrEqual(5000);
    expect(options.requestHandler.throwOnRequestTimeout).toBe(true);
    expect(options.maxAttempts).toBeLessThanOrEqual(3);
  });

  it('the SDK honours the request timeout option shape used by clientOptions', async () => {
    const options = reportsS3.clientOptions();
    const client = localClient({ ...options, maxAttempts: 1, requestHandler: { ...options.requestHandler, requestTimeout: 200 } });
    const realGetClient = reportsS3._deps.getClient;
    reportsS3._deps.getClient = () => client;
    const started = Date.now();
    try {
      await expect(reportsS3.findAnalysis(RUN, '', '2026-10-28T11:11:01Z')).rejects.toThrow(/requestTimeout/);
    } finally {
      reportsS3._deps.getClient = realGetClient;
      client.destroy();
    }
    // The request reached the hung server and the handler's timeout ended it.
    expect(received).toBe(1);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('findAnalysis gives up on a hung S3 at its deadline, retries included', async () => {
    const client = localClient(reportsS3.clientOptions());
    const realGetClient = reportsS3._deps.getClient;
    const realTimeout = reportsS3._deps.findTimeoutMs;
    reportsS3._deps.getClient = () => client;
    reportsS3._deps.findTimeoutMs = 300;
    const started = Date.now();
    try {
      const error = await reportsS3.findAnalysis(RUN, '', '2026-10-28T11:11:01Z').then(() => null, (e) => e);
      expect(error).not.toBeNull();
      expect(error.message).not.toMatch(/requestTimeout/);
    } finally {
      reportsS3._deps.getClient = realGetClient;
      reportsS3._deps.findTimeoutMs = realTimeout;
      client.destroy();
    }
    expect(received).toBe(1);
    // Well under one request timeout (4 s): the deadline, not the per-request timeout, ended it.
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('test reports (PCP-27522)', () => {
  const realGetClient = reportsS3._deps.getClient;
  let send;
  const DIR = `${RUN}-ins-owen-mcp-88`;

  beforeEach(() => {
    process.env.REPORTS_S3_BUCKET = 'reports-bucket';
    send = vi.fn();
    reportsS3._deps.getClient = () => ({ send });
  });

  afterEach(() => {
    reportsS3._deps.getClient = realGetClient;
    delete process.env.REPORTS_S3_BUCKET;
  });

  const noSuchKey = () => Object.assign(new Error('missing'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
  const dirs = (prefix, names, more) => ({
    CommonPrefixes: names.map((n) => ({ Prefix: `${prefix}${n}/` })),
    IsTruncated: Boolean(more), NextContinuationToken: more,
  });

  it('builds one test-reports/ prefix per UTC day of the run, newest first', () => {
    expect(reportsS3.testReportPrefixes(RUN, 'ins-owen-mcp-88', '2026-10-29T14:41:06Z', '2026-10-30T00:43:12Z')).toEqual([
      `reports/2026/10/30/${DIR}/test-reports/`,
      `reports/2026/10/29/${DIR}/test-reports/`,
    ]);
    expect(reportsS3.testReportPrefixes('a/b', '', '2026-10-30T00:00:00Z')).toEqual([]);
  });

  it('lists packages, then runs, with a delimiter (never a "<run>-" prefix match)', async () => {
    const day = `reports/2026/10/30/${DIR}/test-reports/`;
    send.mockImplementation(async (cmd) => {
      const p = cmd.input.Prefix;
      expect(cmd.input.Delimiter).toBe('/');
      if (p === day) return dirs(p, ['tp-mcp-hub', 'tp-o11y-service']);
      if (p === `${day}tp-mcp-hub/`) return dirs(p, ['r1']);
      if (p === `${day}tp-o11y-service/`) return dirs(p, ['r2']);
      return dirs(p, []);
    });
    const found = await reportsS3.listTestReports(RUN, 'ins-owen-mcp-88', '2026-10-30T00:41:06Z', '2026-10-30T00:43:12Z');
    expect(found).toEqual([
      { package: 'tp-mcp-hub', runId: 'r1', base: `${day}tp-mcp-hub/r1` },
      { package: 'tp-o11y-service', runId: 'r2', base: `${day}tp-o11y-service/r2` },
    ]);
  });

  it('follows the continuation token, skips unusable names and keeps the newest day of a run seen twice', async () => {
    const d30 = `reports/2026/10/30/${DIR}/test-reports/`;
    const d29 = `reports/2026/10/29/${DIR}/test-reports/`;
    send.mockImplementation(async (cmd) => {
      const { Prefix: p, ContinuationToken: t } = cmd.input;
      if (p === d30) return t ? dirs(p, ['tp-o11y-service']) : dirs(p, ['tp-mcp-hub', '..', 'a b'], 'next');
      if (p === d29) return dirs(p, ['tp-mcp-hub']);
      if (p.endsWith('tp-mcp-hub/')) return dirs(p, ['r1']);
      if (p.endsWith('tp-o11y-service/')) return dirs(p, ['r2']);
      return dirs(p, []);
    });
    const found = await reportsS3.listTestReports(RUN, 'ins-owen-mcp-88', '2026-10-29T14:00:00Z', '2026-10-30T01:00:00Z');
    expect(found.map((f) => f.base)).toEqual([`${d30}tp-mcp-hub/r1`, `${d30}tp-o11y-service/r2`]);
  });

  it('caps the whole result at 200 reports, not each listing (each costs the caller S3 reads)', async () => {
    const names = (n, p) => Array.from({ length: n }, (_, i) => `${p}${i}`);
    send.mockImplementation(async (cmd) => {
      const p = cmd.input.Prefix;
      if (p.endsWith('/test-reports/')) return dirs(p, names(200, 'pkg'));
      return dirs(p, names(200, 'run'));
    });
    const found = await reportsS3.listTestReports(RUN, 'ins-owen-mcp-88', '2026-10-28T00:00:00Z', '2026-10-30T23:00:00Z');
    expect(found).toHaveLength(200);
    // One listing of the days' packages and one of the first package's runs: it stops there.
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('objectExists: true, false on a missing key, throws on anything else', async () => {
    send.mockResolvedValueOnce({});
    expect(await reportsS3.objectExists('k')).toBe(true);
    send.mockRejectedValueOnce(Object.assign(new Error('nf'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } }));
    expect(await reportsS3.objectExists('k')).toBe(false);
    send.mockRejectedValueOnce(Object.assign(new Error('denied'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }));
    await expect(reportsS3.objectExists('k')).rejects.toThrow('denied');
  });

  it('readJson: parses, null when missing, refuses an object larger than the cap', async () => {
    send.mockResolvedValueOnce({ ContentLength: 9, Body: { transformToString: async () => '{"a":1}' } });
    expect(await reportsS3.readJson('k', 100)).toEqual({ a: 1 });
    send.mockRejectedValueOnce(noSuchKey());
    expect(await reportsS3.readJson('k', 100)).toBeNull();
    send.mockResolvedValueOnce({ ContentLength: 101, Body: { transformToString: vi.fn() } });
    await expect(reportsS3.readJson('k', 100)).rejects.toThrow('too large');
  });

  it('readJson: releases the unread body of an object larger than the cap', async () => {
    const Body = { transformToString: vi.fn(), destroy: vi.fn() };
    send.mockResolvedValueOnce({ ContentLength: 101, Body });
    await expect(reportsS3.readJson('k', 100)).rejects.toThrow('too large');
    expect(Body.destroy).toHaveBeenCalled();
    expect(Body.transformToString).not.toHaveBeenCalled();
  });

  it('getObject: a range outside the object is 416, not a server error', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error('The requested range is not satisfiable'), { name: 'InvalidRange', $metadata: { httpStatusCode: 416 } }));
    await expect(reportsS3.getObject('k', 'bytes=999999999-')).rejects.toMatchObject({ statusCode: 416 });
    send.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'Unknown', $metadata: { httpStatusCode: 416 } }));
    await expect(reportsS3.getObject('k', 'bytes=999999999-')).rejects.toMatchObject({ statusCode: 416 });
  });

  it('getObject: passes a Range on, null when missing', async () => {
    send.mockResolvedValueOnce({ Body: 'b' });
    expect(await reportsS3.getObject('k', 'bytes=0-9')).toEqual({ Body: 'b' });
    expect(send.mock.calls[0][0].input).toEqual({ Bucket: 'reports-bucket', Key: 'k', Range: 'bytes=0-9' });
    send.mockRejectedValueOnce(noSuchKey());
    expect(await reportsS3.getObject('k')).toBeNull();
    expect(send.mock.calls[1][0].input).toEqual({ Bucket: 'reports-bucket', Key: 'k' });
  });

  it('isTestReportId matches the upload task\'s safe_id', () => {
    expect(reportsS3.isTestReportId('47a2b5da-1998-4dfc-9b2d-0c2cdd480b4e')).toBe(true);
    for (const bad of ['', '.', '..', 'a/b', 'a b', 'x'.repeat(129), undefined]) {
      expect(reportsS3.isTestReportId(bad)).toBe(false);
    }
  });
});
