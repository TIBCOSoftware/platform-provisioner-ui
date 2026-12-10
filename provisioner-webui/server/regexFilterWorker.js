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
 * Worker thread that evaluates a user-supplied regular expression against a
 * log string. It runs in its own thread so that a pathological pattern (one
 * that triggers catastrophic backtracking / ReDoS) blocks THIS worker instead
 * of the shared main event loop. The parent (regexFilter.js) enforces a hard
 * timeout and terminates this worker if the match does not complete in time.
 *
 * Only a RegExp *construction* error is reported back as `{ error }` (the parent
 * maps that to INVALID_PATTERN). Any unexpected *runtime* error is left to
 * propagate and crash the worker, so the parent maps it to WORKER_ERROR rather
 * than mislabeling it as a bad pattern. Match count and output size are capped so
 * a broadly-matching global pattern (e.g. `.`) over a large log cannot allocate an
 * unbounded array / string and OOM the worker.
 */

const { parentPort, workerData } = require('node:worker_threads');

// Bound the result so a global pattern matching (nearly) every character cannot
// build an unbounded matches array / output string.
const MAX_MATCHES = 100000;
const MAX_OUTPUT_CHARS = 5 * 1024 * 1024;

const { logText, pattern, flags } = workerData;

// Compile the pattern. A SyntaxError here is a bad pattern → INVALID_PATTERN.
let re = null;
try {
  re = new RegExp(pattern, flags);
} catch (err) {
  parentPort.postMessage({ error: err && err.message ? err.message : String(err) });
}

if (re) {
  // NOTE: matching runs OUTSIDE the try above on purpose — an unexpected runtime
  // error propagates and crashes the worker, which the parent surfaces as
  // WORKER_ERROR (a 500), never as INVALID_PATTERN (a 400 echoed to the client).
  const text = String(logText);
  const parts = [];
  let outChars = 0;

  if (re.global) {
    let count = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const s = m[0];
      parts.push(s);
      outChars += s.length + 1; // +1 for the joining newline
      count++;
      if (count >= MAX_MATCHES || outChars >= MAX_OUTPUT_CHARS) break;
      // Advance past a zero-width match to avoid an infinite loop.
      if (m.index === re.lastIndex) {
        re.lastIndex++;
      }
    }
  } else {
    const m = text.match(re);
    if (m && typeof m[0] === 'string') {
      parts.push(m[0]);
    }
  }

  parentPort.postMessage({ result: parts.join('\n') });
}
