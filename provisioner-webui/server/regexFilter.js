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

'use strict';

/**
 * Safe evaluation of a user-controlled regular expression against a log string.
 *
 * The API exposes a `filterRegex` query parameter that is compiled with
 * `new RegExp(...)` and matched against pod logs. A malicious pattern with
 * nested quantifiers (e.g. `(a+)+$`) can trigger catastrophic backtracking
 * (ReDoS) that, on the shared single-process Control Plane UI, blocks the Node
 * event loop for ALL tenants.
 *
 * This module neutralizes that by running the match inside a `worker_threads`
 * worker with a HARD timeout: if the match does not finish in time, the worker
 * is terminated and the caller gets a TIMEOUT error. The main event loop is
 * never blocked, and — unlike re2 — every JS regex feature (including the
 * lookahead used by the existing `^(?!###).*$` filter) is preserved.
 *
 * Defense-in-depth guards keep the worker approach from becoming its own DoS:
 *   - MAX_PATTERN_LENGTH   — reject absurdly long patterns up front.
 *   - MAX_LOG_CHARS        — bound the text copied into the worker (avoids
 *                            memory amplification on very large logs).
 *   - MAX_CONCURRENT_WORKERS — cap concurrent evaluations so a burst of
 *                            malicious requests cannot spawn unbounded workers
 *                            and starve CPU across tenants.
 */

const { Worker } = require('node:worker_threads');
const path = require('node:path');

// Upper bound on the pattern length — a cheap up-front guard that rejects
// absurdly long patterns before a worker is ever spawned.
const MAX_PATTERN_LENGTH = 1000;
// Upper bound on the log text handed to a worker, measured in JS string length
// (UTF-16 code units — the unit that governs the structured-clone copy cost, not
// UTF-8 bytes). Larger logs are truncated to this many trailing characters (the
// tail is the most relevant part of a log), bounding the copy and match cost.
const MAX_LOG_CHARS = 10 * 1024 * 1024;
// Wall-clock budget for a single match before the worker is terminated.
const DEFAULT_TIMEOUT_MS = 2000;
// Cap on concurrent regex workers. Beyond this, requests are rejected with a
// BUSY error rather than queued, bounding both CPU (running workers) and memory.
const MAX_CONCURRENT_WORKERS = 4;

const WORKER_PATH = path.join(__dirname, 'regexFilterWorker.js');

// Number of regex workers currently running (module-scoped semaphore counter).
let activeWorkers = 0;

/**
 * Error thrown by {@link filterLogByRegex}.
 * @property {'INVALID_PATTERN'|'TIMEOUT'|'BUSY'|'WORKER_ERROR'} code
 *   - INVALID_PATTERN: bad/too-long pattern (client error, safe to echo).
 *   - TIMEOUT: match exceeded the time budget (rejected to prevent ReDoS).
 *   - BUSY: too many concurrent evaluations in flight.
 *   - WORKER_ERROR: the worker failed to load/run (internal error).
 */
class RegexFilterError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'RegexFilterError';
    this.code = code;
  }
}

/**
 * Filter `logText` by `pattern`, returning the matched substrings joined by
 * newlines (empty string when nothing matches).
 *
 * @param {string} logText  The text (pod log) to match against.
 * @param {string} pattern  The user-supplied regular expression source.
 * @param {{flags?: string, timeoutMs?: number}} [options]
 * @returns {Promise<string>}
 * @throws {RegexFilterError} see {@link RegexFilterError} for the codes.
 */
function filterLogByRegex(logText, pattern, options = {}) {
  const { flags = 'gm', timeoutMs = DEFAULT_TIMEOUT_MS } = options;

  // No pattern (undefined/null/empty) means "no filtering requested": resolve to
  // '' as a SENTINEL — the caller falls back to the unfiltered log (the route does
  // `regResult || result`). '' is NOT "the filtered output is empty". A
  // present-but-non-string value (e.g. an array from a duplicated query param) is
  // invalid input, not a no-op.
  if (pattern == null || pattern === '') {
    return Promise.resolve('');
  }
  if (typeof pattern !== 'string') {
    return Promise.reject(new RegexFilterError('filterRegex must be a single string value', 'INVALID_PATTERN'));
  }
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return Promise.reject(
      new RegexFilterError(
        `filterRegex too long: ${pattern.length} chars (max ${MAX_PATTERN_LENGTH})`,
        'INVALID_PATTERN'
      )
    );
  }
  if (activeWorkers >= MAX_CONCURRENT_WORKERS) {
    return Promise.reject(
      new RegexFilterError(
        `too many concurrent filterRegex evaluations (max ${MAX_CONCURRENT_WORKERS})`,
        'BUSY'
      )
    );
  }

  let safeText = typeof logText === 'string' ? logText : String(logText == null ? '' : logText);
  if (safeText.length > MAX_LOG_CHARS) {
    // Keep the tail — the most relevant part of a log — so a huge log cannot
    // amplify memory/copy cost per request. NOTE: for a log larger than
    // MAX_LOG_CHARS this filters the tail only; a pattern that would match solely
    // in the dropped head yields no match, and the route then falls back to
    // returning the full (unfiltered) log. This only affects logs above the cap
    // (tens of MB) — well beyond a normal `tailLines`-bounded view.
    // Log it so the degraded (tail-only; may fall back to unfiltered) behavior
    // is observable instead of silent.
    console.warn(
      `regexFilter: log of ${safeText.length} chars exceeds MAX_LOG_CHARS ` +
      `(${MAX_LOG_CHARS}); filtering the trailing ${MAX_LOG_CHARS} chars only`
    );
    safeText = safeText.slice(safeText.length - MAX_LOG_CHARS);
  }

  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(WORKER_PATH, {
        workerData: { logText: safeText, pattern, flags }
      });
    } catch (err) {
      // Failure to construct/load the worker is an internal error, not a bad
      // pattern — surface it as WORKER_ERROR (mapped to 500) with a generic message.
      reject(new RegexFilterError(err && err.message ? err.message : String(err), 'WORKER_ERROR'));
      return;
    }

    activeWorkers++;
    let settled = false;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeWorkers--;
    };
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeAllListeners();
      // Forcibly stop a still-running (possibly backtracking) worker, and only
      // release the concurrency slot once the worker has actually terminated —
      // otherwise a timed-out worker could keep burning CPU while its slot is
      // already reused, letting more than MAX_CONCURRENT_WORKERS run at once.
      worker.terminate().then(release, release);
      fn(arg);
    };

    const timer = setTimeout(() => {
      finish(
        reject,
        new RegexFilterError(`filterRegex evaluation exceeded ${timeoutMs}ms and was aborted`, 'TIMEOUT')
      );
    }, timeoutMs);
    // Never let the guard timer keep the process alive on its own.
    if (typeof timer.unref === 'function') timer.unref();

    worker.on('message', (msg) => {
      if (msg && msg.error) {
        // A SyntaxError from `new RegExp(...)` inside the worker — a bad pattern.
        finish(reject, new RegexFilterError(msg.error, 'INVALID_PATTERN'));
      } else {
        finish(resolve, msg && typeof msg.result === 'string' ? msg.result : '');
      }
    });
    worker.on('error', (err) => {
      // Runtime worker failure (e.g. the worker file could not be loaded) —
      // internal, not attributable to the user's pattern.
      finish(reject, new RegexFilterError(err && err.message ? err.message : String(err), 'WORKER_ERROR'));
    });
    worker.on('exit', (code) => {
      // Only meaningful if the worker exited before posting a result and before
      // the timeout fired (e.g. it crashed). A clean post-message exit is a no-op
      // because `settled` is already true.
      if (settled) return;
      finish(reject, new RegexFilterError(`regex worker stopped unexpectedly (exit code ${code})`, 'WORKER_ERROR'));
    });
  });
}

module.exports = {
  filterLogByRegex,
  RegexFilterError,
  MAX_PATTERN_LENGTH,
  MAX_LOG_CHARS,
  MAX_CONCURRENT_WORKERS,
  DEFAULT_TIMEOUT_MS
};
