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

// Helpers for the status page's failure analysis (PCP-27520).

import type { FAILURE_ANALYSIS_SUMMARY } from "@/types/failureAnalysis";

// Only a plain task failure gets an AI analysis; cancelled and timed-out runs do not.
export const ANALYZABLE_REASON = "Failed";

const CATEGORY_ICONS: Record<string, string> = {
  configuration: "bi-sliders",
  capacity: "bi-hdd-stack",
  infrastructure: "bi-hdd-network",
  network: "bi-wifi-off",
  image: "bi-box-seam",
  timeout: "bi-hourglass-split",
  "automation-ui": "bi-window",
  "product-bug": "bi-bug",
  unknown: "bi-question-circle"
};

/** Bootstrap icon classes of an analysis category (unknown for anything else). */
export function categoryIcon(category?: string): string {
  return `bi ${(category && CATEGORY_ICONS[category]) || CATEGORY_ICONS.unknown}`;
}

export type CATEGORY_TONE = "danger" | "warn" | "muted";

/**
 * Colour of a category badge: causes someone has to fix (configuration, product
 * bugs) read as errors, environment causes (capacity, network, ...) as warnings,
 * and an unknown category or a low-confidence analysis as muted.
 */
export function categoryTone(category?: string, confidenceBand?: string): CATEGORY_TONE {
  if (!category || category === "unknown" || confidenceBand === "low") return "muted";
  return ["configuration", "product-bug"].includes(category) ? "danger" : "warn";
}

export interface REASON_BADGE {
  label: string;
  tone: CATEGORY_TONE;
  icon: string;
  title: string;
}

/**
 * The status page's Reason badge of a failed run: the AI category when the
 * analysis is ready, otherwise "n/a" (no analysis, feature off, or S3 trouble),
 * where the dialog falls back to the log's last error lines.
 */
export function reasonBadge(summary: Pick<FAILURE_ANALYSIS_SUMMARY, "state" | "category" | "confidenceBand" | "summary">): REASON_BADGE {
  if (summary.state === "ready" && summary.category) {
    const low = summary.confidenceBand === "low" ? " (low confidence)" : "";
    return {
      label: summary.category,
      tone: categoryTone(summary.category, summary.confidenceBand),
      icon: categoryIcon(summary.category),
      title: (summary.summary || "Show failure analysis") + low
    };
  }
  return { label: "n/a", tone: "muted", icon: "bi bi-dash-circle", title: "No AI analysis. Show the last error lines" };
}

/**
 * Index of a raw log line in a log text, or -1. Trailing whitespace is ignored.
 * The last occurrence wins, matching the analyzer, which explains the failure
 * near the end of the run.
 */
export function findLogLineIndex(logText: string, line: string): number {
  if (!logText || !line) return -1;
  const target = line.trimEnd();
  const lines = logText.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trimEnd() === target) return i;
  }
  return -1;
}

/**
 * Character offsets [start, end) of line `lineIndex` in a text split on "\n".
 */
export function lineOffsets(text: string, lineIndex: number): { start: number; end: number } | null {
  const lines = text.split("\n");
  if (lineIndex < 0 || lineIndex >= lines.length) return null;
  let start = 0;
  for (let i = 0; i < lineIndex; i++) start += lines[i].length + 1;
  return { start, end: start + lines[lineIndex].length };
}

/**
 * The text node and the offset inside it that hold character `offset` of
 * root's text content (as a syntax highlighter splits text across many
 * nodes). An offset at a node boundary resolves to the start of the next node.
 */
export function locateTextOffset(root: Node, offset: number): { node: Text; offset: number } | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (remaining < node.data.length) return { node, offset: remaining };
    remaining -= node.data.length;
    last = node;
  }
  return last && remaining === 0 ? { node: last, offset: last.data.length } : null;
}

/**
 * The element holding a rendered log's text. The log renderer (VCodeBlock) puts
 * whitespace before its <code> inside a flex <pre>; ranges must stay inside the
 * <code>, or marking the first line splits the <code> into two flex items.
 */
export function logTextRoot(pre: Element): Element {
  return pre.querySelector("code") || pre;
}

/**
 * A range over line `lineIndex` of root's text, or null when there is no such
 * line or it is empty. With `expected`, a renderer's extra leading whitespace
 * (e.g. indentation before the first line) is left out of the range.
 */
export function lineRange(root: Node, lineIndex: number, expected?: string): Range | null {
  const text = root.textContent || "";
  const offsets = lineOffsets(text, lineIndex);
  if (offsets && expected) {
    const line = text.slice(offsets.start, offsets.end);
    if (line !== expected && line.endsWith(expected) && line.slice(0, line.length - expected.length).trim() === "") {
      offsets.start = offsets.end - expected.length;
    }
  }
  const from = offsets ? locateTextOffset(root, offsets.start) : null;
  const to = offsets ? locateTextOffset(root, offsets.end) : null;
  if (!from || !to) return null;
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return range.collapsed ? null : range;
}

/**
 * Wrap a range's content in a <mark>. The mark is part of the text, so it
 * follows wrapping and layout changes (a positioned overlay would drift).
 */
export function markRange(range: Range, className: string): HTMLElement {
  const mark = document.createElement("mark");
  mark.className = className;
  mark.appendChild(range.extractContents());
  range.insertNode(mark);
  return mark;
}

/** Remove a mark made by markRange, keeping its content in place. */
export function unmark(mark: HTMLElement): void {
  mark.replaceWith(...Array.from(mark.childNodes));
}

/**
 * Resolve true once condition() holds, or false after timeoutMs.
 */
export function waitFor(condition: () => unknown, timeoutMs = 15000, intervalMs = 200): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      if (condition()) {
        resolve(true);
      } else if (Date.now() - started >= timeoutMs) {
        resolve(false);
      } else {
        setTimeout(check, intervalMs);
      }
    };
    check();
  });
}

/**
 * Run task(item) for every item with at most `limit` tasks in flight.
 * A failing task does not stop the others.
 */
export async function runLimited<T>(items: T[], limit: number, task: (item: T) => Promise<unknown>): Promise<void> {
  const queue = [...items];
  const worker = async () => {
    while (queue.length > 0) {
      const item = queue.shift() as T;
      try {
        await task(item);
      } catch {
        // Reported by the task itself.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
}
