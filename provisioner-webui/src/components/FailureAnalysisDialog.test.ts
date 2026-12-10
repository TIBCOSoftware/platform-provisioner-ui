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

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises, enableAutoUnmount } from "@vue/test-utils";
import FailureAnalysisDialog from "./FailureAnalysisDialog.vue";
import utils from "../utils";
import type { FAILURE_ANALYSIS_RESPONSE } from "@/types/failureAnalysis";

vi.mock("../utils", () => ({
  default: {
    getFailureAnalysis: vi.fn()
  }
}));

const getFailureAnalysis = vi.mocked(utils.getFailureAnalysis);

// Unmount every dialog after its test: the cited-line marking polls on a timer,
// and a still-mounted dialog would let it run after the jsdom environment is
// torn down ("document is not defined" as an unhandled rejection).
enableAutoUnmount(afterEach);

const STEP = { taskRun: "tr-runner", pod: "p-runner", container: "step-generic-runner" };

const READY: FAILURE_ANALYSIS_RESPONSE = {
  state: "ready",
  step: STEP,
  analysis: {
    category: "capacity",
    transient: true,
    complete: true,
    confidence: 0.99,
    confidenceBand: "high",
    error: "create-ubuntu-instance could not create VM ins-sneha-latest.",
    rootCause: "Google Compute Engine reported a stockout of n2d-standard-16 capacity in us-central1-b.",
    recommendations: ["Retry in another zone."],
    notInLog: [],
    bandReasons: [],
    causeEvidence: 1,
    model: "gpt-6-sol",
    analyzerVersion: "1.1.0",
    evidence: [
      { file: "pipeline.log", line: 6, text: "not found in the pod log", why: "Identifies the instance." },
      {
        file: "pipeline.log",
        line: 31,
        text: "    reason: stockout",
        why: "GCE classifies the failure as a stockout.",
        logLine: "    reason: stockout",
        context: { start: 3, line: 5, lines: ["ERROR: (gcloud.compute.instances.create)", "  - code: ZONE_RESOURCE_POOL_EXHAUSTED", "    reason: stockout"] }
      }
    ]
  }
};

const mountDialog = (props = {}, options: { attachTo?: HTMLElement } = {}) =>
  mount(FailureAnalysisDialog, {
    ...options,
    props: { visible: true, runName: "generic-runner-gcp-1-1", ...props },
    global: {
      stubs: {
        Dialog: { template: '<div v-if="$attrs.visible" class="dialog"><slot name="header" /><slot /><slot name="footer" /></div>', inheritAttrs: true },
        Button: { template: '<button v-bind="$attrs" @click="$emit(\'click\')">{{ $attrs.label }}</button>', inheritAttrs: false },
        Tag: { template: '<span class="tag">{{ $attrs.value }}</span>', inheritAttrs: false },
        // The log renderer, reduced to the <pre> it produces.
        VCodeBlock: { template: '<pre class="code-block">{{ $attrs.code }}</pre>', inheritAttrs: false }
      }
    }
  });

describe("FailureAnalysisDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the analysis: badges, root cause, recommendations and footer", async () => {
    getFailureAnalysis.mockResolvedValue(READY);
    const wrapper = mountDialog();
    await flushPromises();

    expect(getFailureAnalysis).toHaveBeenCalledWith("generic-runner-gcp-1-1");
    const badges = wrapper.find('[data-testid="analysis-badges"]').text();
    expect(badges).toContain("capacity");
    expect(badges).toContain("transient");
    expect(badges).toContain("confidence high · 0.99");
    expect(badges).not.toContain("incomplete");
    expect(wrapper.find('[data-testid="analysis-root-cause"]').text()).toContain("stockout of n2d-standard-16");
    expect(wrapper.find('[data-testid="analysis-recommendations"]').text()).toContain("Retry in another zone.");
    expect(wrapper.text()).toContain("AI-generated, unverified");
    expect(wrapper.text()).toContain("model gpt-6-sol");
    expect(wrapper.text()).toContain("analyzer 1.1.0");
  });

  it("marks the cause line and only offers 'Show in log' for located evidence", async () => {
    getFailureAnalysis.mockResolvedValue(READY);
    const wrapper = mountDialog();
    await flushPromises();

    const items = wrapper.findAll(".evidence-item");
    expect(items).toHaveLength(2);
    expect(items[0].classes()).not.toContain("cause");
    expect(items[0].find('[data-testid="show-in-log"]').exists()).toBe(false);
    expect(items[1].classes()).toContain("cause");
  });

  it("renders evidence with the log renderer and marks the cited line", async () => {
    getFailureAnalysis.mockResolvedValue(READY);
    const wrapper = mountDialog({}, { attachTo: document.body });
    await flushPromises();

    const items = wrapper.findAll(".evidence-item");
    // Located evidence: its log context, with only the cited line marked.
    await vi.waitFor(() => expect(items[1].find("mark.evidence-hit").exists()).toBe(true));
    expect(items[1].find("pre").text()).toContain("ZONE_RESOURCE_POOL_EXHAUSTED");
    expect(items[1].findAll("mark")).toHaveLength(1);
    expect(items[1].find("mark.evidence-hit").element.textContent).toBe("    reason: stockout");
    // Unlocated evidence: its own text, as the single (marked) line.
    expect(items[0].find("mark.evidence-hit").element.textContent).toBe("not found in the pod log");
  });

  it("emits show-in-log with the step and raw line, then closes", async () => {
    getFailureAnalysis.mockResolvedValue(READY);
    const wrapper = mountDialog();
    await flushPromises();

    await wrapper.find('[data-testid="show-in-log"]').trigger("click");
    expect(wrapper.emitted("show-in-log")?.[0]).toEqual([{ pod: "p-runner", container: "step-generic-runner", logLine: "    reason: stockout" }]);
    expect(wrapper.emitted("update:visible")?.[0]).toEqual([false]);
  });

  it("flags an incomplete analysis", async () => {
    getFailureAnalysis.mockResolvedValue({ ...READY, analysis: { ...READY.analysis!, complete: false } });
    const wrapper = mountDialog();
    await flushPromises();
    expect(wrapper.find('[data-testid="analysis-badges"]').text()).toContain("incomplete");
  });

  it("falls back to the last error lines when there is no analysis", async () => {
    getFailureAnalysis.mockResolvedValue({ state: "none", step: STEP, errorLines: ["ERROR: boom", "run.sh error"], errorJumpLine: "run.sh error" });
    const wrapper = mountDialog();
    await flushPromises();

    expect(wrapper.find('[data-testid="analysis-fallback"]').text()).toBe("No AI analysis was recorded for this run.");
    expect(wrapper.find('[data-testid="error-lines"] pre').text()).toBe("ERROR: boom\nrun.sh error");
    await wrapper.find("button").trigger("click");
    expect(wrapper.emitted("show-in-log")?.[0]).toEqual([{ pod: "p-runner", container: "step-generic-runner", logLine: "run.sh error" }]);
  });

  it("explains when the feature is off on the server", async () => {
    getFailureAnalysis.mockResolvedValue({ state: "disabled", step: null, errorLines: [] });
    const wrapper = mountDialog();
    await flushPromises();
    expect(wrapper.find('[data-testid="analysis-fallback"]').text()).toBe("AI failure analysis is not available on this server.");
    expect(wrapper.find("button").exists()).toBe(false);
  });

  it("shows the server message when loading fails", async () => {
    getFailureAnalysis.mockRejectedValue({ response: { data: { message: "Forbidden" } } });
    const wrapper = mountDialog();
    await flushPromises();
    expect(wrapper.find('[role="alert"]').text()).toBe("Forbidden");
  });

  it("drops a late response for a run the dialog no longer shows", async () => {
    let resolveFirst: (v: FAILURE_ANALYSIS_RESPONSE) => void = () => {};
    getFailureAnalysis
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce({ state: "none", step: STEP, errorLines: ["ERROR: run B"] });
    const wrapper = mountDialog({ runName: "run-a" });
    await wrapper.setProps({ runName: "run-b" });
    await flushPromises();
    resolveFirst(READY);
    await flushPromises();

    expect(wrapper.find('[data-testid="analysis-fallback"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("ERROR: run B");
    expect(wrapper.find('[data-testid="analysis-badges"]').exists()).toBe(false);
  });

  it("offers no jump for fallback lines without a whole jump target", async () => {
    getFailureAnalysis.mockResolvedValue({ state: "none", step: STEP, errorLines: ["ERROR: " + "x".repeat(2000)] });
    const wrapper = mountDialog();
    await flushPromises();
    expect(wrapper.find('[data-testid="error-lines"]').exists()).toBe(true);
    expect(wrapper.find("button").exists()).toBe(false);
  });

  it("marks the cited lines again when the dialog reopens on the same run", async () => {
    getFailureAnalysis.mockResolvedValue(READY);
    const wrapper = mountDialog({}, { attachTo: document.body });
    await flushPromises();
    await vi.waitFor(() => expect(wrapper.findAll("mark.evidence-hit").length).toBe(2));

    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    await flushPromises();
    await vi.waitFor(() => expect(wrapper.findAll("mark.evidence-hit").length).toBe(2));
  });

  it("keeps only the latest response when the same run is opened again (A, B, A)", async () => {
    let rejectFirstA: (e: unknown) => void = () => {};
    getFailureAnalysis
      .mockImplementationOnce(() => new Promise((_, reject) => (rejectFirstA = reject)))
      .mockResolvedValueOnce({ state: "none", step: STEP, errorLines: ["ERROR: run B"], errorJumpLine: "ERROR: run B" })
      .mockResolvedValueOnce(READY);
    const wrapper = mountDialog({ runName: "run-a" });
    await wrapper.setProps({ runName: "run-b" });
    await flushPromises();
    await wrapper.setProps({ runName: "run-a" });
    await flushPromises();
    expect(wrapper.find('[data-testid="analysis-root-cause"]').exists()).toBe(true);

    // The first, older request for run-a fails late: it must not replace the result.
    rejectFirstA({ response: { data: { message: "stale failure" } } });
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="analysis-root-cause"]').exists()).toBe(true);
  });

  it("loads again on reopen after an error-state response", async () => {
    getFailureAnalysis
      .mockResolvedValueOnce({ state: "error", step: STEP, errorLines: [], message: "The failure analysis could not be read." })
      .mockResolvedValueOnce(READY);
    const wrapper = mountDialog();
    await flushPromises();
    expect(wrapper.find('[data-testid="analysis-fallback"]').text()).toBe("The failure analysis could not be read.");

    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    await flushPromises();
    expect(getFailureAnalysis).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-testid="analysis-root-cause"]').exists()).toBe(true);
  });

  it("does not load while hidden, and loads on every open (a result may have been partial)", async () => {
    getFailureAnalysis.mockResolvedValue(READY);
    const wrapper = mountDialog({ visible: false });
    await flushPromises();
    expect(getFailureAnalysis).not.toHaveBeenCalled();

    await wrapper.setProps({ visible: true });
    await flushPromises();
    await wrapper.setProps({ visible: false });
    await flushPromises();
    expect(getFailureAnalysis).toHaveBeenCalledTimes(1);
    await wrapper.setProps({ visible: true });
    await flushPromises();
    expect(getFailureAnalysis).toHaveBeenCalledTimes(2);

    await wrapper.setProps({ runName: "other-run" });
    await flushPromises();
    expect(getFailureAnalysis).toHaveBeenCalledTimes(3);
    expect(getFailureAnalysis).toHaveBeenLastCalledWith("other-run");
  });
});
