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

import { describe, it, expect } from 'vitest';

const { filterLogByRegex, RegexFilterError, MAX_PATTERN_LENGTH, MAX_CONCURRENT_WORKERS } = await import(
  './regexFilter.js'
);

const SAMPLE_LOG = ['line one', 'error: boom', 'line three'].join('\n');

describe('filterLogByRegex — functional behavior', () => {
  it('returns matched lines joined by newline', async () => {
    const result = await filterLogByRegex(SAMPLE_LOG, '^error.*$', { flags: 'gm' });
    expect(result).toBe('error: boom');
  });

  it('returns empty string when nothing matches', async () => {
    const result = await filterLogByRegex(SAMPLE_LOG, '^nope.*$', { flags: 'gm' });
    expect(result).toBe('');
  });

  it('returns empty string for an empty/undefined pattern (no filtering)', async () => {
    expect(await filterLogByRegex(SAMPLE_LOG, '')).toBe('');
    expect(await filterLogByRegex(SAMPLE_LOG, undefined)).toBe('');
  });

  it('bounds the output of a broadly-matching global pattern (no OOM/hang)', async () => {
    // A pattern matching (nearly) every character over a large log must not build
    // an unbounded matches array; the worker caps the number of matches.
    const big = 'a'.repeat(100050);
    const result = await filterLogByRegex(big, 'a', { flags: 'gm' });
    const lines = result.length === 0 ? 0 : result.split('\n').length;
    expect(lines).toBeLessThanOrEqual(100000);
    expect(lines).toBeGreaterThan(0);
  });

  // Regression for PDP-2079: the existing filter uses a negative lookahead.
  // re2 would break this, so the fix must keep full JS regex semantics.
  it('preserves lookahead assertions (^(?!###).*$)', async () => {
    const log = ['###header', 'keep me', '###footer', 'keep two'].join('\n');
    const result = await filterLogByRegex(log, '^(?!###).*$', { flags: 'gm' });
    expect(result).toBe('keep me\nkeep two');
  });
});

describe('filterLogByRegex — invalid input rejection', () => {
  it('rejects a syntactically invalid pattern with INVALID_PATTERN', async () => {
    await expect(filterLogByRegex(SAMPLE_LOG, '(', { flags: 'gm' })).rejects.toMatchObject({
      name: 'RegexFilterError',
      code: 'INVALID_PATTERN'
    });
  });

  it('rejects a non-string pattern (e.g. array from a duplicated query param) with INVALID_PATTERN', async () => {
    await expect(filterLogByRegex(SAMPLE_LOG, ['^a', '^b'])).rejects.toMatchObject({
      name: 'RegexFilterError',
      code: 'INVALID_PATTERN'
    });
  });

  it('rejects an over-long pattern with INVALID_PATTERN (before spawning a worker)', async () => {
    const tooLong = 'a'.repeat(MAX_PATTERN_LENGTH + 1);
    await expect(filterLogByRegex(SAMPLE_LOG, tooLong, { flags: 'gm' })).rejects.toBeInstanceOf(
      RegexFilterError
    );
    await expect(filterLogByRegex(SAMPLE_LOG, tooLong)).rejects.toMatchObject({ code: 'INVALID_PATTERN' });
  });
});

describe('filterLogByRegex — ReDoS protection (TPSEC-112 regression)', () => {
  it('aborts a catastrophic-backtracking pattern via the hard timeout', async () => {
    // (a+)+$ against a long run of "a" followed by a non-match is the classic
    // exponential-backtracking case. Without the worker+timeout this would hang
    // the whole process; here it must reject with TIMEOUT and the test proceeds.
    const evilInput = 'a'.repeat(50) + '!';
    const start = Date.now();
    await expect(
      filterLogByRegex(evilInput, '(a+)+$', { flags: 'gm', timeoutMs: 300 })
    ).rejects.toMatchObject({ name: 'RegexFilterError', code: 'TIMEOUT' });
    // Proves the main thread was never blocked: control returned near the budget.
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it('keeps the main event loop responsive while a catastrophic pattern runs', async () => {
    // The real proof: a timer on the MAIN thread must keep firing while the
    // worker burns on the evil match. If the match ran on the main thread, this
    // interval could not tick until it finished (it never would).
    let ticks = 0;
    const beat = setInterval(() => {
      ticks++;
    }, 20);
    try {
      await expect(
        filterLogByRegex('a'.repeat(50) + '!', '(a+)+$', { flags: 'gm', timeoutMs: 500 })
      ).rejects.toMatchObject({ code: 'TIMEOUT' });
    } finally {
      clearInterval(beat);
    }
    // ~500ms / 20ms ≈ 25 ticks expected; assert a safe lower bound for slow CI.
    expect(ticks).toBeGreaterThanOrEqual(5);
  });

  it('rejects with BUSY once the concurrent-worker cap is exceeded', async () => {
    // Let any worker slot held by a previous test drain (slots are released only
    // after worker.terminate() resolves, so they can linger briefly across tests).
    await new Promise((r) => setTimeout(r, 300));

    // Fire more slow (timing-out) evaluations at once than the cap allows. At most
    // MAX_CONCURRENT_WORKERS may occupy slots; every request beyond that must
    // reject as BUSY rather than spawning unbounded workers.
    const OVER = 3;
    const slow = () => filterLogByRegex('a'.repeat(50) + '!', '(a+)+$', { flags: 'gm', timeoutMs: 800 });
    const promises = [];
    for (let i = 0; i < MAX_CONCURRENT_WORKERS + OVER; i++) {
      promises.push(slow());
    }
    const results = await Promise.allSettled(promises);
    const busy = results.filter((r) => r.status === 'rejected' && r.reason && r.reason.code === 'BUSY');
    const accepted = results.length - busy.length;
    // The cap invariant: no more than MAX ran, and every over-cap request was rejected.
    expect(accepted).toBeLessThanOrEqual(MAX_CONCURRENT_WORKERS);
    expect(busy.length).toBeGreaterThanOrEqual(OVER);
  });
});
