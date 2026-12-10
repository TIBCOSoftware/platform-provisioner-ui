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

// A followed log is re-highlighted and re-rendered in full on every update, so
// (PCP-28389) it is kept to a bounded tail and updated at most once per window.

/** A followed log's pane is updated at most once per this many milliseconds. */
export const LOG_FLUSH_MS = 500;

/**
 * Keeps the last `maxLines` lines of a log. A trailing newline ends the last line,
 * it does not start another one. `dropped` tells whether any line was cut off.
 */
export const keepLastLines = (text: string, maxLines: number): { text: string; dropped: boolean } => {
  let index = text.endsWith("\n") ? text.length - 1 : text.length;
  for (let kept = 0; kept < maxLines; kept++) {
    if (index <= 0) return { text, dropped: false };
    index = text.lastIndexOf("\n", index - 1);
    if (index === -1) return { text, dropped: false };
  }
  return { text: text.slice(index + 1), dropped: true };
};

export interface LOG_DELIVERY {
  /** The stream ended: this is the last delivery, it cannot be held. */
  final: boolean;
  /** Lines were cut from the start of `text` while it waited in the queue. */
  dropped: boolean;
}

/**
 * Takes the text queued since the last delivery. Returning false holds it: it
 * stays queued and is offered again with whatever arrives next, a window later.
 */
export type LOG_DELIVER = (text: string, delivery: LOG_DELIVERY) => boolean;

export interface LOG_BATCHER {
  /** Queues a chunk; the first one after a quiet window is delivered at once. */
  push: (text: string) => void;
  /** Delivers whatever is queued now (the stream ended). */
  flush: () => void;
  /** Drops whatever is queued and stops the timer (the stream was aborted). */
  cancel: () => void;
}

/**
 * Throttles a stream of chunks: `deliver` runs at most once per `windowMs`, with
 * all the text that arrived in between. A chunk arriving after a quiet window is
 * delivered at once, so the first lines of a log are not delayed. The queue keeps
 * at most `maxLines` lines, so a held delivery cannot grow it without bound.
 */
export const createLogBatcher = (deliver: LOG_DELIVER, maxLines: number, windowMs = LOG_FLUSH_MS): LOG_BATCHER => {
  let queued = "";
  let queueDropped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Returns whether there was anything to offer (delivered or held).
  const offerQueued = (final: boolean) => {
    if (!queued) {
      return false;
    }
    if (deliver(queued, { final, dropped: queueDropped }) || final) {
      queued = "";
      queueDropped = false;
    }
    return true;
  };
  const windowEnded = () => {
    timer = undefined;
    // Text offered in this window (delivered or held) opens the next one.
    if (offerQueued(false)) {
      timer = setTimeout(windowEnded, windowMs);
    }
  };
  const stopTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timer = undefined;
  };

  return {
    push: (text) => {
      if (!text) {
        return;
      }
      const tail = keepLastLines(queued + text, maxLines);
      queued = tail.text;
      queueDropped ||= tail.dropped;
      if (timer === undefined) {
        windowEnded();
      }
    },
    flush: () => {
      stopTimer();
      offerQueued(true);
    },
    cancel: () => {
      stopTimer();
      queued = "";
      queueDropped = false;
    }
  };
};
