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
<template>
  <Dialog
    :visible="visible"
    @update:visible="emit('update:visible', $event)"
    :modal="true"
    :closable="true"
    :dismissableMask="true"
    :style="{ width: '860px', maxWidth: '95vw' }"
  >
    <template #header>
      <div class="fa-header">
        <div class="fa-icon"><i class="bi bi-exclamation-octagon"></i></div>
        <div>
          <span class="p-dialog-title">Failure analysis</span>
          <div class="run-name">{{ runName }}</div>
          <div v-if="analysis" class="badges" data-testid="analysis-badges">
            <span class="pill" :class="categoryPill(analysis.category, analysis.confidenceBand)"><i :class="categoryIcon(analysis.category)"></i>{{ analysis.category }}</span>
            <span v-if="analysis.transient === true" class="pill pill-info"><i class="bi bi-arrow-repeat"></i>transient</span>
            <span v-else-if="analysis.transient === false" class="pill pill-muted">not transient</span>
            <span v-if="analysis.confidenceBand" class="pill" :class="bandPill(analysis.confidenceBand)"><i class="bi bi-shield-check"></i>{{ confidenceLabel }}</span>
            <span v-if="analysis.complete === false" class="pill pill-warn"><i class="bi bi-exclamation-triangle"></i>incomplete</span>
          </div>
        </div>
      </div>
    </template>

    <div ref="root" class="failure-analysis" data-testid="failure-analysis">
      <div v-if="loading" class="is-loading" role="status">
        <i class="bi bi-arrow-repeat spin-icon"></i>
        <span>Loading...</span>
      </div>

      <div v-else-if="loadError" class="callout callout-danger" role="alert">{{ loadError }}</div>

      <template v-else-if="analysis">
        <div v-if="analysis.rootCause" class="callout callout-warn">
          <div class="callout-title">Root cause</div>
          <div data-testid="analysis-root-cause">{{ analysis.rootCause }}</div>
        </div>

        <section v-if="analysis.error">
          <h4>Error</h4>
          <div class="error-box">{{ analysis.error }}</div>
        </section>

        <section v-if="analysis.recommendations.length">
          <h4>Recommendations</h4>
          <div data-testid="analysis-recommendations" class="items">
            <div v-for="(rec, i) in analysis.recommendations" :key="i" class="item">
              <i class="bi bi-lightbulb item-icon item-icon-ok"></i>
              <div>{{ rec }}</div>
            </div>
          </div>
        </section>

        <section v-if="analysis.notInLog.length">
          <h4>Not shown in the log</h4>
          <div class="items">
            <div v-for="(item, i) in analysis.notInLog" :key="i" class="item">
              <i class="bi bi-question-circle item-icon"></i>
              <div>{{ item }}</div>
            </div>
          </div>
        </section>

        <details v-if="analysis.evidence.length" class="evidence" data-testid="analysis-evidence">
          <summary>
            <span><i class="bi bi-chevron-right chevron"></i>Evidence <span class="count">({{ analysis.evidence.length }})</span></span>
            <span v-if="analysis.causeEvidence !== null" class="hint">cause line marked</span>
          </summary>
          <div v-for="(ev, i) in analysis.evidence" :key="i" class="evidence-item" :class="{ cause: analysis.causeEvidence === i }">
            <div class="evidence-head">
              <span v-if="analysis.causeEvidence === i" class="pill pill-danger">cause</span>
              <span class="evidence-why">{{ ev.why }}</span>
              <Button
                v-if="ev.logLine && step"
                size="small"
                text
                icon="bi bi-box-arrow-in-down-right"
                label="Show in log"
                data-testid="show-in-log"
                @click="showInLog(ev.logLine)"
              />
            </div>
            <!-- Same log renderer as the status page's log pane; the cited line is marked after render. -->
            <div
              v-if="ev.context || ev.text"
              class="evidence-log"
              :data-hit-line="ev.context ? ev.context.line - ev.context.start : 0"
              :data-hit-text="ev.context ? ev.context.lines[ev.context.line - ev.context.start] : ev.text"
            >
              <VCodeBlock :prismjs="true" lang="log" theme="tomorrow" :code="ev.context ? ev.context.lines.join('\n') : ev.text" />
            </div>
          </div>
        </details>
      </template>

      <template v-else-if="response">
        <div class="callout callout-info" data-testid="analysis-fallback">{{ fallbackMessage }}</div>
        <section v-if="response.errorLines?.length">
          <div class="section-head">
            <h4>Last error lines</h4>
            <Button
              v-if="step && response.errorJumpLine"
              size="small"
              text
              icon="bi bi-box-arrow-in-down-right"
              label="Show in log"
              @click="showInLog(response.errorJumpLine)"
            />
          </div>
          <div class="evidence-log" data-testid="error-lines">
            <VCodeBlock :prismjs="true" lang="log" theme="tomorrow" :code="response.errorLines.join('\n')" />
          </div>
        </section>
      </template>
    </div>

    <template v-if="analysis" #footer>
      <div class="analysis-footer">
        <i class="bi bi-stars"></i>
        <span>AI-generated, unverified<span v-if="analysis.model"> · model {{ analysis.model }}</span><span v-if="analysis.analyzerVersion"> · analyzer {{ analysis.analyzerVersion }}</span></span>
      </div>
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import Dialog from "primevue/dialog";
import Button from "primevue/button";
import VCodeBlock from "@wdns/vue-code-block";
import utils from "@/utils";
import { categoryIcon, categoryTone, lineRange, logTextRoot, markRange, waitFor } from "@/failureAnalysis";
import type { FAILURE_ANALYSIS_RESPONSE, LOG_JUMP } from "@/types/failureAnalysis";

const props = defineProps<{
  visible: boolean;
  runName: string;
}>();

const emit = defineEmits<{
  (e: "update:visible", value: boolean): void;
  (e: "show-in-log", value: LOG_JUMP): void;
}>();

const loading = ref(false);
const loadError = ref("");
const response = ref<FAILURE_ANALYSIS_RESPONSE | null>(null);

const analysis = computed(() => (response.value?.state === "ready" ? response.value.analysis || null : null));
const step = computed(() => response.value?.step || null);

const confidenceLabel = computed(() => {
  const a = analysis.value;
  if (!a?.confidenceBand) return "";
  return typeof a.confidence === "number" ? `confidence ${a.confidenceBand} · ${a.confidence}` : `confidence ${a.confidenceBand}`;
});

const fallbackMessage = computed(() => {
  switch (response.value?.state) {
    case "none":
      return "No AI analysis was recorded for this run.";
    case "disabled":
      return "AI failure analysis is not available on this server.";
    default:
      return response.value?.message || "The failure analysis could not be read.";
  }
});

// The same colour and icon as the Reason badge on the status page.
const categoryPill = (category: string, band?: string) => `pill-${categoryTone(category, band)}`;
const bandPill = (band: string) => (band === "high" ? "pill-ok" : band === "medium" ? "pill-info" : "pill-muted");

// Only the latest request may update the dialog: a slower, older one (another
// run, or the same run opened again) is dropped.
let requestSeq = 0;
const load = () => {
  const seq = ++requestSeq;
  const requested = props.runName;
  const current = () => seq === requestSeq;
  loading.value = true;
  loadError.value = "";
  response.value = null;
  utils
    .getFailureAnalysis(requested)
    .then((data: FAILURE_ANALYSIS_RESPONSE) => {
      if (!current()) return;
      response.value = data;
      markCitedLines();
    })
    .catch((error: any) => {
      if (!current()) return;
      loadError.value = error?.response?.data?.message || "The failure analysis could not be loaded.";
    })
    .finally(() => {
      if (!current()) return;
      loading.value = false;
    });
};

// Mark the cited line inside each evidence block once the log renderer has
// produced its <pre> (it renders the highlighted code after mount).
const root = ref<HTMLElement | null>(null);
const markCitedLines = async () => {
  await nextTick();
  const blocks = () => Array.from(root.value?.querySelectorAll<HTMLElement>(".evidence-log[data-hit-line]") || []);
  await waitFor(() => blocks().length > 0 && blocks().every((b) => b.querySelector("pre")?.textContent), 3000, 50);
  blocks().forEach((block) => {
    const pre = block.querySelector("pre");
    const range = pre && !pre.querySelector("mark") ? lineRange(logTextRoot(pre), Number(block.dataset.hitLine), block.dataset.hitText) : null;
    if (range) markRange(range, "evidence-hit");
  });
};

const showInLog = (logLine: string) => {
  if (!step.value) return;
  emit("show-in-log", { pod: step.value.pod, container: step.value.container, logLine });
  emit("update:visible", false);
};

// Load every time the dialog opens: a result may have been partial (a log or
// step that could not be read yet), and the server caches complete ones.
watch(
  () => [props.visible, props.runName],
  () => {
    if (props.visible && props.runName) load();
  },
  { immediate: true }
);
</script>

<style scoped>
/* Option A of the PCP-27520 design review: a summary card with the root cause
   highlighted. Colours are the theme variables from src/assets/global.less. */
.fa-header {
  display: flex;
  gap: 14px;
  align-items: flex-start;
}

.fa-icon {
  width: 40px;
  height: 40px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 10px;
  font-size: 1.25rem;
  color: var(--danger-color);
  background: var(--danger-light);
}

.run-name {
  margin-top: 2px;
  font-family: var(--font-family-mono);
  font-size: 0.75rem;
  color: var(--text-secondary);
}

.badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 10px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
}

.pill-warn {
  color: var(--warning-dark);
  background: var(--warning-light);
  border-color: #efd9b4;
}

.pill-info {
  color: var(--primary-dark);
  background: var(--primary-light);
  border-color: var(--palette-light);
}

.pill-ok {
  color: var(--success-dark);
  background: var(--success-light);
  border-color: #bbf0cf;
}

.pill-danger {
  color: var(--danger-dark);
  background: var(--danger-light);
  border-color: #fbd0d0;
}

.pill-muted {
  color: var(--text-secondary);
  background: var(--bg-secondary);
  border-color: var(--palette-light);
}

.failure-analysis {
  display: grid;
  gap: 14px;
  font-size: 0.875rem;
}

/* Grid items default to min-width: auto, so one long log line would widen the
   whole dialog and give it a horizontal scrollbar. */
.failure-analysis > *,
.evidence-item > * {
  min-width: 0;
}

.callout {
  padding: 10px 14px;
  border-left: 4px solid;
  border-radius: 0 var(--radius-md) var(--radius-md) 0;
}

.callout-warn {
  border-color: var(--warning-color);
  background: var(--warning-light);
}

.callout-info {
  border-color: var(--primary-color);
  background: var(--primary-light);
}

.callout-danger {
  border-color: var(--danger-color);
  background: var(--danger-light);
}

.callout-title,
section h4 {
  margin: 0 0 6px;
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.callout-warn .callout-title {
  color: var(--warning-dark);
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.section-head h4 {
  margin: 0;
}

.error-box {
  padding: 8px 12px;
  border: 1px solid var(--palette-light);
  border-radius: var(--radius-md);
  background: var(--bg-secondary);
}

.items {
  display: grid;
  gap: 6px;
}

.item {
  display: flex;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--palette-light);
  border-radius: var(--radius-md);
}

.item-icon {
  font-size: 1rem;
  color: var(--text-muted);
}

.item-icon-ok {
  color: var(--success-color);
}

.evidence {
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  overflow: hidden;
}

.evidence summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 12px;
  list-style: none;
  cursor: pointer;
  font-weight: 600;
  background: var(--bg-secondary);
}

.evidence summary::-webkit-details-marker {
  display: none;
}

.evidence .chevron {
  display: inline-block;
  margin-right: 6px;
  transition: transform 0.15s;
}

.evidence[open] .chevron {
  transform: rotate(90deg);
}

.evidence .count,
.evidence .hint {
  font-weight: 400;
  color: var(--text-muted);
}

.evidence .hint {
  font-size: 0.75rem;
}

.evidence-item {
  display: grid;
  gap: 6px;
  padding: 10px 12px;
  border-top: 1px solid var(--palette-light);
}

.evidence-item.cause {
  box-shadow: inset 3px 0 0 var(--danger-color);
}

.evidence-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.evidence-why {
  flex: 1;
}

.evidence-log {
  font-size: 0.75rem;
}

.evidence-log :deep(pre) {
  max-height: 220px;
  overflow-x: hidden;
  overflow-y: auto;
}

/* Wrap long log lines, like the log pane does (its rule lives under
   #tasks-status, which this dialog, portaled to <body>, is outside of). */
.evidence-log :deep(code) {
  min-width: 0; /* a flex item of the renderer's flex <pre> */
  white-space: pre-wrap;
  word-break: break-all;
}

.evidence-log :deep(mark.evidence-hit) {
  color: inherit;
  background: rgba(255, 200, 0, 0.4);
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}

.analysis-footer {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  font-size: 0.75rem;
  color: var(--text-secondary);
}
</style>
