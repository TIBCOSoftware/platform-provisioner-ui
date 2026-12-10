<!--
  - Copyright © 2026. Cloud Software Group, Inc.
  - Licensed under the Apache License, Version 2.0 (the "License");
  - you may not use this file except in compliance with the License.
  - You may obtain a copy of the License at
  -
  -     http://www.apache.org/licenses/LICENSE-2.0
  -
  - Unless required by applicable law or agreed to in writing, software
  - distributed under the License is distributed on an "AS IS" BASIS,
  - WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  - See the License for the specific language governing permissions and
  - limitations under the License.
  -->

<!--
  Post-install test reports of a deployment (PCP-27522), in the expanded status-page row.
  One grid for the summary row (overall result, totals, a stacked bar, total duration) and the
  package rows under it (outcome, bar, colored count badges, duration, Open report / Download),
  so the bars and durations line up (PCP-27736). Loaded once the run has finished (the pipeline
  uploads them before it ends); renders nothing while it runs or when the feature is off. A run
  that selected the tests but has no report gets one line that says so.
-->
<template>
  <div v-if="reports.length" class="test-reports" :data-run="pipelineRunId" data-testid="test-reports">
    <div class="test-reports-grid test-reports-head">
      <div>
        <div class="test-reports-title">Test reports</div>
        <div class="test-reports-sub" data-testid="test-reports-summary">{{ packagesText }}</div>
      </div>
      <div><span :class="['outcome', `outcome-${overall.tone}`]" data-testid="test-reports-overall">{{ overall.label }}</span></div>
      <div class="test-reports-tests">
        <span class="test-reports-bar" aria-hidden="true">
          <i v-for="seg in segments(totals)" :key="seg.key" :class="`seg-${seg.key}`" :style="{ width: `${seg.pct}%` }"></i>
        </span>
        <span class="test-report-counts" data-testid="test-reports-counts">
          <span v-for="b in badges(totals)" :key="b.key" :class="['count-badge', `count-${b.key}`]">{{ b.text }}</span>
        </span>
      </div>
      <div class="test-report-duration">{{ totalDurationMs ? formatDuration(totalDurationMs) : "" }}</div>
      <div class="test-reports-toggle-cell">
        <button type="button" class="test-reports-toggle" :aria-expanded="expanded" data-testid="test-reports-toggle" @click="expanded = !expanded">
          {{ expanded ? "Hide" : "Show" }}
          <i :class="expanded ? 'bi bi-chevron-up' : 'bi bi-chevron-down'"></i>
        </button>
      </div>
    </div>

    <div v-show="expanded" class="test-reports-body">
      <div v-for="r in reports" :key="`${r.package}/${r.runId}`" class="test-reports-grid test-report" data-testid="test-report">
        <div class="test-report-name">
          <span class="test-report-label">{{ displayName(r.package) }}</span>
          <span class="test-report-package">{{ r.package }}</span>
        </div>
        <div>
          <span v-if="r.outcome" :class="['outcome', `outcome-${outcomeTone(r.outcome)}`]" data-testid="test-report-outcome">{{ r.outcome }}</span>
        </div>
        <div class="test-reports-tests">
          <span v-if="r.counts" class="test-reports-bar" aria-hidden="true">
            <i v-for="seg in segments(r.counts)" :key="seg.key" :class="`seg-${seg.key}`" :style="{ width: `${seg.pct}%` }"></i>
          </span>
          <span class="test-report-counts" data-testid="test-report-counts">
            <span v-for="b in badges(r.counts)" :key="b.key" :class="['count-badge', `count-${b.key}`]" :data-testid="`test-report-count-${b.key}`">
              {{ b.text }}
            </span>
          </span>
        </div>
        <div class="test-report-duration">{{ r.durationMs ? formatDuration(r.durationMs) : "" }}</div>
        <div class="test-report-actions">
          <a
            v-if="r.hasReport && r.href"
            class="p-button p-component p-button-outlined p-button-sm"
            :href="r.href"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="test-report-open"
          >
            <i class="bi bi-box-arrow-up-right"></i><span>Open report</span>
          </a>
          <a
            v-if="r.hasBundle"
            class="p-button p-component p-button-text p-button-sm"
            :href="utils.testReportBundleUrl(pipelineRunId, r.package, r.runId)"
            :download="`${r.package}-${r.runId}.tar.gz`"
            title="Download the whole report (.tar.gz)"
            data-testid="test-report-download"
          >
            <i class="bi bi-download"></i><span>Download</span>
          </a>
        </div>
      </div>
    </div>
  </div>
  <div v-else-if="testsSelected && emptyText" class="test-reports" :data-run="pipelineRunId" data-testid="test-reports">
    <div class="test-reports-head test-reports-head-only">
      <div class="test-reports-title">Test reports</div>
    </div>
    <div class="test-reports-empty" data-testid="test-reports-empty">
      {{ emptyText }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import utils from "@/utils";
import type { TEST_REPORT, TEST_REPORT_COUNTS, TEST_REPORTS_RESPONSE, TEST_REPORTS_STATE } from "@/types/testReports";

const props = defineProps<{
  pipelineRunId: string;
  // The run has finished: only then are its reports final and worth asking for.
  finished: boolean;
  // The run selected the post-install tests (its tests label): then no report is worth a line.
  testsSelected?: boolean;
}>();

const reports = ref<TEST_REPORT[]>([]);
const state = ref<TEST_REPORTS_STATE | "">("");
const expanded = ref(true);
let requested = false;

const load = () => {
  if (requested || !props.finished) {
    return;
  }
  requested = true;
  utils
    .getTestReports(props.pipelineRunId)
    .then((res: TEST_REPORTS_RESPONSE) => {
      reports.value = res?.state === "ready" && Array.isArray(res.reports) ? res.reports : [];
      state.value = res?.state || "";
      // "error" (S3 trouble) and "none" (a late upload) are asked again next time the row opens.
      if (res?.state !== "ready") {
        requested = false;
      }
    })
    .catch(() => {
      state.value = "error";
      // Not fatal: the row simply shows no reports; the next expand retries.
      requested = false;
    });
};

onMounted(load);
watch(() => props.finished, load);

// The packages the auto-runs use today; any other shows its id.
const DISPLAY_NAMES: Record<string, string> = { "tp-mcp-hub": "MCP Hub", "tp-o11y-service": "o11y-service" };
const displayName = (pkg: string) => DISPLAY_NAMES[pkg] || pkg;

// One palette for outcomes, badges and bars: pass green, fail red, flaky amber, skip grey.
const outcomeTone = (outcome: string) => ({ passed: "pass", failed: "fail", error: "fail", incomplete: "flaky" })[outcome] || "skip";

// Badge order and words; "notRun" reads "not run".
const COUNT_KEYS = ["passed", "failed", "flaky", "skipped", "notRun"] as const;
type COUNT_KEY = (typeof COUNT_KEYS)[number];
const word = (k: COUNT_KEY) => (k === "notRun" ? "not run" : k);
const num = (c: TEST_REPORT_COUNTS | undefined, k: COUNT_KEY) => (typeof c?.[k] === "number" ? (c[k] as number) : 0);

/** The non-zero counts, as colored badges: "934 passed", "2 failed", ... */
const badges = (c?: TEST_REPORT_COUNTS) =>
  COUNT_KEYS.filter((k) => num(c, k) > 0).map((k) => ({ key: k, text: `${num(c, k).toLocaleString("en-US")} ${word(k)}` }));

/** The stacked bar: each non-zero count's share of their sum. */
const segments = (c?: TEST_REPORT_COUNTS) => {
  const sum = COUNT_KEYS.reduce((s, k) => s + num(c, k), 0);
  return sum ? COUNT_KEYS.filter((k) => num(c, k) > 0).map((k) => ({ key: k, pct: (num(c, k) / sum) * 100 })) : [];
};

const totals = computed<TEST_REPORT_COUNTS>(() => {
  const t: TEST_REPORT_COUNTS = {};
  for (const k of COUNT_KEYS) {
    t[k] = reports.value.reduce((s, r) => s + num(r.counts, k), 0);
  }
  return t;
});

/** The summary's tag: the failed tests when any, else the worst outcome. */
const overall = computed(() => {
  const failed = num(totals.value, "failed");
  if (failed > 0) {
    return { label: `${failed.toLocaleString("en-US")} failed`, tone: "fail" };
  }
  const outcomes = reports.value.map((r) => r.outcome);
  for (const o of ["failed", "error", "incomplete", "cancelled"]) {
    if (outcomes.includes(o)) {
      return { label: o, tone: outcomeTone(o) };
    }
  }
  return outcomes.length && outcomes.every((o) => o === "passed") ? { label: "passed", tone: "pass" } : { label: "done", tone: "skip" };
});

/** "2 packages": distinct packages, a package can have more than one run. */
const packagesText = computed(() => {
  const n = new Set(reports.value.map((r) => r.package)).size;
  return `${n} ${n === 1 ? "package" : "packages"}`;
});

// A run that selected the tests always gets a line in the box (its Tests label opens it):
// why there is no report to show.
const EMPTY_TEXT: Record<TEST_REPORTS_STATE, string> = {
  none: "No test report was uploaded for this run: the tests were selected, but the run ended before their reports were kept (see the log below).",
  ready: "No test report was uploaded for this run: the tests were selected, but the run ended before their reports were kept (see the log below).",
  pending: "The test reports are not ready yet. Open the row again in a moment.",
  error: "The test reports could not be loaded right now. Open the row again to retry.",
  disabled: "Test reports are not available on this server."
};
const emptyText = computed(() => (state.value && !reports.value.length ? EMPTY_TEXT[state.value] : ""));

const totalDurationMs = computed(() => reports.value.reduce((s, r) => s + (typeof r.durationMs === "number" ? r.durationMs : 0), 0));

/** "6h 45m", "48m", "<1m". */
const formatDuration = (ms: number) => {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) {
    return "<1m";
  }
  const h = Math.floor(minutes / 60);
  return h ? `${h}h ${minutes % 60}m` : `${minutes}m`;
};
</script>

<style scoped>
.test-reports {
  /* One palette for outcome tags, count badges and bars: tinted background, colored border and text. */
  --tr-pass: #16a34a;
  --tr-pass-bg: #f0fdf4;
  --tr-pass-bd: #bbf7d0;
  /* Text is a shade darker than the bars: 4.5:1 or more on the tinted backgrounds. */
  --tr-pass-text: #15803d;
  --tr-fail: #dc2626;
  --tr-fail-bg: #fef2f2;
  --tr-fail-bd: #fecaca;
  --tr-fail-text: #b91c1c;
  --tr-flaky: #d97706;
  --tr-flaky-bg: #fffbeb;
  --tr-flaky-bd: #fde68a;
  --tr-flaky-text: #b45309;
  --tr-skip: #94a3b8;
  --tr-skip-text: #475569;
  --tr-skip-bg: #f8fafc;
  --tr-skip-bd: #e2e8f0;
  --tr-notrun: #cbd5e1;
  --tr-track: #eef2f7;
  --tr-guide: #cbd5e1;

  margin-bottom: 1rem;
  background: var(--p-surface-0, #fff);
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  overflow: hidden;
}
/* Set by the status page when the row's Tests label opens the box. */
.test-reports-flash {
  animation: test-reports-flash 1.2s ease-out;
}
@keyframes test-reports-flash {
  from {
    box-shadow: 0 0 0 3px #93c5fd;
  }
  to {
    box-shadow: 0 0 0 0 transparent;
  }
}
/* The summary row and every package row share these columns, so the bars and durations line up. */
.test-reports-grid {
  display: grid;
  grid-template-columns: 200px 92px minmax(260px, 1fr) 64px 220px;
  column-gap: 16px;
  align-items: center;
  padding: 10px 14px;
}
.test-reports-head {
  background: #f1f5f9;
  border-bottom: 1px solid #e2e8f0;
}
.test-reports-head-only {
  padding: 10px 14px;
}
.test-reports-title {
  font-weight: 700;
  color: #0f172a;
}
.test-reports-sub {
  color: var(--p-text-muted-color, #64748b);
  font-size: 0.88em;
  margin-top: 2px;
}
.test-reports-toggle-cell {
  text-align: right;
}
.test-reports-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 2px 4px;
  border: 0;
  background: none;
  font: inherit;
  font-size: 0.93em;
  color: var(--p-text-muted-color, #64748b);
  cursor: pointer;
}
.test-reports-toggle:hover {
  color: var(--p-primary-color, #1565c0);
}
.test-reports-toggle:focus-visible {
  outline: 2px solid var(--p-primary-color, #769fcd);
  outline-offset: 2px;
}
.test-report + .test-report {
  border-top: 1px solid #eef2f7;
}
.test-report:hover {
  background: #fafcff;
}
.test-reports-empty {
  padding: 12px 14px;
  color: #475569;
}
.test-report-name {
  display: flex;
  flex-direction: column;
  min-width: 0;
  /* A package sits under the summary: indented, with a tree guide. */
  position: relative;
  padding-left: 26px;
}
.test-report-name::before {
  content: "";
  position: absolute;
  left: 8px;
  top: -11px;
  bottom: 50%;
  width: 10px;
  border-left: 1px solid var(--tr-guide);
  border-bottom: 1px solid var(--tr-guide);
  border-bottom-left-radius: 4px;
}
.test-report:not(:last-child) .test-report-name::after {
  content: "";
  position: absolute;
  left: 8px;
  top: 50%;
  bottom: -11px;
  border-left: 1px solid var(--tr-guide);
}
.test-report-label {
  font-weight: 600;
  color: #0f172a;
}
.test-report-package {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.86em;
  color: var(--p-text-muted-color, #64748b);
}
.test-reports-tests {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.test-report-counts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.outcome,
.count-badge {
  display: inline-flex;
  align-items: center;
  border: 1px solid;
  border-radius: 10px;
  font-size: 12px;
  white-space: nowrap;
}
.outcome {
  padding: 2px 10px;
  font-weight: 700;
}
.count-badge {
  padding: 1px 8px;
  font-weight: 600;
}
.outcome-pass,
.count-passed {
  color: var(--tr-pass-text);
  background: var(--tr-pass-bg);
  border-color: var(--tr-pass-bd);
}
.outcome-fail,
.count-failed {
  color: var(--tr-fail-text);
  background: var(--tr-fail-bg);
  border-color: var(--tr-fail-bd);
}
.outcome-flaky,
.count-flaky {
  color: var(--tr-flaky-text);
  background: var(--tr-flaky-bg);
  border-color: var(--tr-flaky-bd);
}
.outcome-skip,
.count-skipped,
.count-notRun {
  color: var(--tr-skip-text);
  background: var(--tr-skip-bg);
  border-color: var(--tr-skip-bd);
}
.test-report-duration {
  color: var(--p-text-muted-color, #64748b);
  text-align: right;
  white-space: nowrap;
}
.test-report-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.35rem;
  white-space: nowrap;
}
.test-report-actions .p-button {
  gap: 0.4rem;
  text-decoration: none;
}
.test-reports-bar {
  display: flex;
  height: 8px;
  border-radius: 4px;
  overflow: hidden;
  background: var(--tr-track);
}
.test-reports-bar i {
  display: block;
  height: 100%;
}
.seg-passed {
  background: var(--tr-pass);
}
.seg-failed {
  background: var(--tr-fail);
}
.seg-flaky {
  background: var(--tr-flaky);
}
.seg-skipped {
  background: var(--tr-skip);
}
.seg-notRun {
  background: var(--tr-notrun);
}
@media (max-width: 960px) {
  .test-reports-grid {
    grid-template-columns: 1fr auto;
  }
}
</style>
