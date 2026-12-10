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

import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import TestReportLinks from "./TestReportLinks.vue";
import utils from "../utils";
import type { TEST_REPORTS_RESPONSE } from "@/types/testReports";

vi.mock("../utils", async (importOriginal) => {
  const actual = (await importOriginal()) as { default: Record<string, unknown> };
  return { default: { ...actual.default, getTestReports: vi.fn() } };
});

const getTestReports = vi.mocked(utils.getTestReports);
const RUN = "generic-runner-gcp-98372901679-1793320866875";

const READY: TEST_REPORTS_RESPONSE = {
  state: "ready",
  reports: [
    {
      package: "tp-mcp-hub", runId: "47a2b5da", hasReport: true, hasBundle: true, href: "/cic2-ws/v1/test-report-files/tok.sig/report.html", title: "Full regression", outcome: "failed",
      counts: { passed: 934, failed: 2, flaky: 1, skipped: 39, notRun: 0, total: 976 }, durationMs: 24345917
    },
    { package: "tp-o11y-service", runId: "3622d018", hasReport: false, hasBundle: true, outcome: "incomplete", counts: { passed: 370, notRun: 26 }, durationMs: 30000 }
  ]
};

const mountIt = (finished = true, testsSelected = false) => mount(TestReportLinks, { props: { pipelineRunId: RUN, finished, testsSelected } });

beforeEach(() => {
  getTestReports.mockReset();
});

describe("TestReportLinks", () => {
  it("lists each package's report with its outcome, colored count badges and duration", async () => {
    getTestReports.mockResolvedValue(READY);
    const w = mountIt();
    await flushPromises();
    expect(getTestReports).toHaveBeenCalledWith(RUN);
    const rows = w.findAll('[data-testid="test-report"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain("MCP Hub");
    expect(rows[0].text()).toContain("tp-mcp-hub");
    expect(rows[0].find('[data-testid="test-report-outcome"]').text()).toBe("failed");
    const badges = rows[0].findAll(".count-badge");
    expect(badges.map((b) => b.text())).toEqual(["934 passed", "2 failed", "1 flaky", "39 skipped"]);
    expect(rows[0].find('[data-testid="test-report-count-passed"]').classes()).toContain("count-passed");
    expect(rows[0].find('[data-testid="test-report-count-failed"]').classes()).toContain("count-failed");
    expect(rows[0].find('[data-testid="test-report-count-flaky"]').classes()).toContain("count-flaky");
    expect(rows[0].text()).toContain("6h 45m");
    expect(rows[1].findAll(".count-badge").map((b) => b.text())).toEqual(["370 passed", "26 not run"]);
    expect(rows[1].text()).toContain("<1m");
  });

  it("counts packages, not runs, in the summary (one package can have two runs)", async () => {
    const hub = READY.reports[0];
    getTestReports.mockResolvedValue({ state: "ready", reports: [hub, { ...hub, runId: "5b1c0e77" }] });
    const w = mountIt();
    await flushPromises();
    expect(w.findAll('[data-testid="test-report"]')).toHaveLength(2);
    expect(w.find('[data-testid="test-reports-summary"]').text()).toBe("1 package");
  });

  it("shows a summary row: the failed tests on the tag, the totals as badges, the total duration, expanded by default", async () => {
    getTestReports.mockResolvedValue(READY);
    const w = mountIt();
    await flushPromises();
    expect(w.find('[data-testid="test-reports-overall"]').text()).toBe("2 failed");
    expect(w.find('[data-testid="test-reports-overall"]').classes()).toContain("outcome-fail");
    expect(w.find('[data-testid="test-reports-summary"]').text()).toBe("2 packages");
    expect(w.findAll('[data-testid="test-reports-counts"] .count-badge').map((b) => b.text())).toEqual([
      "1,304 passed",
      "2 failed",
      "1 flaky",
      "39 skipped",
      "26 not run"
    ]);
    // 6h 45m + 30s
    expect(w.find(".test-reports-head .test-report-duration").text()).toBe("6h 46m");
    const toggle = w.find('[data-testid="test-reports-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(toggle.text()).toContain("Hide");
    expect(w.find(".test-reports-body").isVisible()).toBe(true);
    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(toggle.text()).toContain("Show");
    expect((w.find(".test-reports-body").element as HTMLElement).style.display).toBe("none");
    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("true");
  });

  it("lays the summary row and the package rows on one grid, the packages indented under it (PCP-27736)", async () => {
    getTestReports.mockResolvedValue(READY);
    const w = mountIt();
    await flushPromises();
    expect(w.find(".test-reports-head").classes()).toContain("test-reports-grid");
    w.findAll('[data-testid="test-report"]').forEach((row) => {
      expect(row.classes()).toContain("test-reports-grid");
      expect(row.find(".test-report-name").exists()).toBe(true);
    });
    // The status page finds the box of a run by its name.
    expect(w.find('[data-testid="test-reports"]').attributes("data-run")).toBe(RUN);
  });

  it("colors outcomes, badges and bars from one palette", async () => {
    getTestReports.mockResolvedValue(READY);
    const w = mountIt();
    await flushPromises();
    const [hub, o11y] = w.findAll('[data-testid="test-report"]');
    expect(hub.find('[data-testid="test-report-outcome"]').classes()).toContain("outcome-fail");
    expect(o11y.find('[data-testid="test-report-outcome"]').classes()).toContain("outcome-flaky");
    expect(hub.findAll(".test-reports-bar i").map((i) => i.classes()[0])).toEqual(["seg-passed", "seg-failed", "seg-flaky", "seg-skipped"]);
  });

  it("explains a run that selected the tests but has no report", async () => {
    getTestReports.mockResolvedValue({ state: "none", reports: [] });
    const w = mountIt(true, true);
    await flushPromises();
    expect(w.find('[data-testid="test-reports"]').attributes("data-run")).toBe(RUN);
    expect(w.find('[data-testid="test-reports-empty"]').text()).toContain("the tests were selected, but the run ended before their reports were kept");
    expect(w.find('[data-testid="test-report"]').exists()).toBe(false);
  });

  it.each([
    ["ready", "the tests were selected, but the run ended before their reports were kept"],
    ["pending", "not ready yet"],
    ["error", "could not be loaded right now"],
    ["disabled", "not available on this server"]
  ] as const)("says why a run that selected the tests has no report to show (%s)", async (state, text) => {
    getTestReports.mockResolvedValue({ state, reports: [] });
    const w = mountIt(true, true);
    await flushPromises();
    expect(w.find('[data-testid="test-reports-empty"]').text()).toContain(text);
  });

  it("says the reports could not be loaded when the request fails, for a run that selected the tests", async () => {
    getTestReports.mockRejectedValue(new Error("network"));
    const w = mountIt(true, true);
    await flushPromises();
    expect(w.find('[data-testid="test-reports-empty"]').text()).toContain("could not be loaded right now");
  });

  it.each([
    [[{ outcome: "passed", counts: { passed: 3 } }, { outcome: "passed", counts: { passed: 4 } }], "passed"],
    [[{ outcome: "incomplete", counts: { passed: 3 } }, { outcome: "passed", counts: { passed: 4 } }], "incomplete"],
    [[{ outcome: "failed" }], "failed"],
  ])("the strip's tag without failed tests reads the worst outcome (%#)", async (rows, label) => {
    getTestReports.mockResolvedValue({ state: "ready", reports: rows.map((r, i) => ({ package: `p${i}`, runId: `r${i}`, hasReport: true, hasBundle: true, ...r })) });
    const w = mountIt();
    await flushPromises();
    expect(w.find('[data-testid="test-reports-overall"]').text()).toBe(label);
  });

  it("links report.html in a new tab and the bundle as a download, through the webui", async () => {
    getTestReports.mockResolvedValue(READY);
    const w = mountIt();
    await flushPromises();
    const open = w.find('[data-testid="test-report-open"]');
    // The signed link the server handed out (no session cookie is needed under it).
    expect(open.attributes("href")).toBe("/cic2-ws/v1/test-report-files/tok.sig/report.html");
    expect(open.attributes("target")).toBe("_blank");
    expect(open.attributes("rel")).toContain("noopener");
    const download = w.findAll('[data-testid="test-report-download"]')[0];
    expect(download.attributes("href")).toBe(`/cic2-ws/v1/pipelineruns/${RUN}/test-report-bundles/tp-mcp-hub/47a2b5da`);
    expect(download.attributes("download")).toBe("tp-mcp-hub-47a2b5da.tar.gz");
    expect(download.text()).toBe("Download");
    expect(open.text()).toBe("Open report");
  });

  it("has no 'Open report' for a report without report.html (an older console), but still the download", async () => {
    getTestReports.mockResolvedValue(READY);
    const w = mountIt();
    await flushPromises();
    const o11y = w.findAll('[data-testid="test-report"]')[1];
    expect(o11y.find('[data-testid="test-report-open"]').exists()).toBe(false);
    expect(o11y.find('[data-testid="test-report-download"]').exists()).toBe(true);
  });

  it("asks nothing and shows nothing while the run is still going, then loads once it has finished", async () => {
    getTestReports.mockResolvedValue(READY);
    const w = mountIt(false);
    await flushPromises();
    expect(getTestReports).not.toHaveBeenCalled();
    expect(w.find('[data-testid="test-reports"]').exists()).toBe(false);
    await w.setProps({ finished: true });
    await flushPromises();
    expect(getTestReports).toHaveBeenCalledTimes(1);
    expect(w.findAll('[data-testid="test-report"]')).toHaveLength(2);
  });

  it.each(["none", "disabled", "error", "pending"] as const)("renders nothing when the state is %s", async (state) => {
    getTestReports.mockResolvedValue({ state, reports: [] });
    const w = mountIt();
    await flushPromises();
    expect(w.find('[data-testid="test-reports"]').exists()).toBe(false);
  });

  it("renders nothing when the request fails", async () => {
    getTestReports.mockRejectedValue(new Error("network"));
    const w = mountIt();
    await flushPromises();
    expect(w.find('[data-testid="test-reports"]').exists()).toBe(false);
  });

  it("encodes the package and run id in the links", async () => {
    getTestReports.mockResolvedValue({ state: "ready", reports: [{ package: "p.1", runId: "a_b-c", hasReport: false, hasBundle: true }] });
    const w = mountIt();
    await flushPromises();
    expect(w.find('[data-testid="test-report-download"]').attributes("href")).toBe(`/cic2-ws/v1/pipelineruns/${RUN}/test-report-bundles/p.1/a_b-c`);
    expect(w.find('[data-testid="test-report-open"]').exists()).toBe(false);
  });
});
