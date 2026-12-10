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

import { describe, it, expect } from "vitest";
import { compareTaskRunStart, isPermanentHttpError, isStatusFailed, isStatusPending, isStatusSucceed, pendingReason, runParam, taskPendingReason } from "./pipelineStatus";

const status = (conditionStatus: string, reason = "") => ({ conditions: [{ status: conditionStatus, reason }] });

describe("isStatus*", () => {
  it("reads the first condition", () => {
    expect(isStatusSucceed(status("True"))).toBe(true);
    expect(isStatusFailed(status("False"))).toBe(true);
    expect(isStatusPending(status("Unknown"))).toBe(true);
    expect(isStatusPending(status("True"))).toBe(false);
    expect(isStatusPending(status("False"))).toBe(false);
  });

  it("treats a run without status or conditions as pending, without throwing", () => {
    for (const unresolved of [undefined, null, {}, { conditions: [] }]) {
      expect(isStatusSucceed(unresolved)).toBe(false);
      expect(isStatusFailed(unresolved)).toBe(false);
      expect(isStatusPending(unresolved)).toBe(true);
    }
  });
});

describe("pendingReason / taskPendingReason", () => {
  it("shows the condition reason, or Pending when there is none", () => {
    expect(pendingReason(status("Unknown", "PipelineRunPending"))).toBe("PipelineRunPending");
    expect(pendingReason({})).toBe("Pending");
    expect(pendingReason(undefined)).toBe("Pending");
  });

  it("shows Started / Running for a task, else Pending", () => {
    expect(taskPendingReason(status("Unknown", "Running"))).toBe("Running");
    expect(taskPendingReason(status("Unknown", "Started"))).toBe("Started");
    expect(taskPendingReason(status("Unknown", "Pending"))).toBe("Pending");
    expect(taskPendingReason({})).toBe("Pending");
  });
});

describe("runParam", () => {
  const resolved = {
    pipelineSpec: {
      tasks: [{ params: [{ name: "awsAccount", value: "123456789012" }, { name: "awsRegion", value: "us-west-2" }] }]
    }
  };

  it("reads a parameter of the first task", () => {
    expect(runParam(resolved, "awsAccount")).toBe("123456789012");
    expect(runParam(resolved, "awsRegion")).toBe("us-west-2");
    expect(runParam(resolved, "missing")).toBe("");
  });

  it("returns an empty string for a run Tekton has not resolved yet (PCP-27624)", () => {
    expect(runParam(undefined, "awsAccount")).toBe("");
    expect(runParam({}, "awsAccount")).toBe("");
    expect(runParam({ pipelineSpec: {} }, "awsAccount")).toBe("");
    expect(runParam({ pipelineSpec: { tasks: [] } }, "awsAccount")).toBe("");
    expect(runParam({ pipelineSpec: { tasks: [{}] } }, "awsAccount")).toBe("");
  });
});

describe("compareTaskRunStart", () => {
  const task = (id: string, startTime?: string) => ({ id, status: startTime ? { startTime } : {} });

  it("orders by start time", () => {
    const tasks = [task("b", "2026-10-29T10:00:02Z"), task("a", "2026-10-29T10:00:01Z")];
    expect(tasks.sort(compareTaskRunStart).map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("puts tasks that have not started last and keeps their order on every poll (PCP-27624)", () => {
    const incoming = () => [task("x"), task("b", "2026-10-29T10:00:02Z"), task("y"), task("a", "2026-10-29T10:00:01Z"), task("z")];
    const first = incoming().sort(compareTaskRunStart).map((t) => t.id);
    expect(first).toEqual(["a", "b", "x", "y", "z"]);
    // The comparator is consistent (never NaN): the same payload always sorts the same
    // way, and tasks not started yet keep the order Tekton lists them in (pipeline order).
    expect(incoming().sort(compareTaskRunStart).map((t) => t.id)).toEqual(first);
    expect(incoming().reverse().sort(compareTaskRunStart).map((t) => t.id)).toEqual(["a", "b", "z", "y", "x"]);
    expect(compareTaskRunStart(task("x"), task("y"))).toBe(0);
    expect(compareTaskRunStart(task("x"), task("a", "2026-10-29T10:00:01Z"))).toBe(1);
  });
});

describe("isPermanentHttpError", () => {
  it("treats a 4xx as permanent: the run is gone or not accessible", () => {
    for (const status of [400, 401, 403, 404, 410]) {
      expect(isPermanentHttpError(status)).toBe(true);
    }
  });

  it("treats a timeout, throttling, a 5xx and a network error (no status) as transient", () => {
    for (const status of [408, 429, 500, 502, 503, 504, undefined]) {
      expect(isPermanentHttpError(status)).toBe(false);
    }
  });
});
