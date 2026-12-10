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

const configMap = require('./configmap');
const utils = require('./utils');

// Background refresh of the downloaded Helm repo index.
//
// Why this exists: /helm-chart-version only downloads the index when the local
// copy is MISSING, so once a pod has fetched it the chart version list is
// frozen at whatever tp-helm-charts published that day. It only moved if
// somebody noticed and clicked "Reload file", or the pod restarted and lost
// /tmp. New chart builds land continuously, so the list went stale silently.
//
// Refreshing on the request path is not the answer: the index is ~15 MB, so
// that would put a GitHub round trip in front of a user action. Instead this
// polls in the background with a conditional request. GitHub answers an
// unchanged file with 304 and no body, which is cheap; only a real change costs
// a download, and that rewrites the file so configmap's mtime-keyed cache
// invalidates itself and the next request serves the new content. One poll
// serves every user of the replica — nobody has to click anything.
//
// WHICH INDEXES GET POLLED IS DECLARED, NEVER DISCOVERED. The URL list and the
// interval come from configuration alone, so an operator can tell exactly what
// this process will reach out to by reading the deployment — the property that
// matters for an air-gapped or egress-restricted install. It is also why the
// feature is off unless switched on: see isRefreshEnabled.
//
// The credential is configuration too: HELM_INDEX_REFRESH_TOKEN. On SaaS this
// reuses the GITHUB_TOKEN that already exists in the CIC2-secrets AWS secret and
// that ArgoCD uses to clone the private gitops repo — verified to also read the
// tp-helm-charts index — so nothing new has to be minted or rotated.
//
// With several replicas each polls independently. That is deliberate — the
// index lives in the pod's own /tmp (emptyDir), so there is nothing to share
// and no coordination to get wrong, and every replica stays fresh regardless of
// which one a user is routed to. An unchanged index costs one 304 per replica
// per interval.

const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Whether the background refresh may run at all. OFF unless switched on
 * deliberately with HELM_INDEX_REFRESH_ENABLED=true.
 *
 * Polling GitHub on a timer only makes sense for the SaaS provisioner, which
 * follows a continuously-moving tp-helm-charts index. An ON-PREM install must
 * never reach out on its own: those environments are routinely air-gapped or
 * egress-restricted, so a poll produces nothing but failed outbound connections
 * and security noise.
 *
 * Defaulting to off (rather than inferring it from ON_PREM_MODE) means any
 * deployment that has not explicitly considered this — including a future one
 * nobody remembers to configure — stays quiet. The SaaS chart opts in.
 *
 * Config is read at call time, not captured at import, so it stays testable.
 * @returns {boolean}
 */
const isRefreshEnabled = function() {
  return process.env.HELM_INDEX_REFRESH_ENABLED === 'true';
};

/**
 * The index URLs to keep fresh. Comma-separated; usually just one.
 * Each is validated against the same allowlist the request path uses, so a
 * typo or a pasted-in host cannot turn this into an outbound request to
 * somewhere unintended.
 * @returns {string[]}
 */
const getRefreshUrls = function() {
  return (process.env.HELM_INDEX_REFRESH_URLS || '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean)
    .filter((u) => {
      if (utils.isAllowedHelmChartUrl(u)) {
        return true;
      }
      console.error(`Helm index refresh: ignoring disallowed URL ${u} ` +
        `(only https github.com / raw.githubusercontent.com URLs are accepted)`);
      return false;
    });
};

/**
 * Credential for the poll. Optional: a public index needs none, and a private
 * one answers 404 without it (see the give-up path below).
 *
 * On the SaaS install this is wired to the GITHUB_TOKEN that already lives in
 * the CIC2-secrets AWS secret - the one ArgoCD uses to clone the private gitops
 * repo, verified to also read the tp-helm-charts index - so no second
 * credential has to be minted or rotated for this feature.
 * @returns {string}
 */
const getRefreshToken = function() {
  return process.env.HELM_INDEX_REFRESH_TOKEN || '';
};

/** @returns {number} */
const getIntervalMs = function() {
  const raw = Number(process.env.HELM_INDEX_REFRESH_INTERVAL_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_INTERVAL_MS;
};

// url -> last outcome ('ok' | 'fail'), so a persistent failure is reported when
// it starts and when it clears, instead of once per interval forever.
const lastOutcome = new Map();
// URLs given up on for the life of this process. A 4xx is a configuration
// answer, not a transient one: the index is private and HELM_INDEX_REFRESH_TOKEN
// is missing or lacks `repo` scope, or the URL is wrong. Retrying on a timer
// cannot fix any of those, so we stop rather than emit a failing outbound
// request every interval forever. Both fixes are env changes, which take a
// restart anyway — and a restart clears this.
const givenUp = new Set();
let timer = null;

const report = function(url, outcome, message) {
  if (lastOutcome.get(url) === outcome) {
    return;
  }
  lastOutcome.set(url, outcome);
  if (outcome === 'fail') {
    console.error(message);
  } else {
    console.log(message);
  }
};

/**
 * Run one refresh pass over every configured URL. Exported so it can be tested
 * directly rather than only through the timer.
 * @returns {Promise<{checked: number, updated: number, failed: number}>}
 */
const refreshOnce = async function() {
  let checked = 0;
  let updated = 0;
  let failed = 0;
  if (!isRefreshEnabled()) {
    return { checked, updated, failed };
  }
  const token = getRefreshToken();
  for (const helmChartUrl of getRefreshUrls()) {
    if (givenUp.has(helmChartUrl)) {
      continue;
    }
    checked++;
    // Derive the same local path the request path uses, so a refreshed file is
    // the one /helm-chart-version will read.
    const filePath = configMap.downloadFolderPath + "/" + utils.simpleHelmChartUrlToFileName(helmChartUrl);
    try {
      // Reading through configmap keeps this on the shared parsed-YAML cache,
      // so a no-op pass costs one stat() rather than re-parsing ~15 MB just to
      // recover an etag.
      const local = configMap.readYamlAbsolute(filePath);
      const response = await utils.fetchHelmChartFile(helmChartUrl, token, local?.etag);
      if (response && response.status === 200 && response.data) {
        utils.saveHelmChartFile(filePath, response.data, response.headers?.etag);
        updated++;
        console.log(`Helm index refreshed from ${helmChartUrl}`);
      }
      // 304 means unchanged — nothing to do, and deliberately not logged so a
      // quiet poll stays quiet.
      report(helmChartUrl, 'ok', `Helm index refresh recovered for ${helmChartUrl}`);
    } catch (e) {
      failed++;
      const status = e.response?.status;
      if (status >= 400 && status < 500) {
        // Configuration, not weather: the token is missing, lacks `repo` /
        // `contents:read`, or the URL is wrong. None of those fix themselves on
        // a timer, and every fix is an env change that needs a restart anyway.
        givenUp.add(helmChartUrl);
        const why = token
          ? 'the configured HELM_INDEX_REFRESH_TOKEN is not accepted for this index (it needs `repo` / `contents:read`; a token that can only pull GHCR packages returns 404 here)'
          : 'no HELM_INDEX_REFRESH_TOKEN is set and this index is not publicly readable';
        // Never log the token itself.
        console.error(`Helm index refresh GAVE UP on ${helmChartUrl}: HTTP ${status} — ${why}. ` +
          `No further attempts until this pod restarts.`);
      } else {
        // Transient (network, 5xx): keep trying, and report only on a change of
        // state so a long outage does not repeat every interval.
        report(helmChartUrl, 'fail',
          `Helm index refresh failing for ${helmChartUrl}: ${status ? `HTTP ${status}` : e.message}`);
      }
    }
  }
  return { checked, updated, failed };
};

/**
 * Start the background poll. Safe to call more than once.
 */
const start = function() {
  if (!isRefreshEnabled()) {
    // Say so once at boot, so an operator can tell "deliberately off" from
    // "silently broken" without reading the source.
    console.log("Helm index background refresh is disabled " +
      "(set HELM_INDEX_REFRESH_ENABLED=true to enable; it stays off on-prem).");
    return;
  }
  const urls = getRefreshUrls();
  if (urls.length === 0) {
    console.error("Helm index background refresh is enabled but HELM_INDEX_REFRESH_URLS is empty " +
      "— nothing will be refreshed.");
    return;
  }
  if (!getRefreshToken()) {
    console.log("Helm index background refresh: no HELM_INDEX_REFRESH_TOKEN set. A public index " +
      "works as-is; a private one will answer 404 on the first attempt and then be given up " +
      "on until this pod restarts.");
  }
  if (timer) {
    return;
  }
  const intervalMs = getIntervalMs();
  timer = setInterval(() => {
    refreshOnce().catch((e) => console.error("Helm index refresh pass failed: " + e.message));
  }, intervalMs);
  // Do not hold the process open just for this poll.
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  console.log(`Helm index background refresh every ${intervalMs} ms for: ${urls.join(', ')}`);
};

/**
 * Stop the background poll and forget reported state. Used by tests.
 */
const stop = function() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  lastOutcome.clear();
  givenUp.clear();
};

module.exports = {
  refreshOnce: refreshOnce,
  start: start,
  stop: stop,
  isRefreshEnabled: isRefreshEnabled,
  getRefreshUrls: getRefreshUrls,
  getIntervalMs: getIntervalMs,
  DEFAULT_INTERVAL_MS: DEFAULT_INTERVAL_MS,
};
