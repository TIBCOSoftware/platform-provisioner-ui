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

// Read-only access to the pipeline reports bucket (PCP-27520).
// The AI failure analyzer (PCP-19160, cicinfra-integration ai-analysis.sh) uploads to
//   reports/<yyyy>/<mm>/<dd>/<pipelineRun>[-<instance>]/ai-analysis/analysis.json
// where the date is the UTC day it ran and <instance> comes from the run's recipe.
// The key is rebuilt here with the analyzer's own rules and read directly: listing a
// "<pipelineRun>-" prefix would also match other runs whose names start with it.
// The feature is off unless REPORTS_S3_BUCKET is set.
//
// Post-install test reports (PCP-27522) sit next to it, written by the deploy pipeline's
// upload-test-reports task (cicinfra-cic2-provisioner-webui recipes/gcp-test-reports.sh):
//   reports/<yyyy>/<mm>/<dd>/<pipelineRun>-<instance>/test-reports/<package>/<runId>.tar.gz
//   reports/<yyyy>/<mm>/<dd>/<pipelineRun>-<instance>/test-reports/<package>/<runId>/...
// where the date is the UTC day of the upload, so it can be any day the run spanned.

const { S3Client, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3');

// analysis.json is a few KB; refuse anything unreasonably large.
const MAX_ANALYSIS_BYTES = 1024 * 1024;
// A run lasts at most ~10h, so it spans at most 2 UTC days; cap the scan anyway.
const MAX_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
// The analyzer's own checks on the two key segments.
const PIPELINE_NAME = /^[A-Za-z0-9._-]{1,200}$/;
const INSTANCE_NAME = /^[A-Za-z0-9._-]{1,100}$/;
// The recipe fields the analyzer takes the instance from, in its order (AWS first).
const INSTANCE_KEYS = [['GUI_AWS_INSTANCE_NAME', 'AWS_INSTANCE_NAME'], ['GUI_GCP_INSTANCE_NAME', 'GCP_INSTANCE_NAME']];
// A slow S3 must fail fast (PCP-27624): the status page waits on these reads, and
// a hung request holds one of the browser's few connections to this host.
// Per attempt, and for all the S3 reads of one findAnalysis (all days, retries
// included). Credential resolution (IRSA) is not under this deadline; the browser's
// own request timeout bounds the wait there.
const S3_CONNECTION_TIMEOUT_MS = 2000;
const S3_REQUEST_TIMEOUT_MS = 4000;
const S3_MAX_ATTEMPTS = 2;
const FIND_TIMEOUT_MS = 8000;

let client = null;

function bucket() {
  return (process.env.REPORTS_S3_BUCKET || '').trim();
}

function region() {
  return (process.env.REPORTS_S3_REGION || '').trim() || 'us-west-2';
}

function isEnabled() {
  return bucket() !== '';
}

/**
 * The S3Client options: region and the timeouts.
 * @returns {object}
 */
function clientOptions() {
  return {
    region: region(),
    maxAttempts: S3_MAX_ATTEMPTS,
    requestHandler: {
      connectionTimeout: S3_CONNECTION_TIMEOUT_MS,
      requestTimeout: S3_REQUEST_TIMEOUT_MS,
      // Without it the handler only logs a warning when requestTimeout is exceeded.
      throwOnRequestTimeout: true,
    },
  };
}

function getClient() {
  if (!client) {
    // Credentials come from the default provider chain (IRSA web identity in the cluster).
    client = new S3Client(clientOptions());
  }
  return client;
}

/**
 * The instance segment of the report key, derived from the run's recipe exactly as
 * the analyzer does: meta.guiEnv, GUI_ key before the plain key, AWS before GCP,
 * scalar values only, never a value containing "$" (an unexpanded expression),
 * and only when the result is a safe key segment. "" when there is none.
 * @param {object|null} recipe the run's input recipe
 * @returns {string}
 */
function instanceName(recipe) {
  const env = recipe?.meta?.guiEnv;
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    return '';
  }
  const literal = (key) => {
    const v = env[key];
    if (!['string', 'number', 'boolean'].includes(typeof v)) {
      return null;
    }
    // eslint-disable-next-line no-control-regex
    const s = String(v).replace(/[\u0000-\u001f\u007f]/g, '');
    return s !== '' && !s.includes('$') ? s : null;
  };
  for (const [guiKey, plainKey] of INSTANCE_KEYS) {
    const value = literal(guiKey) ?? literal(plainKey);
    if (value !== null) {
      return INSTANCE_NAME.test(value) ? value : '';
    }
  }
  return '';
}

/**
 * The UTC days ("yyyy/mm/dd") a run spanned, newest first.
 * @param {string} startTime ISO timestamp
 * @param {string} [endTime] ISO timestamp; defaults to startTime
 * @returns {string[]}
 */
function runDays(startTime, endTime) {
  const start = Date.parse(startTime);
  const end = Date.parse(endTime || startTime);
  if (Number.isNaN(start) || Number.isNaN(end)) {
    return [];
  }
  const dayOf = (ms) => Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), new Date(ms).getUTCDate());
  const pad2 = (n) => String(n).padStart(2, '0');
  const days = [];
  for (let day = dayOf(Math.max(start, end)); day >= dayOf(start) && days.length < MAX_DAYS; day -= DAY_MS) {
    const d = new Date(day);
    days.push(`${d.getUTCFullYear()}/${pad2(d.getUTCMonth() + 1)}/${pad2(d.getUTCDate())}`);
  }
  return days;
}

/**
 * The exact keys the analyzer may have written for a run, newest day first.
 * @returns {string[]} empty when the run name is not a valid key segment
 */
function analysisKeys(runName, instance, startTime, endTime) {
  if (!PIPELINE_NAME.test(runName || '')) {
    return [];
  }
  const dir = instance ? `${runName}-${instance}` : runName;
  return runDays(startTime, endTime).map((day) => `reports/${day}/${dir}/ai-analysis/analysis.json`);
}

const isMissing = (e) => e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404;

/**
 * Read a run's analysis.json.
 * @returns {Promise<{key: string, analysis: object}|null>} null when there is none
 * @throws when S3 is not reachable or the object is not valid JSON
 */
async function findAnalysis(runName, instance, startTime, endTime) {
  const s3 = deps.getClient();
  const abortSignal = AbortSignal.timeout(deps.findTimeoutMs);
  for (const key of analysisKeys(runName, instance, startTime, endTime)) {
    let object;
    try {
      object = await s3.send(new GetObjectCommand({ Bucket: bucket(), Key: key }), { abortSignal });
    } catch (e) {
      if (isMissing(e)) {
        continue;
      }
      throw e;
    }
    if (object.ContentLength > MAX_ANALYSIS_BYTES) {
      throw new Error(`analysis.json is too large (${object.ContentLength} bytes)`);
    }
    const text = await object.Body.transformToString();
    // ContentLength may be absent; check what was actually read too.
    if (text.length > MAX_ANALYSIS_BYTES) {
      throw new Error(`analysis.json is too large (${text.length} characters)`);
    }
    return { key, analysis: JSON.parse(text) };
  }
  return null;
}

// A package or run id of a test report: what the upload task accepts (its safe_id).
const TEST_REPORT_ID = /^[A-Za-z0-9_.-]{1,128}$/;
const isTestReportId = (s) => typeof s === 'string' && TEST_REPORT_ID.test(s) && s !== '.' && s !== '..';
// A run of a few packages; cap the listing anyway.
const MAX_LISTED = 200;

/**
 * The test-reports/ prefixes a run may have written to, newest day first.
 * @returns {string[]} empty when the run name is not a valid key segment
 */
function testReportPrefixes(runName, instance, startTime, endTime) {
  if (!PIPELINE_NAME.test(runName || '')) {
    return [];
  }
  const dir = instance ? `${runName}-${instance}` : runName;
  return runDays(startTime, endTime).map((day) => `reports/${day}/${dir}/test-reports/`);
}

/** The names of the "directories" right under a prefix (CommonPrefixes, without the prefix and "/"). */
async function listDirs(prefix) {
  const s3 = deps.getClient();
  const names = [];
  let token;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket(), Prefix: prefix, Delimiter: '/', ContinuationToken: token }));
    for (const p of page.CommonPrefixes || []) {
      names.push(p.Prefix.slice(prefix.length).replace(/\/$/, ''));
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token && names.length < MAX_LISTED);
  return names.slice(0, MAX_LISTED);
}

/**
 * The test reports a run uploaded: one entry per package and run id, the newest day first
 * when the same run appears twice.
 * @returns {Promise<{package: string, runId: string, base: string}[]>} base = the run's key prefix
 * @throws when S3 is not reachable
 */
async function listTestReports(runName, instance, startTime, endTime) {
  const seen = new Set();
  const found = [];
  for (const prefix of testReportPrefixes(runName, instance, startTime, endTime)) {
    for (const pkg of (await listDirs(prefix)).filter(isTestReportId)) {
      for (const runId of (await listDirs(`${prefix}${pkg}/`)).filter(isTestReportId)) {
        if (!seen.has(`${pkg}/${runId}`)) {
          seen.add(`${pkg}/${runId}`);
          found.push({ package: pkg, runId, base: `${prefix}${pkg}/${runId}` });
          // The cap is on the whole result: each entry costs the caller a few S3 reads.
          if (found.length >= MAX_LISTED) {
            return found;
          }
        }
      }
    }
  }
  return found;
}

/** Whether an object exists. @throws when S3 is not reachable */
async function objectExists(key) {
  try {
    await deps.getClient().send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
    return true;
  } catch (e) {
    if (isMissing(e) || e?.name === 'NotFound') {
      return false;
    }
    throw e;
  }
}

/**
 * A small JSON object, or null when it is missing.
 * @throws when S3 is not reachable, the object is larger than maxBytes or not valid JSON
 */
async function readJson(key, maxBytes) {
  let object;
  try {
    object = await deps.getClient().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
  } catch (e) {
    if (isMissing(e)) {
      return null;
    }
    throw e;
  }
  if (object.ContentLength > maxBytes) {
    // Not read: release the connection rather than leave it to the socket timeout.
    object.Body?.destroy?.();
    throw new Error(`${key} is too large (${object.ContentLength} bytes)`);
  }
  const text = await object.Body.transformToString();
  if (text.length > maxBytes) {
    throw new Error(`${key} is too large (${text.length} characters)`);
  }
  return JSON.parse(text);
}

/**
 * An object for streaming, or null when it is missing. `range` is an HTTP Range header value.
 * @throws with statusCode 416 when the range is outside the object
 * @returns {Promise<{Body: import('stream').Readable, ContentLength?: number, ContentRange?: string, ContentType?: string}|null>}
 */
async function getObject(key, range) {
  try {
    return await deps.getClient().send(new GetObjectCommand({ Bucket: bucket(), Key: key, ...(range ? { Range: range } : {}) }));
  } catch (e) {
    if (isMissing(e)) {
      return null;
    }
    if (e?.name === 'InvalidRange' || e?.$metadata?.httpStatusCode === 416) {
      throw Object.assign(new Error('Range Not Satisfiable'), { statusCode: 416 });
    }
    throw e;
  }
}

// Test seam: overwrite _deps.getClient to inject a stub S3 client, _deps.findTimeoutMs to shorten the deadline.
const deps = { getClient, findTimeoutMs: FIND_TIMEOUT_MS };

module.exports = {
  isEnabled,
  instanceName,
  runDays,
  analysisKeys,
  findAnalysis,
  clientOptions,
  isTestReportId,
  testReportPrefixes,
  listTestReports,
  objectExists,
  readJson,
  getObject,
  _deps: deps,
};
