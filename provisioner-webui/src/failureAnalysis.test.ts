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

import { describe, it, expect, vi, afterEach } from "vitest";
import { categoryIcon, categoryTone, findLogLineIndex, lineOffsets, lineRange, locateTextOffset, logTextRoot, markRange, reasonBadge, runLimited, unmark, waitFor } from "./failureAnalysis";

describe("findLogLineIndex", () => {
  it("finds the last exact occurrence, ignoring trailing whitespace", () => {
    const log = "a\nreason: stockout\nb\nreason: stockout  \r\nc";
    expect(findLogLineIndex(log, "reason: stockout")).toBe(3);
  });

  it("does not match a partial line", () => {
    expect(findLogLineIndex("prefix reason: stockout\n", "reason: stockout")).toBe(-1);
  });

  it("returns -1 for empty input", () => {
    expect(findLogLineIndex("", "x")).toBe(-1);
    expect(findLogLineIndex("x", "")).toBe(-1);
  });
});

describe("lineOffsets", () => {
  it("returns the character range of a line", () => {
    const text = "first\nsecond line\nthird";
    expect(lineOffsets(text, 0)).toEqual({ start: 0, end: 5 });
    expect(lineOffsets(text, 1)).toEqual({ start: 6, end: 17 });
    expect(text.slice(18, lineOffsets(text, 2)!.end)).toBe("third");
  });

  it("returns null for an index out of range", () => {
    expect(lineOffsets("a\nb", 2)).toBeNull();
    expect(lineOffsets("a\nb", -1)).toBeNull();
  });
});

describe("locateTextOffset", () => {
  // A highlighter splits one log line across several text nodes.
  const render = () => {
    const pre = document.createElement("pre");
    pre.innerHTML = '<code><span>### [INFO]: </span>a very long recipe line\n<span class="token">    reason:</span> stockout\n</code>';
    return pre;
  };

  it("maps a text offset into the node that holds it", () => {
    const pre = render();
    const text = pre.textContent!;
    const target = text.indexOf("    reason:");
    const pos = locateTextOffset(pre, target)!;
    expect(pos.node.data).toBe("    reason:");
    expect(pos.offset).toBe(0);
    const inside = locateTextOffset(pre, text.indexOf("stockout"))!;
    expect(inside.node.data.slice(inside.offset)).toBe("stockout\n");
  });

  it("resolves the end of the text and rejects offsets past it", () => {
    const pre = render();
    const end = locateTextOffset(pre, pre.textContent!.length)!;
    expect(end.offset).toBe(end.node.data.length);
    expect(locateTextOffset(pre, pre.textContent!.length + 1)).toBeNull();
  });

});

describe("lineRange / markRange / unmark", () => {
  // A highlighter splits one log line across several text nodes.
  const render = () => {
    const pre = document.createElement("pre");
    pre.innerHTML = '<code><span>### [INFO]: </span>a very long recipe line\n<span class="token">    reason:</span> stockout\nrun.sh error</code>';
    return pre;
  };

  it("selects exactly the cited line across highlighter nodes", () => {
    const pre = render();
    const range = lineRange(pre, findLogLineIndex(pre.textContent!, "    reason: stockout"))!;
    expect(range.toString()).toBe("    reason: stockout");
  });

  it("leaves a renderer's leading indentation out of the range", () => {
    const pre = document.createElement("pre");
    pre.innerHTML = "\n\t\t\t\t<code>### [ERROR]: Run task #2 failed</code>";
    const range = lineRange(pre, 1, "### [ERROR]: Run task #2 failed")!;
    expect(range.toString()).toBe("### [ERROR]: Run task #2 failed");
    // Real leading spaces of the cited line itself are kept.
    pre.textContent = "    reason: stockout";
    expect(lineRange(pre, 0, "    reason: stockout")!.toString()).toBe("    reason: stockout");
  });

  it("marks the first line inside the renderer's <code>, never beside it", () => {
    // The shape VCodeBlock renders: whitespace, then <code> with highlighter spans, in a flex <pre>.
    const pre = document.createElement("pre");
    pre.innerHTML = '\t\t\t\t<code class="language-log"><span class="token operator">#</span>## [ERROR]: Run task #2 failed</code>';
    const code = logTextRoot(pre);
    expect(code.tagName).toBe("CODE");
    const mark = markRange(lineRange(code, 0, "### [ERROR]: Run task #2 failed")!, "evidence-hit");
    expect(mark.parentElement).toBe(code);
    expect(pre.querySelectorAll("code")).toHaveLength(1);
    expect(mark.textContent).toBe("### [ERROR]: Run task #2 failed");
  });

  it("falls back to the <pre> itself when there is no <code>", () => {
    const pre = document.createElement("pre");
    expect(logTextRoot(pre)).toBe(pre);
  });

  it("returns null for a missing or empty line", () => {
    const pre = render();
    expect(lineRange(pre, 9)).toBeNull();
    const empty = document.createElement("pre");
    empty.textContent = "a\n\nb";
    expect(lineRange(empty, 1)).toBeNull();
  });

  it("marks the line in place and restores the text when unmarked", () => {
    const pre = render();
    const before = pre.textContent;
    const mark = markRange(lineRange(pre, 1)!, "log-line-highlight");
    expect(mark.tagName).toBe("MARK");
    expect(mark.className).toBe("log-line-highlight");
    expect(mark.textContent).toBe("    reason: stockout");
    expect(pre.querySelector("mark")).toBe(mark);
    expect(pre.textContent).toBe(before);

    unmark(mark);
    expect(pre.querySelector("mark")).toBeNull();
    expect(pre.textContent).toBe(before);
  });
});

describe("waitFor", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves true once the condition holds", async () => {
    vi.useFakeTimers();
    let ready = false;
    const promise = waitFor(() => ready, 1000, 100);
    await vi.advanceTimersByTimeAsync(200);
    ready = true;
    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toBe(true);
  });

  it("resolves false after the timeout", async () => {
    vi.useFakeTimers();
    const promise = waitFor(() => false, 500, 100);
    await vi.advanceTimersByTimeAsync(600);
    await expect(promise).resolves.toBe(false);
  });
});

describe("runLimited", () => {
  it("runs every item with at most `limit` in flight, despite failures", async () => {
    let inFlight = 0;
    let peak = 0;
    const done: number[] = [];
    await runLimited([1, 2, 3, 4, 5], 2, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      if (n === 2) throw new Error("boom");
      done.push(n);
    });
    expect(peak).toBe(2);
    expect(done.sort()).toEqual([1, 3, 4, 5]);
  });

  it("does nothing for an empty list", async () => {
    const task = vi.fn();
    await runLimited([], 3, task);
    expect(task).not.toHaveBeenCalled();
  });
});

describe("categoryTone / categoryIcon", () => {
  it("reads causes someone has to fix as errors and environment causes as warnings", () => {
    expect(categoryTone("configuration", "high")).toBe("danger");
    expect(categoryTone("product-bug", "medium")).toBe("danger");
    ["capacity", "infrastructure", "network", "image", "timeout", "automation-ui"].forEach((c) => expect(categoryTone(c, "high")).toBe("warn"));
  });

  it("mutes an unknown category, a missing one and a low-confidence analysis", () => {
    expect(categoryTone("unknown", "high")).toBe("muted");
    expect(categoryTone(undefined)).toBe("muted");
    expect(categoryTone("configuration", "low")).toBe("muted");
  });

  it("falls back to the unknown icon", () => {
    expect(categoryIcon("network")).toBe("bi bi-wifi-off");
    expect(categoryIcon("something-new")).toBe("bi bi-question-circle");
    expect(categoryIcon()).toBe("bi bi-question-circle");
  });
});

describe("reasonBadge", () => {
  it("shows the category of a ready analysis with its summary as the tooltip", () => {
    expect(reasonBadge({ state: "ready", category: "capacity", confidenceBand: "high", summary: "No capacity." })).toEqual({
      label: "capacity",
      tone: "warn",
      icon: "bi bi-hdd-stack",
      title: "No capacity."
    });
  });

  it("marks a low-confidence analysis in the tooltip and mutes it", () => {
    const badge = reasonBadge({ state: "ready", category: "unknown", confidenceBand: "low", summary: "HTTP 401." });
    expect(badge.label).toBe("unknown");
    expect(badge.tone).toBe("muted");
    expect(badge.title).toBe("HTTP 401. (low confidence)");
  });

  it("shows n/a when there is no analysis, the feature is off or it could not be read", () => {
    (["none", "disabled", "error"] as const).forEach((state) => {
      expect(reasonBadge({ state })).toMatchObject({ label: "n/a", tone: "muted" });
    });
    expect(reasonBadge({ state: "ready" }).label).toBe("n/a");
  });
});
