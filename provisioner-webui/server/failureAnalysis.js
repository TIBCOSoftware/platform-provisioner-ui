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

// Failure analysis of a finished PipelineRun for the status page (PCP-27520).
//
// Source: the analyzer's analysis.json (schemaVersion 1.6, PCP-19160) in the
// reports bucket. Only the fields the UI renders are passed on, type-checked
// and length-capped, so a newer analyzer version cannot break the page.
// When there is no analysis, the last ERROR lines of the failed step's log are
// returned instead. Evidence lines cite the analyzer's own pipeline.log (other
// line numbers, redacted text), so each one is located in the pod log by text.

const reportsS3 = require('./reportsS3');
const k8s = require('./k8s');

const CATEGORIES = ['configuration', 'capacity', 'infrastructure', 'network', 'image', 'timeout', 'automation-ui', 'product-bug', 'unknown'];
const SEVERITIES = ['low', 'medium', 'high', 'critical'];
const BANDS = ['high', 'medium', 'low', 'invalid'];

const MAX_TEXT = 2000;
const MAX_ITEMS = 20;
const ERROR_LINES = 20;
const CONTEXT_LINES = 3;
// How much of the step log is scanned for evidence and ERROR lines.
const LOG_TAIL_LINES = 20000;
const CACHE_SIZE = 200;
// "No analysis" is final once a run has finished (the analyzer uploads before its
// step exits), but is re-checked after a while in case an upload was late.
const NONE_TTL_MS = 10 * 60 * 1000;
// Redaction placeholders the analyzer writes in place of secrets, e.g. ***EMAIL***.
const REDACTION = /\*{3}[A-Z0-9_]*\*{3}/g;
// Evidence matching bounds: placeholders per cited line, and how much of each log
// line is searched (cited lines are short; log lines can be huge).
const MAX_EVIDENCE_PARTS = 16;
const MAX_SCAN_CHARS = 8192;
// "run.sh error" is the generic-runner's final failure marker.
const ERROR_LINE = /\[ERROR\]|\bERROR\b|\berror:|\bfatal:|^run\.sh error/;
// A line the runner tagged INFO / WARNING is not an error even when its text
// mentions one (e.g. the "input recipe" dump, which contains the scripts).
const NON_ERROR_TAG = /^### \[[^\]]*\]\[(INFO|WARNING)\]:/;

const str = (v, max = MAX_TEXT) => (typeof v === 'string' && v.trim() !== '' ? v.slice(0, max) : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const oneOf = (v, list) => (list.includes(v) ? v : undefined);
const strList = (v) => (Array.isArray(v) ? v.map((s) => str(s)).filter(Boolean).slice(0, MAX_ITEMS) : []);

function dropUndefined(obj) {
  Object.keys(obj).forEach((k) => obj[k] === undefined && delete obj[k]);
  return obj;
}

/**
 * Keep only the analysis.json fields the UI renders.
 * @param {object} raw parsed analysis.json
 * @returns {object}
 */
function sanitizeAnalysis(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const evidence = (Array.isArray(a.evidence) ? a.evidence : []).slice(0, MAX_ITEMS).map((e) =>
    dropUndefined({
      file: str(e?.file, 200),
      line: num(e?.line),
      text: str(e?.text),
      why: str(e?.why),
      verified: bool(e?.verified),
    })
  );
  const causeEvidence = Number.isInteger(a.causeEvidence) && a.causeEvidence >= 0 && a.causeEvidence < evidence.length ? a.causeEvidence : null;
  return dropUndefined({
    schemaVersion: str(a.schemaVersion, 20),
    complete: bool(a.complete),
    category: oneOf(a.category, CATEGORIES) || 'unknown',
    severity: oneOf(a.severity, SEVERITIES),
    error: str(a.error),
    rootCause: str(a.rootCause),
    evidence,
    causeEvidence,
    transient: bool(a.transient),
    recommendations: strList(a.recommendations),
    notInLog: strList(a.notInLog),
    confidence: num(a.confidence),
    confidenceBand: oneOf(a.confidenceBand, BANDS),
    bandReasons: strList(a.bandReasons),
    model: str(a.model, 100),
    // An object {version, runbookSha, ...} today; accept a plain string as well.
    analyzerVersion: str(typeof a.analyzerVersion === 'string' ? a.analyzerVersion : a.analyzerVersion?.version, 50),
  });
}

/**
 * First sentence of a root cause, for the row tooltip.
 * @param {string} text
 * @returns {string}
 */
function firstSentence(text) {
  if (!text) {
    return '';
  }
  const match = text.match(/^.*?[.!?](\s|$)/s);
  return (match ? match[0] : text).trim().slice(0, 300);
}

/**
 * Build a matcher for one evidence text: the literal parts must appear in order,
 * and each redaction placeholder stands for at least one character, ignoring
 * surrounding whitespace. Plain string search, no regex built from the text, so
 * a hostile analysis cannot make matching expensive (linear in the line length).
 * @param {string} text
 * @returns {((line: string) => boolean)|null} null when the text is unusable
 */
function evidenceMatcher(text) {
  const parts = (text || '').trim().split(REDACTION);
  if (parts.join('').trim().length < 8 || parts.length > MAX_EVIDENCE_PARTS) {
    // Too little literal text to locate the line reliably, or too many placeholders.
    return null;
  }
  return (line) => {
    const scan = line.length > MAX_SCAN_CHARS ? line.slice(0, MAX_SCAN_CHARS) : line;
    let from = 0;
    for (let i = 0; i < parts.length; i++) {
      // After a placeholder, at least one character must come first.
      const at = i === 0 ? from : from + 1;
      const index = parts[i] === '' ? (at <= scan.length ? at : -1) : scan.indexOf(parts[i], at);
      if (index === -1) {
        return false;
      }
      from = index + parts[i].length;
    }
    return true;
  };
}

/**
 * Locate each evidence line in the pod log and attach the raw line plus a few
 * lines of context. The last match wins (the analyzer explains the failure near
 * the end of the run; the UI's log jump uses the same rule). Evidence that
 * cannot be found keeps only its own text.
 * @param {Array<object>} evidence sanitized evidence
 * @param {string[]} lines pod log lines
 * @returns {Array<object>}
 */
function locateEvidence(evidence, lines) {
  return evidence.map((e) => {
    const matches = evidenceMatcher(e.text);
    if (!matches || lines.length === 0) {
      return e;
    }
    const index = lines.findLastIndex(matches);
    if (index === -1) {
      return e;
    }
    const start = Math.max(0, index - CONTEXT_LINES);
    return dropUndefined({
      ...e,
      // The UI looks this exact line up in the log to jump to it, so it is sent
      // whole or not at all (a huge line just gets no "show in log").
      logLine: lines[index].length <= MAX_TEXT ? lines[index] : undefined,
      context: {
        start: start + 1,
        line: index + 1,
        lines: lines.slice(start, index + CONTEXT_LINES + 1).map((l) => l.slice(0, MAX_TEXT)),
      },
    });
  });
}

/**
 * The last ERROR-looking lines of a log.
 * @param {string[]} lines
 * @returns {string[]}
 */
function extractErrorLines(lines) {
  return errorLines(lines).slice(-ERROR_LINES).map((l) => l.slice(0, MAX_TEXT));
}

const errorLines = (lines) => lines.filter((l) => ERROR_LINE.test(l) && !NON_ERROR_TAG.test(l));

/**
 * The whole last ERROR line, as the fallback's "show in log" target; undefined
 * when it is too long to send whole (the UI matches whole lines only).
 * @param {string[]} lines
 * @returns {string|undefined}
 */
function errorJumpLine(lines) {
  const last = errorLines(lines).pop();
  return last !== undefined && last.length <= MAX_TEXT ? last : undefined;
}

const isFailed = (status) => status?.conditions?.[0]?.status === 'False';

/**
 * The failed task's pod and step container, for log lookups and the UI's
 * "show in log" link. Prefers the first failed task (by start time) that is not
 * a finally/notification task, and its first step that exited non-zero.
 * @param {object} run PipelineRun
 * @returns {Promise<{taskRun: string, pod: string, container: string}|null>}
 */
async function findFailedStep(run) {
  const finallyNames = new Set((run.status?.pipelineSpec?.finally || []).map((t) => t.name));
  const refs = (run.status?.childReferences || []).filter((c) => c.kind === 'TaskRun' && !finallyNames.has(c.pipelineTaskName));
  const taskRuns = await Promise.all(refs.map((ref) => deps.k8s.getTaskRun({}, { taskRunId: ref.name }).catch(() => null)));
  const failed = taskRuns
    .filter((t) => t && isFailed(t.status) && t.status.podName)
    .sort((a, b) => new Date(a.status.startTime || 0) - new Date(b.status.startTime || 0))[0];
  if (!failed) {
    return null;
  }
  const steps = failed.status.steps || [];
  const step = steps.find((s) => s.terminated && s.terminated.exitCode !== 0) || steps[0];
  if (!step?.container) {
    return null;
  }
  return { taskRun: failed.metadata?.name, pod: failed.status.podName, container: step.container };
}

/**
 * The failed step's log lines; ok is false when the log could not be read
 * (the pod may have been cleaned up; the analysis itself still renders).
 */
async function readLogLines(step) {
  if (!step) {
    return { lines: [], ok: true };
  }
  try {
    const log = await deps.k8s.getContainerLog({ pod: step.pod, container: step.container }, false, LOG_TAIL_LINES);
    return { lines: typeof log === 'string' ? log.split(/\r?\n/) : [], ok: true };
  } catch (e) {
    return { lines: [], ok: false };
  }
}

// Results of finished runs are cached by run uid (a run name can be reused after a
// delete), bounded, oldest out; an entry may carry an expiry.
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

const runKey = (run) => run.metadata?.uid || run.metadata?.name;

/**
 * Look up the analysis in S3.
 * @returns {Promise<{state: 'ready'|'none'|'disabled'|'error', key?: string, analysis?: object, message?: string}>}
 */
async function lookupAnalysis(run) {
  if (!deps.reportsS3.isEnabled()) {
    return { state: 'disabled' };
  }
  const name = run.metadata?.name;
  const cacheKey = `s3:${runKey(run)}`;
  const hit = cached(cacheKey);
  if (hit) {
    return hit;
  }
  try {
    // The report key embeds the instance name from the run's recipe (analyzer rules).
    // A failed recipe read is an error (retried), not "no instance": guessing the
    // key would look in the wrong place and cache the miss.
    const recipe = await deps.k8s.getPipelineRunRecipe(name);
    const instance = deps.reportsS3.instanceName(recipe);
    const found = await deps.reportsS3.findAnalysis(name, instance, run.status?.startTime, run.status?.completionTime);
    // Only definite answers are cached; a transient S3 error is retried next time.
    return found
      ? remember(cacheKey, { state: 'ready', key: found.key, analysis: sanitizeAnalysis(found.analysis) })
      : remember(cacheKey, { state: 'none' }, NONE_TTL_MS);
  } catch (e) {
    console.error(`[failureAnalysis] S3 lookup failed for ${name}: ${e.message}`);
    return { state: 'error', message: 'The failure analysis could not be read.' };
  }
}

/**
 * Short form for the status-page row: category tag + first root-cause sentence.
 * @param {object} run a finished, failed PipelineRun (already authorized)
 */
async function getAnalysisSummary(run) {
  const found = await lookupAnalysis(run);
  if (found.state !== 'ready') {
    return { state: found.state };
  }
  const a = found.analysis;
  return dropUndefined({
    state: 'ready',
    category: a.category,
    transient: a.transient,
    confidenceBand: a.confidenceBand,
    summary: firstSentence(a.rootCause || a.error),
  });
}

/**
 * Full form for the dialog: the analysis with evidence located in the log, or
 * the last ERROR lines when there is no analysis.
 * @param {object} run a finished, failed PipelineRun (already authorized)
 */
async function getFailureAnalysis(run) {
  const cacheKey = `full:${runKey(run)}`;
  const hit = cached(cacheKey);
  if (hit) {
    return hit;
  }
  const found = await lookupAnalysis(run);
  const step = await findFailedStep(run).catch(() => null);
  const { lines, ok } = await readLogLines(step);
  const result = { state: found.state, step };
  if (found.state === 'ready') {
    result.analysis = { ...found.analysis, evidence: locateEvidence(found.analysis.evidence, lines) };
  } else {
    if (found.message) {
      result.message = found.message;
    }
    result.errorLines = extractErrorLines(lines);
    const jumpLine = errorJumpLine(lines);
    if (jumpLine !== undefined) {
      result.errorJumpLine = jumpLine;
    }
  }
  // Not cached when something may still succeed on a retry: S3 or the log
  // failed, or the failed step could not be resolved (a TaskRun read can fail
  // transiently, and findFailedStep cannot tell that from "no failed task").
  if (found.state === 'error' || !ok || !step) {
    return result;
  }
  return remember(cacheKey, result, found.state === 'none' ? NONE_TTL_MS : 0);
}

// Test seam: overwrite _deps.k8s / _deps.reportsS3 to inject stubs.
const deps = { k8s, reportsS3 };

module.exports = {
  sanitizeAnalysis,
  firstSentence,
  evidenceMatcher,
  locateEvidence,
  extractErrorLines,
  errorJumpLine,
  findFailedStep,
  getAnalysisSummary,
  getFailureAnalysis,
  isFailed,
  _deps: deps,
  _cache: cache,
};
