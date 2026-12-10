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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogBatcher, keepLastLines, LOG_FLUSH_MS } from "./logStream";
import type { LOG_DELIVER } from "./logStream";

const lines = (prefix: string, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${from + i}\n`).join("");

describe("keepLastLines", () => {
  it("keeps a log that fits as it is", () => {
    expect(keepLastLines("", 3)).toEqual({ text: "", dropped: false });
    expect(keepLastLines("a\nb\nc\n", 3)).toEqual({ text: "a\nb\nc\n", dropped: false });
    expect(keepLastLines("a\nb\nc", 3)).toEqual({ text: "a\nb\nc", dropped: false });
  });

  it("keeps the last lines of a longer log and says lines were dropped", () => {
    expect(keepLastLines("a\nb\nc\nd\n", 2)).toEqual({ text: "c\nd\n", dropped: true });
    // A partial last line (a chunk ending mid-line) counts as a line.
    expect(keepLastLines("a\nb\nc\nd", 2)).toEqual({ text: "c\nd", dropped: true });
    // CRLF: the "\r" stays with its line.
    expect(keepLastLines("a\r\nb\r\nc\r\n", 2)).toEqual({ text: "b\r\nc\r\n", dropped: true });
  });

  it("counts empty lines, including a leading one", () => {
    expect(keepLastLines("\n\nx\n", 3)).toEqual({ text: "\n\nx\n", dropped: false });
    expect(keepLastLines("\n\nx\n", 2)).toEqual({ text: "\nx\n", dropped: true });
  });

  it("keeps a followed log bounded however long it streams (PCP-28389)", () => {
    let log = "";
    for (let chunk = 0; chunk < 50; chunk++) {
      log = keepLastLines(log + lines("line ", chunk * 100 + 1, chunk * 100 + 100), 2000).text;
      expect(log.split("\n").length - 1).toBeLessThanOrEqual(2000);
    }
    expect(log.startsWith("line 3001\n")).toBe(true);
    expect(log.endsWith("line 5000\n")).toBe(true);
  });
});

describe("createLogBatcher", () => {
  const MAX_LINES = 1000;
  const accept = () => vi.fn<LOG_DELIVER>(() => true);

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("delivers the first chunk at once", () => {
    const deliver = accept();
    createLogBatcher(deliver, MAX_LINES).push("a\n");
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith("a\n", { final: false, dropped: false });
  });

  it("delivers the chunks of one window in one update (PCP-28389)", () => {
    const deliver = accept();
    const batcher = createLogBatcher(deliver, MAX_LINES);
    batcher.push("a\n");
    for (let i = 0; i < 100; i++) batcher.push(`b${i}\n`);
    expect(deliver).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LOG_FLUSH_MS);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenLastCalledWith(lines("b", 0, 99), { final: false, dropped: false });
  });

  it("updates at most once per window while chunks keep coming", () => {
    const deliver = accept();
    const batcher = createLogBatcher(deliver, MAX_LINES);
    // A chunk every 50 ms for 5 s: 100 chunks.
    for (let i = 0; i < 100; i++) {
      batcher.push(`${i}\n`);
      vi.advanceTimersByTime(50);
    }
    expect(deliver.mock.calls.length).toBeLessThanOrEqual(5000 / LOG_FLUSH_MS + 1);
    vi.advanceTimersByTime(LOG_FLUSH_MS);
    // Nothing lost, nothing reordered.
    expect(deliver.mock.calls.map((call) => call[0]).join("")).toBe(lines("", 0, 99));
  });

  it("delivers the last chunk at once when the stream ends", () => {
    const deliver = accept();
    const batcher = createLogBatcher(deliver, MAX_LINES);
    batcher.push("a\n");
    batcher.push("last\n");
    batcher.flush();
    expect(deliver).toHaveBeenLastCalledWith("last\n", { final: true, dropped: false });
    vi.advanceTimersByTime(LOG_FLUSH_MS * 2);
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it("drops queued chunks when cancelled", () => {
    const deliver = accept();
    const batcher = createLogBatcher(deliver, MAX_LINES);
    batcher.push("a\n");
    batcher.push("b\n");
    batcher.cancel();
    vi.advanceTimersByTime(LOG_FLUSH_MS * 2);
    batcher.flush();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith("a\n", { final: false, dropped: false });
  });

  it("ignores empty chunks", () => {
    const deliver = accept();
    const batcher = createLogBatcher(deliver, MAX_LINES);
    batcher.push("");
    batcher.flush();
    expect(deliver).not.toHaveBeenCalled();
  });

  it("offers held text again a window later, with what arrived meanwhile", () => {
    let hold = true;
    const deliver = vi.fn<LOG_DELIVER>(() => !hold);
    const batcher = createLogBatcher(deliver, MAX_LINES);
    batcher.push("a\n"); // offered at once, held
    batcher.push("b\n");
    vi.advanceTimersByTime(LOG_FLUSH_MS); // offered again, held
    expect(deliver).toHaveBeenLastCalledWith("a\nb\n", { final: false, dropped: false });
    hold = false;
    batcher.push("c\n");
    vi.advanceTimersByTime(LOG_FLUSH_MS);
    expect(deliver).toHaveBeenLastCalledWith("a\nb\nc\n", { final: false, dropped: false });
    deliver.mockClear();
    vi.advanceTimersByTime(LOG_FLUSH_MS * 4);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("cannot hold the last delivery", () => {
    const deliver = vi.fn<LOG_DELIVER>(() => false);
    const batcher = createLogBatcher(deliver, MAX_LINES);
    batcher.push("a\n");
    batcher.flush();
    expect(deliver).toHaveBeenLastCalledWith("a\n", { final: true, dropped: false });
    deliver.mockClear();
    batcher.flush();
    vi.advanceTimersByTime(LOG_FLUSH_MS * 4);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("keeps a held queue to its last maxLines lines and says lines were cut", () => {
    let hold = true;
    const deliver = vi.fn<LOG_DELIVER>(() => !hold);
    const batcher = createLogBatcher(deliver, 3);
    batcher.push(lines("", 1, 2));
    for (let i = 3; i <= 10; i++) batcher.push(`${i}\n`);
    hold = false;
    vi.advanceTimersByTime(LOG_FLUSH_MS);
    expect(deliver).toHaveBeenLastCalledWith("8\n9\n10\n", { final: false, dropped: true });
    // The next delivery starts clean.
    batcher.push("11\n");
    vi.advanceTimersByTime(LOG_FLUSH_MS);
    expect(deliver).toHaveBeenLastCalledWith("11\n", { final: false, dropped: false });
  });
});
