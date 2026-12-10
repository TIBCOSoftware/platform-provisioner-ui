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

// Regression tests for the status page polling and state handling (PCP-27624).
// The real view is mounted with the HTTP layer mocked; the PrimeVue DataTable is
// replaced by a stub that renders every row's column bodies and its expansion.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import type { Slots, VNode } from "vue";
import TaskStatusView from "./TaskStatusView.vue";
import utils from "../utils";
import { LOG_FLUSH_MS } from "../logStream";

vi.mock("../utils", () => ({
  default: {
    httpGet: vi.fn(),
    httpPost: vi.fn(),
    getPipelineById: vi.fn(),
    getTaskRunById: vi.fn(),
    getUiProperties: vi.fn(),
    getFailureAnalysis: vi.fn(),
    deletePipelineRun: vi.fn(),
    openNewTab: vi.fn()
  }
}));
vi.mock("vue-router", () => ({ useRoute: () => ({ query: { account: "acc", action: "pipeline" } }) }));
vi.mock("@/stores/store", async () => {
  const { reactive } = await import("vue");
  const store = reactive({ changedPipelineDeployParams: { account: "" } });
  return { useMainStore: () => store };
});
vi.mock("vue3-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("prismjs", () => ({}));
vi.mock("prismjs/components/prism-markup-templating", () => ({}));
vi.mock("prismjs/components/prism-log", () => ({}));
vi.mock("vue-json-pretty", async () => {
  const { defineComponent, h } = await import("vue");
  return { default: defineComponent({ setup: () => () => h("div", { class: "json" }) }) };
});
vi.mock("@wdns/vue-code-block", async () => {
  const { defineComponent, h } = await import("vue");
  return { default: defineComponent({ props: { code: { type: String, default: "" } }, setup: (props) => () => h("pre", props.code) }) };
});
vi.mock("../components/awsAccount.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return { default: defineComponent({ setup: () => () => h("div") }) };
});
vi.mock("../components/FailureAnalysisDialog.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return { default: defineComponent({ setup: () => () => h("div") }) };
});
// Has its own tests (TestReportLinks.test.ts); here it would add test-report requests to the mocked HTTP.
// The stub renders the box the Tests label looks for, with the props it was given.
vi.mock("../components/TestReportLinks.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    default: defineComponent({
      props: { pipelineRunId: { type: String, default: "" }, finished: Boolean, testsSelected: Boolean },
      setup: (props) => () =>
        h("div", { "data-testid": "test-reports", "data-run": props.pipelineRunId, "data-tests-selected": String(props.testsSelected) })
    })
  };
});
vi.mock("primevue/button", async () => {
  const { defineComponent, h } = await import("vue");
  return { default: defineComponent({ setup: (_, { slots }) => () => h("button", slots.default?.()) }) };
});
vi.mock("primevue/tag", async () => {
  const { defineComponent, h } = await import("vue");
  return { default: defineComponent({ props: { value: { type: String, default: "" } }, setup: (props) => () => h("span", { class: "tag" }, props.value) }) };
});
vi.mock("primevue/multiselect", async () => {
  const { defineComponent } = await import("vue");
  return { default: defineComponent({ setup: () => () => null }) };
});
vi.mock("primevue/checkbox", async () => {
  const { defineComponent } = await import("vue");
  return { default: defineComponent({ setup: () => () => null }) };
});
vi.mock("primevue/column", async () => {
  const { defineComponent } = await import("vue");
  return { default: defineComponent({ setup: () => () => null }) };
});
vi.mock("primevue/datatable", async () => {
  const { defineComponent, h } = await import("vue");
  // Renders each Column's #body slot for every row, plus #expansion for expanded rows.
  const columnBodies = (slots: Slots, row: any) =>
    (slots.default?.() ?? [])
      .flatMap((vnode: VNode) => (Array.isArray(vnode.children) ? (vnode.children as VNode[]) : [vnode]))
      .filter((column: any) => column && typeof column.children === "object" && column.children?.body)
      .map((column: any) => h("div", { class: "cell" }, column.children.body({ data: row })));
  return {
    default: defineComponent({
      name: "DataTable",
      props: { value: { type: Array, default: () => [] }, expandedRows: { type: Object, default: () => ({}) } },
      emits: ["rowExpand", "rowCollapse", "update:expandedRows", "update:first", "update:rows"],
      setup(props, { slots }) {
        return () =>
          h(
            "div",
            { class: "datatable" },
            (props.value as any[]).map((row) =>
              h("div", { class: "row", "data-name": row.metadata.name }, [
                h("div", { class: "cells" }, columnBodies(slots, row)),
                props.expandedRows?.[row.metadata.name] ? h("div", { class: "expansion" }, slots.expansion?.({ data: row })) : null
              ])
            )
          );
      }
    })
  };
});

const httpGet = vi.mocked(utils.httpGet);
const httpPost = vi.mocked(utils.httpPost);
const getPipelineById = vi.mocked(utils.getPipelineById);
const getTaskRunById = vi.mocked(utils.getTaskRunById);
const getUiProperties = vi.mocked(utils.getUiProperties);

const POLL_MS = 20 * 1000;
const RUNNING = [{ status: "Unknown", reason: "Running" }];
const SUCCEEDED = [{ status: "True", reason: "Succeeded" }];
const CANCELLED = [{ status: "False", reason: "Cancelled" }];
const SPEC = { tasks: [{ params: [{ name: "awsAccount", value: "acc" }, { name: "awsRegion", value: "us-west-2" }] }] };

interface RUN_OPTIONS {
  created: string;
  conditions?: any[];
  spec?: any;
  children?: string[];
  noStatus?: boolean;
  labels?: { [key: string]: string };
}
const makeRun = (name: string, { created, conditions = RUNNING, spec = SPEC, children, noStatus, labels }: RUN_OPTIONS): any => ({
  metadata: { name, namespace: "ns", creationTimestamp: created, labels: { "tekton.dev/pipeline": "generic-runner", note: `note-${name}`, ...labels } },
  ...(noStatus
    ? {}
    : {
        status: {
          conditions,
          startTime: created,
          ...(spec ? { pipelineSpec: spec } : {}),
          ...(children ? { childReferences: children.map((child) => ({ name: child, pipelineTaskName: `task-${child}` })) } : {})
        }
      })
});
const taskRunResponse = (pod: string, conditions: any[], container = "step-a") => ({
  status: { conditions, podName: pod, startTime: "2026-10-29T10:00:00Z", steps: [{ container }] }
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

const settle = async () => {
  await vi.advanceTimersByTimeAsync(0);
  await flushPromises();
};

let wrapper: VueWrapper | null = null;

const mountView = async (runs: any[]) => {
  httpGet.mockResolvedValue({ items: runs });
  wrapper = mount(TaskStatusView, { attachTo: document.body });
  await settle();
  await settle();
  return wrapper;
};

const table = () => wrapper!.findComponent({ name: "DataTable" });
const row = (name: string) => wrapper!.find(`.row[data-name="${name}"]`);
const tableRow = (name: string) => (table().props("value") as any[]).find((item) => item.metadata.name === name);
const expand = async (name: string) => {
  const current = table().props("expandedRows") as { [key: string]: boolean };
  table().vm.$emit("update:expandedRows", { ...current, [name]: true });
  table().vm.$emit("rowExpand", { data: tableRow(name) });
  await settle();
};
const callsFor = (name: string) => getPipelineById.mock.calls.filter(([id]) => id === name).length;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-10-29T12:00:00Z"));
  vi.clearAllMocks();
  // Also drop queued once-values a test left unused, so no test sees another's answers.
  [httpGet, httpPost, getPipelineById, getTaskRunById].forEach((mock) => mock.mockReset());
  getUiProperties.mockResolvedValue({
    PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT: "account",
    PIPELINE_TEMPLATE_LABEL_KEY_ACTION: "action",
    PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY: "create-by",
    PIPELINE_TEMPLATE_LABEL_KEY_NOTE: "note",
    PIPELINE_TEMPLATE_LABEL_KEY_INSTANCE: "instance",
    PIPELINE_TEMPLATE_LABEL_KEY_TESTS: "tests"
  });
  localStorage.clear();
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.useRealTimers();
});

describe("TaskStatusView: a run Tekton has not resolved yet (A)", () => {
  it("renders the other rows and polls them when the newest run has no pipelineSpec", async () => {
    const runs = [
      makeRun("older-running", { created: "2026-10-29T10:00:00Z" }),
      makeRun("newest-pending", { created: "2026-10-29T11:59:00Z", spec: null, conditions: [{ status: "Unknown", reason: "PipelineRunPending" }] }),
      makeRun("brand-new", { created: "2026-10-29T11:59:30Z", noStatus: true }),
      makeRun("older-done", { created: "2026-10-29T09:00:00Z", conditions: SUCCEEDED })
    ];
    getPipelineById.mockImplementation(async (name: string) => structuredClone(runs.find((run) => run.metadata.name === name)));
    await mountView(structuredClone(runs));

    expect(row("newest-pending").text()).toContain("PipelineRunPending...");
    expect(row("newest-pending").text()).toContain("newest-pending");
    expect(row("brand-new").text()).toContain("Pending...");
    // Before the fix the TypeError in the first row left every later row empty.
    expect(row("older-running").text()).toContain("older-running");
    expect(row("older-running").text()).toContain("note-older-running");
    expect(row("older-done").text()).toContain("Succeeded");
    expect(callsFor("older-running")).toBe(1);
    expect(callsFor("newest-pending")).toBe(1);
    expect(callsFor("brand-new")).toBe(1);
  });

  it("shows the run status instead of 'Expanding...' when an expanded run has no task runs", async () => {
    getPipelineById.mockImplementation(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z", spec: null, conditions: [{ status: "False", reason: "CouldntGetPipeline" }] }));
    await mountView([makeRun("broken", { created: "2026-10-29T11:00:00Z", spec: null, conditions: [{ status: "False", reason: "CouldntGetPipeline" }] })]);
    await expand("broken");
    expect(row("broken").find(".expansion").text()).not.toContain("Expanding...");
    expect(row("broken").find(".expansion").text()).toContain("Error");
  });

  it("labels a healthy pending run without task runs 'Pending', then opens its first task once it has one", async () => {
    let children: string[] | undefined;
    getPipelineById.mockImplementation(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z", children }));
    getTaskRunById.mockImplementation(async () => taskRunResponse("pod-1", RUNNING));
    await mountView([makeRun("starting", { created: "2026-10-29T11:00:00Z" })]);
    await expand("starting");
    expect(row("starting").find(".expansion").text()).toContain("Pending");
    expect(row("starting").find(".expansion").text()).not.toContain("Error");

    children = ["tr-1"]; // Tekton creates the first task run
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await settle();
    const task = row("starting").find(".expansion .pipeline-task-name");
    expect(task.text()).toContain("task-tr-1");
    expect(task.classes()).toContain("active");
  });
});

describe("TaskStatusView: leaving the page", () => {
  it("does not start polling when the list answers after the page was left", async () => {
    const list = deferred<any>();
    httpGet.mockReturnValue(list.promise);
    getPipelineById.mockImplementation(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z" }));
    wrapper = mount(TaskStatusView, { attachTo: document.body });
    await settle();
    wrapper.unmount();
    wrapper = null;

    list.resolve({ items: [makeRun("run-1", { created: "2026-10-29T11:00:00Z" })] });
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(getPipelineById).not.toHaveBeenCalled();
  });
});

describe("TaskStatusView: a failed poll", () => {
  it("keeps polling after a transient failure (network, timeout, 5xx, 408, 429)", async () => {
    getPipelineById
      .mockImplementationOnce(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z" }))
      .mockRejectedValueOnce(Object.assign(new Error("Network Error"), { code: "ERR_NETWORK" }))
      .mockRejectedValueOnce(Object.assign(new Error("timeout of 20000ms exceeded"), { code: "ECONNABORTED" }))
      .mockRejectedValueOnce(Object.assign(new Error("Bad Gateway"), { response: { status: 502 } }))
      .mockRejectedValueOnce(Object.assign(new Error("Request Timeout"), { response: { status: 408 } }))
      .mockRejectedValueOnce(Object.assign(new Error("Too Many Requests"), { response: { status: 429 } }))
      .mockImplementation(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z", conditions: SUCCEEDED }));
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z" })]);
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(POLL_MS);
      await settle();
    }
    // Before the fix the chain ended at the first failure and the row stayed "Running..." for good.
    expect(callsFor("run-1")).toBe(7);
    expect(row("run-1").text()).toContain("Succeeded");
  });

  it("gives every poll and task-run request a timeout, so a hung one cannot hold the row", async () => {
    getPipelineById.mockImplementation(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z", children: ["tr-1"] }));
    getTaskRunById.mockImplementation(async () => taskRunResponse("pod-1", RUNNING));
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-1"] })]);
    await expand("run-1");
    expect(getPipelineById).toHaveBeenCalledWith("run-1", expect.objectContaining({ timeout: POLL_MS }));
    expect(getTaskRunById).toHaveBeenCalledWith("tr-1", expect.objectContaining({ timeout: POLL_MS }));
  });

  it("frees the row's task-run load when a request times out, so the queued refresh runs", async () => {
    getPipelineById.mockImplementation(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z", children: ["tr-1"] }));
    const hung = deferred<any>();
    getTaskRunById.mockImplementationOnce(() => hung.promise).mockImplementation(async () => taskRunResponse("pod-1", SUCCEEDED));
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-1"] })]);
    await expand("run-1"); // load 1 hangs
    await vi.advanceTimersByTimeAsync(POLL_MS); // a poll queues a refresh behind it
    await settle();
    expect(getTaskRunById).toHaveBeenCalledTimes(1);

    hung.resolve(Promise.reject(Object.assign(new Error("timeout of 20000ms exceeded"), { code: "ECONNABORTED" })));
    await settle();
    expect(getTaskRunById).toHaveBeenCalledTimes(2);
    expect(row("run-1").find(".expansion").text()).toContain("Succeeded");
  });

  it("stops polling a run the server answers 4xx for (deleted, no access)", async () => {
    getPipelineById
      .mockImplementationOnce(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z" }))
      .mockRejectedValue(Object.assign(new Error("Not Found"), { response: { status: 404 } }));
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z" })]);
    await vi.advanceTimersByTimeAsync(POLL_MS * 4);
    await settle();
    expect(callsFor("run-1")).toBe(2);
  });
});

describe("TaskStatusView: Stop (B)", () => {
  it("keeps polling the other Running rows and refreshes the stopped run without reloading the list", async () => {
    const stopped = new Set<string>();
    getPipelineById.mockImplementation(async (name: string) =>
      makeRun(name, { created: "2026-10-29T11:00:00Z", conditions: stopped.has(name) ? CANCELLED : RUNNING, children: ["tr-" + name] })
    );
    getTaskRunById.mockImplementation(async (id: string) => taskRunResponse(`pod-${id}`, RUNNING));
    httpPost.mockImplementation(async (url: string) => {
      stopped.add(url.split("/").pop() as string);
      return { status: 200 } as Awaited<ReturnType<typeof utils.httpPost>>;
    });
    await mountView([
      makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] }),
      makeRun("run-2", { created: "2026-10-29T10:00:00Z", children: ["tr-run-2"] })
    ]);
    await expand("run-2");
    // Let the first poll's wait for the next poll start, as on the live page.
    await vi.advanceTimersByTimeAsync(POLL_MS / 2);
    const run2Before = callsFor("run-2");
    const listLoads = httpGet.mock.calls.length;

    await row("run-1").find("button").trigger("click");
    await settle();

    expect(httpGet.mock.calls.length).toBe(listLoads);
    expect(row("run-1").text()).toContain("Cancelled");
    expect(row("run-1").find("button").exists()).toBe(false);

    await vi.advanceTimersByTimeAsync(POLL_MS);
    await settle();
    // Before the fix run-2 was never polled again after a Stop.
    expect(callsFor("run-2")).toBeGreaterThan(run2Before);
    // The expanded row keeps its task runs instead of falling into the "Error" view.
    expect(row("run-2").find(".expansion").text()).toContain("task-tr-run-2");
    expect(row("run-2").find(".expansion").text()).not.toContain("Error");
  });
});

describe("TaskStatusView: overlapping task-run loads (D)", () => {
  it("never lets an older, slower response overwrite a newer one, and a slow load still lands", async () => {
    getPipelineById.mockImplementation(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z", children: ["tr-1"] }));
    const slow = deferred<any>();
    getTaskRunById.mockImplementationOnce(() => slow.promise).mockImplementation(async () => taskRunResponse("pod-1", SUCCEEDED));
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-1"] })]);

    await expand("run-1"); // load 1: still in flight
    // Two polls ask for the task runs again while load 1 is slower than the poll
    // interval: no second load overlaps it (before the fix each poll started one).
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    await settle();
    expect(getTaskRunById).toHaveBeenCalledTimes(1);

    slow.resolve(taskRunResponse("pod-1", RUNNING)); // load 1 lands with the older state ...
    await settle();
    // ... and the refresh asked for meanwhile runs once, so the newest state wins.
    expect(getTaskRunById).toHaveBeenCalledTimes(2);
    expect(row("run-1").find(".expansion").text()).toContain("Succeeded");
    expect(row("run-1").find(".expansion").text()).not.toContain("Running...");
  });
});

describe("TaskStatusView: streaming logs (C, and the behaviour kept)", () => {
  // A controllable log stream per pod: push(text) delivers a chunk, end() closes
  // it, fail() breaks it (a network drop, not an abort).
  interface CHUNK {
    done: boolean;
    value?: Uint8Array;
    error?: Error;
  }
  const streams: { [pod: string]: { push: (text: string) => void; end: () => void; fail: () => void } } = {};
  const fetchMock = vi.fn((url: string) => {
    const pod = url.split("/")[4];
    const queue: ((result: CHUNK) => void)[] = [];
    const pending: CHUNK[] = [];
    const deliver = (result: CHUNK) => {
      const waiter = queue.shift();
      if (waiter) waiter(result);
      else pending.push(result);
    };
    // Buffer, not jsdom's TextEncoder: the view's TextDecoder rejects a Uint8Array from the jsdom realm.
    streams[pod] = {
      push: (text) => deliver({ done: false, value: Buffer.from(text) }),
      end: () => deliver({ done: true }),
      fail: () => deliver({ done: false, error: new TypeError("network error") })
    };
    const reader = {
      read: () =>
        (pending.length ? Promise.resolve(pending.shift()!) : new Promise<CHUNK>((resolve) => queue.push(resolve))).then((chunk) =>
          chunk.error ? Promise.reject(chunk.error) : chunk
        )
    };
    return Promise.resolve({ ok: true, body: { getReader: () => reader } });
  });

  // jsdom has no layout: give a log pane a scroll geometry.
  const setGeometry = (pre: HTMLElement, scrollTop: number) => {
    let top = scrollTop;
    Object.defineProperty(pre, "scrollHeight", { configurable: true, get: () => 1000 });
    Object.defineProperty(pre, "clientHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(pre, "scrollTop", { configurable: true, get: () => top, set: (value: number) => (top = value) });
  };
  const pane = (pod: string) => document.querySelector<HTMLElement>(`[data-log-key="${pod}_step-a"] .code-block-view pre`)!;
  const openLog = async (name: string) => {
    await row(name).find(".pipeline-task-step").trigger("click");
    await settle();
  };

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    // jsdom has no CSS.escape (every browser does); the pane lookup uses it.
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/[^\w-]/g, "\\$&") });
    fetchMock.mockClear();
    getPipelineById.mockImplementation(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z", children: [`tr-${name}`] }));
    getTaskRunById.mockImplementation(async (id: string) => taskRunResponse(`pod-${id.replace("tr-", "")}`, RUNNING));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("scrolls only the pane that received data, and only while its user is at the bottom", async () => {
    await mountView([
      makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] }),
      makeRun("run-2", { created: "2026-10-29T10:00:00Z", children: ["tr-run-2"] })
    ]);
    await expand("run-1");
    await expand("run-2");
    await openLog("run-1");
    await openLog("run-2");
    // Both logs stream at the same time.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    streams["pod-run-1"].push("a1\n");
    streams["pod-run-2"].push("b1\n");
    await settle();
    await vi.advanceTimersByTimeAsync(200);
    expect(pane("pod-run-1").textContent).toContain("a1");
    expect(pane("pod-run-2").textContent).toContain("b1");

    setGeometry(pane("pod-run-1"), 900); // at the bottom
    setGeometry(pane("pod-run-2"), 0); // its user scrolled up to read
    streams["pod-run-1"].push("a2\n");
    await settle();
    // a2 arrived within a1's update window (PCP-28389): it is shown, and scrolled to, when the window ends.
    await vi.advanceTimersByTimeAsync(700);
    expect(pane("pod-run-1").scrollTop).toBe(1000);
    // Before the fix the last pane of the table (run-2's) jumped to the bottom.
    expect(pane("pod-run-2").scrollTop).toBe(0);

    streams["pod-run-2"].push("b2\n");
    await settle();
    await vi.advanceTimersByTimeAsync(200);
    expect(pane("pod-run-2").textContent).toContain("b2");
    expect(pane("pod-run-2").scrollTop).toBe(0);
  });

  it("resumes polling a run when its streaming log is collapsed (the row must not freeze)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    await vi.advanceTimersByTimeAsync(POLL_MS); // this poll sees the stream and pauses
    await settle();
    const paused = callsFor("run-1");

    table().vm.$emit("update:expandedRows", {});
    table().vm.$emit("rowCollapse", { data: tableRow("run-1") });
    await settle();
    expect(callsFor("run-1")).toBe(paused + 1);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await settle();
    expect(callsFor("run-1")).toBe(paused + 2);
  });

  it("refreshes the run at once when its followed log ends, even with a poll already scheduled", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1"); // the poll from the page load is waiting on its timer
    const before = callsFor("run-1");
    streams["pod-run-1"].end();
    await settle();
    expect(callsFor("run-1")).toBe(before + 1);
  });

  it("leaves the pane where the user scrolled to while a scroll was pending", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push("a1\n");
    await settle();
    await vi.advanceTimersByTimeAsync(200);

    setGeometry(pane("pod-run-1"), 900); // at the bottom: the next chunk schedules a scroll
    streams["pod-run-1"].push("a2\n");
    await settle();
    pane("pod-run-1").scrollTop = 300; // the user scrolls up before it runs
    await vi.advanceTimersByTimeAsync(200);
    expect(pane("pod-run-1").scrollTop).toBe(300);
  });

  it("keeps the user's tab when a task run's name starts with 'error-'", async () => {
    getPipelineById.mockImplementation(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z", children: ["error-handler"] }));
    getTaskRunById.mockImplementation(async () => taskRunResponse("pod-error-handler", RUNNING));
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["error-handler"] })]);
    await expand("run-1");
    await openLog("run-1"); // its log tab: "error-handler-step-a"
    streams["pod-error-handler"].end(); // the poll may now refresh the task runs again
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await settle();
    expect(getTaskRunById.mock.calls.length).toBeGreaterThan(1);
    expect(row("run-1").find(".expansion .pipeline-task-step").classes()).toContain("active");
  });

  it("does not start polling when a log stream ends after the page was left", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    wrapper!.unmount();
    wrapper = null;
    const before = callsFor("run-1");
    streams["pod-run-1"].end();
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(callsFor("run-1")).toBe(before);
  });

  it("resumes polling a run when its followed log stream fails (the row must not freeze)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    await vi.advanceTimersByTimeAsync(POLL_MS); // this poll sees the stream and pauses
    await settle();
    const paused = callsFor("run-1");

    streams["pod-run-1"].fail();
    await settle();
    expect(callsFor("run-1")).toBe(paused + 1);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await settle();
    expect(callsFor("run-1")).toBeGreaterThanOrEqual(paused + 2);
  });

  it("drops a pending log retry when the user opens the log again, so it cannot pull the pane down", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    fetchMock.mockImplementationOnce(() => Promise.resolve({ ok: false, body: null } as any)); // first fetch fails
    await openLog("run-1"); // schedules a retry in 5 s
    await openLog("run-1"); // the user opens it again: a new fetch streams
    expect(fetchMock).toHaveBeenCalledTimes(2);
    streams["pod-run-1"].push("a1\n");
    await settle();
    await vi.advanceTimersByTimeAsync(200);

    setGeometry(pane("pod-run-1"), 300); // the user scrolled up to read
    await vi.advanceTimersByTimeAsync(10 * 1000);
    await settle();
    // Before the fix the stale retry fired on the streaming log and scrolled its pane to the bottom.
    expect(pane("pod-run-1").scrollTop).toBe(300);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("still refreshes the run when its log stream ends (container finished)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    // While the log streams, the run's polling pauses.
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await settle();
    const before = callsFor("run-1");
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    await settle();
    expect(callsFor("run-1")).toBe(before);

    streams["pod-run-1"].end();
    await settle();
    expect(callsFor("run-1")).toBe(before + 1);
  });

  // PCP-28389: the followed log grew without bound and the pane re-rendered it
  // in full on every chunk, so a chatty install log froze the browser.
  const LOG_TAIL_LINES = 2000;
  const FLUSH_MS = LOG_FLUSH_MS;
  const logLines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`).join("");
  const paneLineCount = (pod: string) => (pane(pod).textContent!.match(/\n/g) || []).length;

  it("keeps only the last LOG_TAIL_LINES lines of a followed log and says it was cut (PCP-28389)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push(logLines(1, 1500)); // the initial tail is short of the cap
    await settle();
    expect(row("run-1").find(".log-truncated-banner").exists()).toBe(false);

    for (let chunk = 0; chunk < 30; chunk++) {
      streams["pod-run-1"].push(logLines(1501 + chunk * 100, 1600 + chunk * 100));
      await settle();
      await vi.advanceTimersByTimeAsync(FLUSH_MS);
    }
    // Before the fix the pane held all 4500 lines and kept growing.
    expect(paneLineCount("pod-run-1")).toBe(LOG_TAIL_LINES);
    expect(pane("pod-run-1").textContent!.startsWith("line 2501\n")).toBe(true);
    expect(pane("pod-run-1").textContent!.endsWith("line 4500\n")).toBe(true);
    expect(row("run-1").find(".log-truncated-banner").exists()).toBe(true);
  });

  it("renders the chunks that arrive within one window in one update, and the last one when the stream ends (PCP-28389)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push("first\n");
    await settle();
    expect(pane("pod-run-1").textContent).toBe("first\n");

    for (let i = 0; i < 20; i++) streams["pod-run-1"].push(`burst ${i}\n`);
    await settle();
    // Before the fix every one of these chunks re-rendered the whole pane.
    expect(pane("pod-run-1").textContent).toBe("first\n");
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(paneLineCount("pod-run-1")).toBe(21);

    streams["pod-run-1"].push("last\n");
    streams["pod-run-1"].end();
    await settle();
    expect(pane("pod-run-1").textContent!.endsWith("burst 19\nlast\n")).toBe(true);
  });

  it("does not cut lines above a user who scrolled up to read, until they are back at the bottom (PCP-28389)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push(logLines(1, 1900));
    await settle();
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 2);
    setGeometry(pane("pod-run-1"), 0); // the user scrolled up to read

    streams["pod-run-1"].push(logLines(1901, 2100)); // would cut lines 1-100
    await settle();
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 4);
    expect(pane("pod-run-1").textContent!.startsWith("line 1\n")).toBe(true);
    expect(pane("pod-run-1").textContent!.endsWith("line 1900\n")).toBe(true);

    pane("pod-run-1").scrollTop = 900; // back at the bottom
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(paneLineCount("pod-run-1")).toBe(LOG_TAIL_LINES);
    expect(pane("pod-run-1").textContent!.startsWith("line 101\n")).toBe(true);
    expect(pane("pod-run-1").textContent!.endsWith("line 2100\n")).toBe(true);
    expect(row("run-1").find(".log-truncated-banner").exists()).toBe(true);
  });

  it("shows a streaming log as plain text and highlights it once the stream ends (PCP-28389)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push("a1\n");
    await settle();
    // Before the fix every chunk re-ran the highlighter over the whole log.
    expect(pane("pod-run-1").classList.contains("log-stream")).toBe(true);
    expect(pane("pod-run-1").querySelector("code")!.textContent).toBe("a1\n");

    streams["pod-run-1"].push("a2\n");
    streams["pod-run-1"].end();
    await settle();
    expect(pane("pod-run-1").classList.contains("log-stream")).toBe(false);
    expect(pane("pod-run-1").textContent).toBe("a1\na2\n");
  });

  // The highlighted pane that replaces the plain one when the log ends: a taller scroll range.
  const setHighlightedGeometry = (pre: HTMLElement) => {
    let top = 0;
    Object.defineProperty(pre, "scrollHeight", { configurable: true, get: () => 2100 });
    Object.defineProperty(pre, "clientHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(pre, "scrollTop", { configurable: true, get: () => top, set: (value: number) => (top = value) });
  };

  it("keeps a reader's place when the ended log switches to the highlighted pane (PCP-28389)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push(logLines(1, 100));
    await settle();
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 2);
    setGeometry(pane("pod-run-1"), 450); // the user scrolled halfway up a 1000 px log with a 100 px view
    streams["pod-run-1"].end();
    await settle();
    setHighlightedGeometry(pane("pod-run-1"));
    await vi.advanceTimersByTimeAsync(200);
    // Halfway down the new pane's range, not its raw pixel offset (450).
    expect(pane("pod-run-1").scrollTop).toBe(1000);
  });

  it("keeps the tail of an ended log for a user who followed it (PCP-28389)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push(logLines(1, 100));
    await settle();
    setGeometry(pane("pod-run-1"), 900); // at the bottom
    streams["pod-run-1"].end();
    await settle();
    setHighlightedGeometry(pane("pod-run-1"));
    await vi.advanceTimersByTimeAsync(200);
    expect(pane("pod-run-1").scrollTop).toBe(2100);
  });

  it("keeps the tail when the log ends before the scroll for its last lines ran (PCP-28389)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push(logLines(1, 100));
    await settle();
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 2);
    setGeometry(pane("pod-run-1"), 900); // following the tail
    streams["pod-run-1"].push(logLines(101, 200)); // shown at once, scroll to the tail pending
    await settle();
    // Rendered: the pane grew, the pending scroll has not run yet.
    Object.defineProperty(pane("pod-run-1"), "scrollHeight", { configurable: true, get: () => 2000 });
    streams["pod-run-1"].end();
    await settle();
    setHighlightedGeometry(pane("pod-run-1"));
    await vi.advanceTimersByTimeAsync(200);
    expect(pane("pod-run-1").scrollTop).toBe(2100);
  });

  it("replaces the shown log when more than LOG_TAIL_LINES lines arrived at once, without joining a partial last line (PCP-28389)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push("partial-old-line"); // shown at once, no newline yet
    await settle();
    // Within one window: a burst longer than the tail, so the queue drops lines.
    streams["pod-run-1"].push(logLines(1, 2100));
    await settle();
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(paneLineCount("pod-run-1")).toBe(LOG_TAIL_LINES);
    expect(pane("pod-run-1").textContent!.startsWith("line 101\n")).toBe(true);
    expect(pane("pod-run-1").textContent).not.toContain("partial-old-line");
    expect(row("run-1").find(".log-truncated-banner").exists()).toBe(true);
  });

  it("holds a burst that lost lines in the queue while the user is scrolled up (PCP-28389)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push(logLines(1, 10));
    await settle();
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 2);
    setGeometry(pane("pod-run-1"), 0); // the user scrolled up to read
    streams["pod-run-1"].push(logLines(11, 2100));
    await settle();
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 2);
    expect(pane("pod-run-1").textContent).toBe(logLines(1, 10));
  });

  it("shows held lines when the log ends, even if the user is still scrolled up (PCP-28389)", async () => {
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push(logLines(1, 1900));
    await settle();
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 2);
    setGeometry(pane("pod-run-1"), 0);
    streams["pod-run-1"].push(logLines(1901, 2100));
    await settle();
    streams["pod-run-1"].end();
    await settle();
    expect(pane("pod-run-1").textContent!.endsWith("line 2100\n")).toBe(true);
    expect(paneLineCount("pod-run-1")).toBe(LOG_TAIL_LINES);
  });

  it("drops a collapsed log's pending lines, so opening it again loads it afresh (PCP-28389)", async () => {
    getTaskRunById.mockImplementation(async (id: string) => taskRunResponse(`pod-${id.replace("tr-", "")}`, SUCCEEDED));
    await mountView([makeRun("run-1", { created: "2026-10-29T11:00:00Z", children: ["tr-run-1"] })]);
    await expand("run-1");
    await openLog("run-1");
    streams["pod-run-1"].push("a\n");
    streams["pod-run-1"].push("b\n"); // waits for the next window
    await settle();

    table().vm.$emit("update:expandedRows", {});
    table().vm.$emit("rowCollapse", { data: tableRow("run-1") });
    await settle();
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 2);

    // A pending update written after the collapse would leave a stale "b" behind
    // and make the finished step's log look loaded, so it would not be fetched again.
    await expand("run-1");
    await openLog("run-1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("TaskStatusView: Instance / Tests (PCP-27736)", () => {
  const TESTED = { instance: "ins-owen-mcp-181", tests: "hub-smoke.o11y-smoke" };

  beforeEach(() => {
    // jsdom has no CSS.escape or scrollIntoView (every browser does).
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/[^\w-]/g, "\\$&") });
    Element.prototype.scrollIntoView = vi.fn();
    getPipelineById.mockImplementation(async (name: string) => makeRun(name, { created: "2026-10-29T11:00:00Z", conditions: SUCCEEDED, children: [`tr-${name}`], labels: TESTED }));
    getTaskRunById.mockImplementation(async (id: string) => taskRunResponse(`pod-${id}`, SUCCEEDED));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the instance and, on an ended run that selected tests, the Tests label", async () => {
    const runs = [
      makeRun("ended", { created: "2026-10-29T11:00:00Z", conditions: SUCCEEDED, labels: TESTED }),
      makeRun("running", { created: "2026-10-29T11:30:00Z", labels: { instance: "ins-owen-o11y-12", tests: "hub-full" } }),
      makeRun("untested", { created: "2026-10-29T10:00:00Z", conditions: SUCCEEDED, labels: { instance: "ins-a" } }),
      makeRun("older", { created: "2026-10-29T09:00:00Z", conditions: SUCCEEDED })
    ];
    getPipelineById.mockImplementation(async (name: string) => structuredClone(runs.find((run) => run.metadata.name === name)));
    await mountView(structuredClone(runs));
    const cell = (name: string) => row(name).find('[data-testid="instance-tests"]');
    expect(cell("ended").find('[data-testid="instance-name"]').text()).toBe("ins-owen-mcp-181");
    expect(cell("ended").find('[data-testid="tests-label"]').text()).toBe("Hub smoke · o11y smoke");
    // Still running: no label yet (nothing to open).
    expect(cell("running").find('[data-testid="instance-name"]').text()).toBe("ins-owen-o11y-12");
    expect(cell("running").find('[data-testid="tests-label"]').exists()).toBe(false);
    expect(cell("untested").find('[data-testid="tests-label"]').exists()).toBe(false);
    // A run from before the labels: no instance, no label.
    expect(cell("older").find('[data-testid="instance-name"]').exists()).toBe(false);
    expect(cell("older").text()).toBe("—");
  });

  it("makes every instance name as wide as the longest one on the page", async () => {
    await mountView([
      makeRun("a", { created: "2026-10-29T11:00:00Z", conditions: SUCCEEDED, labels: { instance: "ins-a" } }),
      makeRun("b", { created: "2026-10-29T10:00:00Z", conditions: SUCCEEDED, labels: { instance: "ins-owen-mcp-181" } })
    ]);
    expect((wrapper!.find("#tasks-status").element as HTMLElement).style.getPropertyValue("--instance-width")).toBe("16");
  });

  it("caps the instance width, the whole name still in the title", async () => {
    const long = `aws-${"x".repeat(50)}`;
    await mountView([makeRun("a", { created: "2026-10-29T11:00:00Z", conditions: SUCCEEDED, labels: { instance: long } })]);
    expect((wrapper!.find("#tasks-status").element as HTMLElement).style.getPropertyValue("--instance-width")).toBe("32");
    expect(row("a").find('[data-testid="instance-name"]').attributes("title")).toBe(long);
  });

  it("hides Region by default and places Instance / Tests among the default columns", async () => {
    await mountView([makeRun("a", { created: "2026-10-29T11:00:00Z", conditions: SUCCEEDED, labels: TESTED })]);
    expect(row("a").text()).not.toContain("us-west-2");
    expect(row("a").find('[data-testid="instance-tests"]').exists()).toBe(true);
  });

  it("expands the row when its Tests label is clicked and highlights its Test reports", async () => {
    await mountView([makeRun("ended", { created: "2026-10-29T11:00:00Z", conditions: SUCCEEDED, children: ["tr-ended"], labels: TESTED })]);
    expect(row("ended").find(".expansion").exists()).toBe(false);
    await row("ended").find('[data-testid="tests-label"]').trigger("click");
    await settle();
    await vi.advanceTimersByTimeAsync(400);
    await settle();
    const box = row("ended").find('.expansion [data-testid="test-reports"]');
    expect(box.attributes("data-run")).toBe("ended");
    expect(box.attributes("data-tests-selected")).toBe("true");
    expect(box.classes()).toContain("test-reports-flash");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("still highlights the box when the row's task runs take longer than 15 s to load", async () => {
    getTaskRunById.mockImplementation(
      (id: string) => new Promise((resolve) => setTimeout(() => resolve(taskRunResponse(`pod-${id}`, SUCCEEDED)), 25_000))
    );
    await mountView([makeRun("slow", { created: "2026-10-29T11:00:00Z", conditions: SUCCEEDED, children: ["tr-slow"], labels: TESTED })]);
    await row("slow").find('[data-testid="tests-label"]').trigger("click");
    await settle();
    expect(row("slow").find('.expansion [data-testid="test-reports"]').exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(26_000);
    await settle();
    await vi.advanceTimersByTimeAsync(400);
    await settle();
    expect(row("slow").find('.expansion [data-testid="test-reports"]').classes()).toContain("test-reports-flash");
  });
});
