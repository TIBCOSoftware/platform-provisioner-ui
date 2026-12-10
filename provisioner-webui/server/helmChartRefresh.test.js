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

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { createRequire } from 'node:module';

// Loaded through require() rather than vi.mock: the config enables vi.mock for
// server-internal requires via `deps.inline: [/server\//]`, and that pattern does
// not match Windows path separators, so on a Windows dev box those mocks are
// silently bypassed and the tests hit the real GitHub. Sharing the CommonJS
// module cache and spying on the exported functions behaves the same on every
// platform — helmChartRefresh calls `utils.fetchHelmChartFile(...)` as a property
// lookup, so replacing the property is enough to intercept it.
const require = createRequire(import.meta.url);
const utils = require('./utils.js');
const configMap = require('./configmap.js');
const helmChartRefresh = require('./helmChartRefresh.js');

const URL_A = 'https://github.com/tibco/tp-helm-charts/blob/gh-pages/index.yaml';
const URL_B = 'https://github.com/tibco/other-charts/blob/gh-pages/index.yaml';

const ENV_KEYS = [
  'HELM_INDEX_REFRESH_ENABLED',
  'HELM_INDEX_REFRESH_URLS',
  'HELM_INDEX_REFRESH_TOKEN',
  'HELM_INDEX_REFRESH_INTERVAL_MS',
];
const originalEnv = {};
for (const k of ENV_KEYS) originalEnv[k] = process.env[k];

let fetchHelmChartFile;
let saveHelmChartFile;

const setEnv = (obj) => {
  for (const k of ENV_KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(obj)) process.env[k] = v;
};

beforeEach(() => {
  helmChartRefresh.stop();
  vi.restoreAllMocks();
  // The refresh is opt-in and defaults to OFF, so every test that exercises it
  // configures it explicitly — exactly as the SaaS deployment does.
  setEnv({
    HELM_INDEX_REFRESH_ENABLED: 'true',
    HELM_INDEX_REFRESH_URLS: URL_A,
    HELM_INDEX_REFRESH_TOKEN: 'cfg-token',
  });
  fetchHelmChartFile = vi.spyOn(utils, 'fetchHelmChartFile');
  saveHelmChartFile = vi.spyOn(utils, 'saveHelmChartFile').mockImplementation(() => "2026-01-01T00:00:00Z");
  vi.spyOn(configMap, 'readYamlAbsolute').mockReturnValue({ etag: 'W/"cached-etag"' });
});

afterEach(() => helmChartRefresh.stop());

afterAll(() => {
  helmChartRefresh.stop();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (originalEnv[k] === undefined) delete process.env[k];
    else process.env[k] = originalEnv[k];
  }
});

describe('enablement (opt-in, off by default)', () => {
  it('is off when the env var is unset — the on-prem case', () => {
    setEnv({ HELM_INDEX_REFRESH_URLS: URL_A });
    expect(helmChartRefresh.isRefreshEnabled()).toBe(false);
  });

  it('is off for any value other than the exact string "true"', () => {
    for (const v of ['false', 'TRUE', '1', 'yes', '']) {
      setEnv({ HELM_INDEX_REFRESH_ENABLED: v });
      expect(helmChartRefresh.isRefreshEnabled(), `value ${JSON.stringify(v)}`).toBe(false);
    }
  });

  it('makes no outbound request while disabled, even with URLs configured', async () => {
    setEnv({ HELM_INDEX_REFRESH_URLS: URL_A, HELM_INDEX_REFRESH_TOKEN: 'tok' });
    const result = await helmChartRefresh.refreshOnce();
    expect(result).toEqual({ checked: 0, updated: 0, failed: 0 });
    expect(fetchHelmChartFile).not.toHaveBeenCalled();
  });

  it('start() arms no timer while disabled', () => {
    setEnv({ HELM_INDEX_REFRESH_URLS: URL_A });
    helmChartRefresh.start();
    expect(fetchHelmChartFile).not.toHaveBeenCalled();
  });
});

describe('startup logging', () => {
  it('describes what actually happens without a token', () => {
    // A string replacement in an earlier change silently failed and shipped a
    // message describing a token-adoption behaviour that had been deleted -
    // .replace() does not complain when the pattern misses. Operators read this
    // line to decide whether to go looking for a credential, so pin it.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    setEnv({ HELM_INDEX_REFRESH_ENABLED: 'true', HELM_INDEX_REFRESH_URLS: URL_A });

    helmChartRefresh.start();

    const lines = log.mock.calls.map((c) => String(c[0])).join(' ');
    expect(lines).toContain('no HELM_INDEX_REFRESH_TOKEN set');
    expect(lines).toContain('given up');
    // Nothing may promise behaviour that no longer exists.
    expect(lines).not.toMatch(/adopt/i);
    expect(lines).not.toMatch(/through the UI/i);
  });
});

describe('configuration', () => {
  it('polls nothing when no URL is configured', async () => {
    setEnv({ HELM_INDEX_REFRESH_ENABLED: 'true' });
    expect(helmChartRefresh.getRefreshUrls()).toEqual([]);
    expect((await helmChartRefresh.refreshOnce()).checked).toBe(0);
    expect(fetchHelmChartFile).not.toHaveBeenCalled();
  });

  it('accepts several comma-separated URLs and trims them', async () => {
    setEnv({ HELM_INDEX_REFRESH_ENABLED: 'true', HELM_INDEX_REFRESH_URLS: ` ${URL_A} , ${URL_B} ` });
    expect(helmChartRefresh.getRefreshUrls()).toEqual([URL_A, URL_B]);

    fetchHelmChartFile.mockResolvedValue({ status: 304 });
    expect((await helmChartRefresh.refreshOnce()).checked).toBe(2);
  });

  it('drops a configured URL that fails the allowlist, keeping the valid one', async () => {
    // A typo or a pasted-in host must not become an outbound request.
    setEnv({
      HELM_INDEX_REFRESH_ENABLED: 'true',
      HELM_INDEX_REFRESH_URLS: `https://evil.example.com/index.yaml,${URL_A}`,
    });
    expect(helmChartRefresh.getRefreshUrls()).toEqual([URL_A]);
  });

  it('sends the configured token, not one taken from a request', async () => {
    fetchHelmChartFile.mockResolvedValue({ status: 304 });
    await helmChartRefresh.refreshOnce();
    expect(fetchHelmChartFile).toHaveBeenCalledWith(URL_A, 'cfg-token', 'W/"cached-etag"');
  });

  it('falls back to the default interval for a missing or nonsense value', () => {
    setEnv({ HELM_INDEX_REFRESH_ENABLED: 'true' });
    expect(helmChartRefresh.getIntervalMs()).toBe(helmChartRefresh.DEFAULT_INTERVAL_MS);
    setEnv({ HELM_INDEX_REFRESH_ENABLED: 'true', HELM_INDEX_REFRESH_INTERVAL_MS: 'abc' });
    expect(helmChartRefresh.getIntervalMs()).toBe(helmChartRefresh.DEFAULT_INTERVAL_MS);
    setEnv({ HELM_INDEX_REFRESH_ENABLED: 'true', HELM_INDEX_REFRESH_INTERVAL_MS: '-5' });
    expect(helmChartRefresh.getIntervalMs()).toBe(helmChartRefresh.DEFAULT_INTERVAL_MS);
    setEnv({ HELM_INDEX_REFRESH_ENABLED: 'true', HELM_INDEX_REFRESH_INTERVAL_MS: '60000' });
    expect(helmChartRefresh.getIntervalMs()).toBe(60000);
  });
});

describe('refreshOnce', () => {
  it('sends the cached etag so an unchanged index costs only a 304', async () => {
    fetchHelmChartFile.mockResolvedValue({ status: 304 });

    const result = await helmChartRefresh.refreshOnce();

    expect(fetchHelmChartFile).toHaveBeenCalledWith(URL_A, 'cfg-token', 'W/"cached-etag"');
    // A 304 must not rewrite the file: that would churn its mtime and pointlessly
    // invalidate the parsed-YAML cache for content that did not change.
    expect(saveHelmChartFile).not.toHaveBeenCalled();
    expect(result).toEqual({ checked: 1, updated: 0, failed: 0 });
  });

  it('writes the new index when GitHub returns 200', async () => {
    fetchHelmChartFile.mockResolvedValue({
      status: 200,
      data: 'entries: {}\n',
      headers: { etag: 'W/"new-etag"' },
    });

    const result = await helmChartRefresh.refreshOnce();

    // The path must match what /helm-chart-version reads, or the refresh would
    // update a file nobody serves.
    const expectedPath = configMap.downloadFolderPath + "/" + utils.simpleHelmChartUrlToFileName(URL_A);
    expect(saveHelmChartFile).toHaveBeenCalledWith(expectedPath, 'entries: {}\n', 'W/"new-etag"');
    expect(result.updated).toBe(1);
  });

  it('still refreshes when there is no local copy to take an etag from', async () => {
    configMap.readYamlAbsolute.mockReturnValue(null);
    fetchHelmChartFile.mockResolvedValue({ status: 200, data: 'entries: {}\n', headers: {} });

    await helmChartRefresh.refreshOnce();

    expect(fetchHelmChartFile).toHaveBeenCalledWith(URL_A, 'cfg-token', undefined);
    expect(saveHelmChartFile).toHaveBeenCalled();
  });

  it('keeps polling the other URL when one of them fails', async () => {
    setEnv({
      HELM_INDEX_REFRESH_ENABLED: 'true',
      HELM_INDEX_REFRESH_URLS: `${URL_A},${URL_B}`,
      HELM_INDEX_REFRESH_TOKEN: 'cfg-token',
    });
    fetchHelmChartFile
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ status: 304 });

    const result = await helmChartRefresh.refreshOnce();

    expect(result.checked).toBe(2);
    expect(result.failed).toBe(1);
  });
});

describe('failure reporting', () => {
  const httpError = (status) =>
    Object.assign(new Error(`Request failed with status code ${status}`), { response: { status } });

  it('gives up on a 4xx instead of retrying a doomed request every interval', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchHelmChartFile.mockRejectedValue(httpError(404));

    // First pass tries and fails.
    expect((await helmChartRefresh.refreshOnce()).failed).toBe(1);

    // A 4xx is a configuration answer — no token, wrong scope, or wrong URL —
    // and none of those fix themselves on a timer. Every later pass must make
    // no outbound request at all, rather than 404ing forever like #86 did.
    fetchHelmChartFile.mockClear();
    const second = await helmChartRefresh.refreshOnce();
    expect(second).toEqual({ checked: 0, updated: 0, failed: 0 });
    expect(fetchHelmChartFile).not.toHaveBeenCalled();

    const lines = err.mock.calls.filter((c) => String(c[0]).includes('GAVE UP'));
    expect(lines).toHaveLength(1);
    expect(String(lines[0][0])).toContain('HTTP 404');
    // It has to say which knob to turn.
    expect(String(lines[0][0])).toContain('HELM_INDEX_REFRESH_TOKEN');
  });

  it('names the right cause depending on whether a token was configured', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    // No token configured at all.
    setEnv({ HELM_INDEX_REFRESH_ENABLED: 'true', HELM_INDEX_REFRESH_URLS: URL_A });
    fetchHelmChartFile.mockRejectedValue(httpError(404));
    await helmChartRefresh.refreshOnce();
    expect(String(err.mock.calls.at(-1)[0])).toContain('no HELM_INDEX_REFRESH_TOKEN is set');

    // A token is configured but is not accepted - e.g. a GHCR-only PAT.
    helmChartRefresh.stop();
    err.mockClear();
    setEnv({
      HELM_INDEX_REFRESH_ENABLED: 'true',
      HELM_INDEX_REFRESH_URLS: URL_A,
      HELM_INDEX_REFRESH_TOKEN: 'ghcr-only',
    });
    await helmChartRefresh.refreshOnce();
    expect(String(err.mock.calls.at(-1)[0])).toContain('is not accepted for this index');
  });

  it('keeps retrying a transient failure rather than giving up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchHelmChartFile.mockRejectedValue(httpError(503));

    expect((await helmChartRefresh.refreshOnce()).failed).toBe(1);
    // 5xx is weather, not configuration — still polled next interval.
    expect((await helmChartRefresh.refreshOnce()).checked).toBe(1);
  });

  it('reports again when it recovers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    // Must be a transient failure: a 4xx is given up on and never retried, so
    // there would be no recovery to report.
    fetchHelmChartFile.mockRejectedValueOnce(httpError(503));
    await helmChartRefresh.refreshOnce();

    fetchHelmChartFile.mockResolvedValue({ status: 304 });
    await helmChartRefresh.refreshOnce();

    expect(log.mock.calls.some((c) => String(c[0]).includes('recovered'))).toBe(true);
  });

  it('never puts the token in a log line', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    setEnv({
      HELM_INDEX_REFRESH_ENABLED: 'true',
      HELM_INDEX_REFRESH_URLS: URL_A,
      HELM_INDEX_REFRESH_TOKEN: 'super-secret-value',
    });
    fetchHelmChartFile.mockRejectedValue(httpError(401));

    await helmChartRefresh.refreshOnce();

    const all = err.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(all).not.toContain('super-secret-value');
  });
});
