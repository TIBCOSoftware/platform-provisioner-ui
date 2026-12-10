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

// Status helpers for the pipeline status page (PCP-27624). A run that Tekton has
// not resolved yet (just created, PipelineRunPending, CouldntGetPipeline) may have
// no status, no conditions and no pipelineSpec, so nothing here assumes they exist.

interface STATUS_LIKE {
  conditions?: { status?: string; reason?: string }[];
  startTime?: Date | string;
}

const firstCondition = (status?: STATUS_LIKE | null) => status?.conditions?.[0];

export function isStatusSucceed(status?: STATUS_LIKE | null): boolean {
  return firstCondition(status)?.status === "True";
}

export function isStatusFailed(status?: STATUS_LIKE | null): boolean {
  return firstCondition(status)?.status === "False";
}

/** Running, or not reported yet: a run without conditions is still on its way. */
export function isStatusPending(status?: STATUS_LIKE | null): boolean {
  const condition = firstCondition(status);
  return !condition || condition.status === "Unknown";
}

/** The reason shown next to the spinner of a pending run. */
export function pendingReason(status?: STATUS_LIKE | null): string {
  return firstCondition(status)?.reason || "Pending";
}

/** The reason shown for a pending task: "Started" / "Running", else "Pending". */
export function taskPendingReason(status?: STATUS_LIKE | null): string {
  const reason = firstCondition(status)?.reason || "";
  return ["Started", "Running"].includes(reason) ? reason : "Pending";
}

/** A parameter of the run's first task ("" when the run has no pipelineSpec yet). */
export function runParam(status: { pipelineSpec?: any } | undefined, name: string): string {
  const params = status?.pipelineSpec?.tasks?.[0]?.params;
  if (!Array.isArray(params)) return "";
  return params.find((param: any) => param?.name === name)?.value || "";
}

/**
 * Whether a failed request will fail again however often it is retried: a 4xx
 * (the run is gone, no access), except 408 (timeout) and 429 (throttled), which
 * are transient like a network error or a 5xx.
 */
export function isPermanentHttpError(httpStatus?: number): boolean {
  return httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 429;
}

const startMs = (taskRun: { status?: STATUS_LIKE }) => {
  const ms = new Date(taskRun?.status?.startTime ?? NaN).getTime();
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
};

/**
 * Order task runs by start time (TROP-18441). Tasks that have not started go
 * last, and ties keep their incoming order, so the order is the same on every poll.
 */
export function compareTaskRunStart(a: { status?: STATUS_LIKE }, b: { status?: STATUS_LIKE }): number {
  const dateA = startMs(a);
  const dateB = startMs(b);
  if (dateA === dateB) return 0;
  return dateA < dateB ? -1 : 1;
}
