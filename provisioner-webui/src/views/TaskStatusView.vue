<!--
  - Copyright © 2025. Cloud Software Group, Inc.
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
  <div class="pv-status-view">
    <div
      class="action-btn-group"
    >
      <div>
        <aws-account v-bind:account="params.account"></aws-account>
      </div>
      <div>
        <Button severity="info" :disabled="isAccountEmpty" @click="onSubmit">
          <i class="bi bi-funnel" />
          Filter
        </Button>
      </div>
      <div v-if="isCleanUpAvailable">
        <Button severity="danger" :disabled="!isCleanUpEnabled" @click="cleanUp">
          <i class="bi bi-trash" />
          Clean Up Finished Pipelines
        </Button>
      </div>
    </div>

    <div class="accordion" id="tasks-status" :style="{ '--instance-width': instanceWidth }">
      <div class="table-toolbar">
        <h3 class="section-title">Pipeline Runs</h3>
        <MultiSelect
          v-model="selectedColumnFields"
          :options="toggleableColumns.map((col) => ({ label: col.header, value: col.field }))"
          optionLabel="label"
          optionValue="value"
          placeholder="Toggle Columns"
          style="min-width: 280px; max-width: 480px"
        >
          <template #header>
            <label class="select-all-header">
              <Checkbox :modelValue="isAllColumnsSelected" :binary="true" @update:modelValue="toggleAllColumns" />
              <span>Select All</span>
            </label>
          </template>
        </MultiSelect>
      </div>
      <DataTable
        :value="items"
        :loading="isFiltering"
        :stripedRows="true"
        :rowHover="true"
        v-model:expandedRows="expandedRows"
        :paginator="true"
        v-model:first="firstRow"
        v-model:rows="pageSize"
        :rowsPerPageOptions="[10, 20, 50]"
        dataKey="metadata.name"
        @rowExpand="onRowExpand"
        @rowCollapse="onRowCollapse"
      >
        <Column expander style="width: 3rem" />
        <Column header="Status" field="status">
          <template #body="{ data }">
            <Tag v-if="isStatusSucceed(data.showStatus)" :value="data.showStatus.conditions[0].reason" severity="success" rounded />
            <span v-else-if="isStatusFailed(data.showStatus)" class="failed-status">
              <Tag :value="data.showStatus.conditions[0].reason" :severity="failedSeverity(data.showStatus.conditions[0].reason)" rounded />
              <!-- The failure analysis opens from the Reason badge: the AI category once
                   it is known, "n/a" when there is none (the dialog then shows the
                   last error lines). Nothing while the summary is still loading. -->
              <button
                v-if="isAnalyzable(data) && reasonBadges[data.metadata.name]"
                type="button"
                class="analysis-reason"
                :class="`tone-${reasonBadges[data.metadata.name].tone}`"
                :title="reasonBadges[data.metadata.name].title"
                :aria-label="`Reason: ${reasonBadges[data.metadata.name].label}. Show failure analysis of ${data.metadata.name}`"
                data-testid="analysis-reason"
                @click="openAnalysis(data.metadata.name)"
              >
                <i :class="reasonBadges[data.metadata.name].icon"></i>
                <span class="reason-label">Reason:</span>
                <span data-testid="analysis-category">{{ reasonBadges[data.metadata.name].label }}</span>
                <i class="bi bi-box-arrow-up-right reason-go"></i>
              </button>
            </span>
            <div v-else-if="isStatusPending(data.showStatus)" class="is-loading">
              <i class="bi bi-arrow-repeat spin-icon"></i>
              <span>{{ pendingReason(data.showStatus) }}...</span>
            </div>
          </template>
        </Column>
        <Column header="Name" field="info.name">
          <template #body="{ data }">{{ data.info?.name || '' }}</template>
        </Column>
        <!-- PCP-27736: the instance the run deploys and, once it has ended, the tests it ran. -->
        <Column v-if="isColumnVisible('info.instance')" header="Instance / Tests" field="info.instance">
          <template #body="{ data }">
            <div class="instance-tests" data-testid="instance-tests">
              <span v-if="data.info?.instance" class="instance-name" :title="data.info.instance" data-testid="instance-name">{{ data.info.instance }}</span>
              <span v-else class="instance-none">&mdash;</span>
              <button
                v-if="data.finished && data.info?.tests?.length"
                type="button"
                class="tests-label"
                :title="`Show the test reports of ${data.metadata.name}`"
                data-testid="tests-label"
                @click="openTestReports(data.metadata.name)"
              >
                <i class="bi bi-clipboard2-check"></i>{{ testsLabelText(data.info.tests) }}
              </button>
            </div>
          </template>
        </Column>
        <Column v-if="isColumnVisible('info.note')" header="Note" field="info.note">
          <template #body="{ data }">{{ data.info?.note || '' }}</template>
        </Column>
        <Column v-if="isColumnVisible('info.account')" header="Account" field="info.account">
          <template #body="{ data }">{{ data.info?.account || '' }}</template>
        </Column>
        <Column v-if="isColumnVisible('info.region')" header="Region" field="info.region">
          <template #body="{ data }">{{ data.info?.region || '' }}</template>
        </Column>
        <Column header="User" field="user">
          <template #body="{ data }">{{ data.metadata?.labels?.[`${PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY}`] || '' }}</template>
        </Column>
        <Column v-if="isColumnVisible('info.created')" header="Created" field="info.created">
          <template #body="{ data }">{{ data.info?.created || '' }}</template>
        </Column>
        <Column v-if="isColumnVisible('info.duration')" header="Duration" field="info.duration">
          <template #body="{ data }">{{ data.info?.duration || '' }}</template>
        </Column>
        <Column header="Actions" field="actions">
          <template #body="{ data }">
            <Button v-if="isStatusPending(data.showStatus)" severity="danger" size="small" @click="stopPipeline(data.info.name)">Stop</Button>
          </template>
        </Column>
        <template #expansion="slotProps">
          <div v-if="expandingRows[slotProps.data.metadata.name]" class="is-expanding">
            <i class="bi bi-arrow-repeat spin-icon"></i>
            Expanding...
          </div>
          <div v-else class="card-body">
            <!-- PCP-27522: the post-install test reports the run uploaded (only once it has finished). -->
            <TestReportLinks
              :pipeline-run-id="slotProps.data.metadata.name"
              :finished="isStatusFinished(slotProps.data.status)"
              :tests-selected="!!slotProps.data.info?.tests?.length"
            />
            <div class="row">
              <!-- Tasks List -->
              <div class="col-3">
                <div v-if="slotProps.data.status['taskRuns']" class="task-list">
                  <template v-for="taskRun in slotProps.data.status['taskRuns']" :key="taskRun.id">
                    <div
                      class="pipeline-task-name"
                      :class="{
                        active: getActiveTab(slotProps.data.metadata.name) === taskRun.id,
                        'child-active': isChildStepActive(slotProps.data.metadata.name, taskRun.id, taskRun.status.steps)
                      }"
                      @click="setActiveTab(slotProps.data.metadata.name, taskRun.id)"
                    >
                      <span>{{ taskRun.pipelineTaskName }}</span>
                      <Tag v-if="isStatusSucceed(taskRun.status)" :value="taskRun.status.conditions[0].reason" severity="success" size="small" rounded />
                      <Tag
                        v-else-if="isStatusFailed(taskRun.status)"
                        :value="taskRun.status.conditions[0].reason"
                        :severity="taskRun.status.conditions[0].reason === 'TaskRunCancelled' ? 'secondary' : taskRun.status.conditions[0].reason === 'TaskRunTimeout' ? 'warn' : 'danger'"
                        size="small"
                        rounded
                      />
                      <span v-else-if="isStatusPending(taskRun.status)" class="is-loading">
                        <i class="bi bi-arrow-repeat spin-icon"></i>
                        <span>{{ taskPendingReason(taskRun.status) }}...</span>
                      </span>
                    </div>
                    <div
                      v-for="step in (taskRun.status.steps || [])"
                      :key="`${taskRun.id}-${step.container}`"
                      class="pipeline-task-step"
                      :class="{ active: getActiveTab(slotProps.data.metadata.name) === `${taskRun.id}-${step.container}` }"
                      @click="setActiveTab(slotProps.data.metadata.name, `${taskRun.id}-${step.container}`); loopPodLog(taskRun.status.podName, step.container, slotProps.data.metadata.name)"
                    >
                      <span><Tag value="Log" severity="secondary" size="small" />{{ step.container }}</span>
                      <button
                        type="button"
                        class="open-log-btn bi bi-box-arrow-up-right"
                        @click.stop="openLogInNewTab(taskRun.status.podName, step.container)"
                        :aria-label="`Open full log in new tab`"
                        title="Open full log in new tab"
                      ></button>
                    </div>
                  </template>
                </div>
                <div v-else class="task-list">
                  <div
                    class="pipeline-task-name active"
                    @click="setActiveTab(slotProps.data.metadata.name, `error-${slotProps.data.info.name}`)"
                  >{{ isStatusPending(slotProps.data.status) ? 'Pending' : 'Error' }}</div>
                </div>
              </div>
              <!-- Tasks Details -->
              <div class="col-9">
                <div v-if="slotProps.data.status['taskRuns']" class="tab-content">
                  <template v-for="taskRun in slotProps.data.status['taskRuns']" :key="taskRun.id">
                    <div v-show="getActiveTab(slotProps.data.metadata.name) === taskRun.id" class="code-block">
                      <div class="code-block-view">
                        <label>Status</label>
                        <VueJsonPretty :data="(slotProps.data.showTaskStatus[taskRun.id] as any)" :deep="3" :showLength="true" />
                      </div>
                      <div v-for="result in (taskRun.status.taskResults || [])" :key="result.name" class="code-block-view">
                        <label>{{ result.name }}</label>
                        <VCodeBlock :prismjs="true" lang="log" theme="tomorrow" :code="result.value" />
                      </div>
                    </div>
                    <div
                      v-for="step in (taskRun.status.steps || [])"
                      :key="`${taskRun.id}-${step.container}`"
                      v-show="getActiveTab(slotProps.data.metadata.name) === `${taskRun.id}-${step.container}`"
                      class="code-block"
                      :data-log-key="getActiveIndex(taskRun.status.podName, step.container)"
                    >
                      <div v-if="!logs[getActiveIndex(taskRun.status.podName, step.container)]" class="is-loading" role="status">
                        <i class="bi bi-arrow-repeat spin-icon"></i>
                        <span>Loading...</span>
                      </div>
                      <div class="code-block-view">
                        <label>Logs</label>
                        <div v-if="truncatedLogs[getActiveIndex(taskRun.status.podName, step.container)]" class="log-truncated-banner">
                          <i class="bi bi-exclamation-triangle"></i>
                          <span>Showing last {{ LOG_TAIL_LINES }} lines.
                            <button
                              type="button"
                              class="open-log-link"
                              @click="openLogInNewTab(taskRun.status.podName, step.container)"
                              title="Open full log in new tab"
                            >View full log <i class="bi bi-box-arrow-up-right"></i></button>
                          </span>
                        </div>
                        <!-- PCP-28389: a log that is still streaming is shown as plain text.
                             Highlighting rebuilds the whole pane on every update, which froze
                             the page with a few chatty logs open; it is highlighted once it ends. -->
                        <pre
                          v-if="logs[getActiveIndex(taskRun.status.podName, step.container)] && fetchingLogs[getActiveIndex(taskRun.status.podName, step.container)]"
                          class="log-stream"
                        ><code>{{ logs[getActiveIndex(taskRun.status.podName, step.container)] }}</code></pre>
                        <VCodeBlock
                          v-else-if="logs[getActiveIndex(taskRun.status.podName, step.container)]"
                          :prismjs="true"
                          lang="log"
                          theme="tomorrow"
                          :code="logs[getActiveIndex(taskRun.status.podName, step.container)]"
                        />
                      </div>
                    </div>
                  </template>
                </div>
                <div v-else class="tab-content">
                  <div class="code-block">
                    <div class="code-block-view">
                      <label>Status</label>
                      <VueJsonPretty :data="(slotProps.data.status as any)" :deep="3" :showLength="true" />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </template>
      </DataTable>
      <FailureAnalysisDialog
        v-model:visible="analysisDialog.visible"
        :runName="analysisDialog.runName"
        @show-in-log="(jump) => jumpToLogLine(analysisDialog.runName, jump)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import awsAccount from "../components/awsAccount.vue";
import FailureAnalysisDialog from "../components/FailureAnalysisDialog.vue";
import TestReportLinks from "../components/TestReportLinks.vue";

import utils from "../utils";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import duration from "dayjs/plugin/duration";
dayjs.extend(relativeTime);
dayjs.extend(duration);
import Button from "primevue/button";
import DataTable from "primevue/datatable";
import Column from "primevue/column";
import MultiSelect from "primevue/multiselect";
import Checkbox from "primevue/checkbox";
import Tag from "primevue/tag";
import VCodeBlock from "@wdns/vue-code-block";
import VueJsonPretty from "vue-json-pretty";
import "vue-json-pretty/lib/styles.css";
import "prismjs";
import "prismjs/components/prism-markup-templating";
import "prismjs/components/prism-log";
import { forkJoin, Observable, Subscription, timer } from "rxjs";
import { ref, reactive, onMounted, computed, watch, onBeforeUnmount, nextTick } from "vue";
import { map } from "rxjs/operators";
import { useRoute } from "vue-router";
import { toast } from "vue3-toastify";
import type { PIPELINE_BASE_STATUS, PIPELINE_RUN, TASK_RUN } from "@/types/pipeline";
import type { FAILURE_ANALYSIS_SUMMARY, LOG_JUMP } from "@/types/failureAnalysis";
import { ANALYZABLE_REASON, findLogLineIndex, lineRange, logTextRoot, markRange, reasonBadge, runLimited, unmark, waitFor } from "@/failureAnalysis";
import type { REASON_BADGE } from "@/failureAnalysis";
import { compareTaskRunStart, isPermanentHttpError, isStatusFailed, isStatusPending, isStatusSucceed, pendingReason, runParam, taskPendingReason } from "@/pipelineStatus";
import { createLogBatcher, keepLastLines } from "@/logStream";
import { useMainStore } from "@/stores/store";
import { COLUMN_STORAGE_KEY, parseTestModes, savedColumns, testsLabelText } from "@/runLabels";
import axios from "axios";

const STATUS_QUERY_INTERVAL = 20 * 1000;
// A poll or task-run request that hangs must fail, not hold its run's polling
// chain or its row's single task-run load (and so every later refresh) forever.
const REQUEST_TIMEOUT = STATUS_QUERY_INTERVAL;
const LOG_QUERY_INTERVAL = 5 * 1000;
const LOG_TAIL_LINES = 2000;
// A log pane follows new lines only while its user is this close to the bottom.
const LOG_BOTTOM_SLACK_PX = 24;
// One entry per run / row / log (PCP-27624): the run's polling chain (its request
// in flight or its wait for the next poll), the row's task-run load in flight, and
// the log's retry timer. Filter and unmount unsubscribe them all.
const pipelinePolls = new Map<string, Subscription>();
const taskRunLoads = new Map<string, Subscription>();
// Rows whose task runs were asked for again while a load was in flight.
const taskRunReloads = new Set<string>();
const logRetries = new Map<string, Subscription>();
const scrollTimers = new Map<string, ReturnType<typeof setTimeout>>();
// Logs whose stream ended while their pane was hidden: show the tail when opened.
const tailOnShow = new Set<string>();
let unmounted = false;

// An HTTP request as an observable: unsubscribing aborts the request itself, not
// just the subscriber, so a cancelled poll or load does not keep a connection busy.
const abortable = <T>(request: (signal: AbortSignal) => Promise<T>) =>
  new Observable<T>((subscriber) => {
    const controller = new AbortController();
    request(controller.signal).then(
      (value) => {
        subscriber.next(value);
        subscriber.complete();
      },
      (error) => subscriber.error(error)
    );
    return () => controller.abort();
  });

const store = useMainStore();
const route = useRoute();

const params = reactive({
  account: (route.query.account || "") as string,
  action: (route.query.action || "all") as string
});
const fetchingLogs = reactive<{ [key: string]: AbortController }>({});
const expandingRows = reactive<{ [key: string]: boolean }>({});
const expandedRowMap = reactive<{ [key: string]: boolean }>({});
const truncatedLogs = reactive<{ [key: string]: boolean }>({});
// Logs whose last fetch failed (the log pane then shows the error text instead).
const logErrors = reactive<{ [key: string]: boolean }>({});

const items = ref<PIPELINE_RUN[]>([]);
const isFiltering = ref(false);
// With dataKey set, PrimeVue keys expanded rows by run name: { [name]: true }.
const expandedRows = ref<{ [pipelineName: string]: boolean }>({});
const logs = ref<{ [key: string]: string }>({});
const isAccountEmpty = ref(!route.query.account);
const isCleanUpAvailable = ref(false);
const PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT = ref("");
const PIPELINE_TEMPLATE_LABEL_KEY_ACTION = ref("");
const PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY = ref("");
const PIPELINE_TEMPLATE_LABEL_KEY_NOTE = ref("");
const PIPELINE_TEMPLATE_LABEL_KEY_INSTANCE = ref("");
const PIPELINE_TEMPLATE_LABEL_KEY_TESTS = ref("");
const pageSize = ref(10);
const firstRow = ref(0);

// AI failure analysis (PCP-27520): the dialog, and the per-row category tags
// (loaded lazily for the failed runs on the current page; a finished run's
// analysis never changes, so results are kept by run name).
const ANALYSIS_SUMMARY_CONCURRENCY = 4;
const analysisDialog = reactive({ visible: false, runName: "" });
const analysisSummaries = reactive<{ [runName: string]: FAILURE_ANALYSIS_SUMMARY | undefined }>({});
const analysisSummaryRequested = new Set<string>();

const toggleableColumns = ref([
  { field: "info.instance", header: "Instance / Tests", visible: true },
  { field: "info.note", header: "Note", visible: true },
  { field: "info.account", header: "Account", visible: false },
  { field: "info.region", header: "Region", visible: false },
  { field: "info.created", header: "Created", visible: true },
  { field: "info.duration", header: "Duration", visible: true }
]);
const selectedColumnFields = ref<string[]>(
  savedColumns(
    localStorage,
    toggleableColumns.value.filter((col) => col.visible).map((col) => col.field)
  )
);

const isCleanUpEnabled = computed(() => {
  return items.value.some((item) => item.finished);
});

const isAllColumnsSelected = computed(() => {
  return selectedColumnFields.value.length === toggleableColumns.value.length;
});

const toggleAllColumns = (checked: boolean) => {
  selectedColumnFields.value = checked
    ? toggleableColumns.value.map((col) => col.field)
    : [];
};

const isColumnVisible = (field: string) => {
  return selectedColumnFields.value.includes(field);
};

watch(
  selectedColumnFields,
  (cols) => {
    localStorage.setItem(COLUMN_STORAGE_KEY, JSON.stringify(cols));
  },
  { deep: true }
);

// Reactive tab state per expanded row (keyed by pipeline name)
const activeExpandTab = reactive<{ [pipelineName: string]: string }>({});

const getActiveTab = (pipelineName: string): string => {
  return activeExpandTab[pipelineName] || "";
};

const setActiveTab = (pipelineName: string, tabId: string) => {
  activeExpandTab[pipelineName] = tabId;
};

const isChildStepActive = (pipelineName: string, taskRunId: string, steps: any[]): boolean => {
  const current = getActiveTab(pipelineName);
  if (!current || !steps) return false;
  return steps.some(step => current === `${taskRunId}-${step.container}`);
};

const onRowExpand = (event: any) => {
  const data = event.data as PIPELINE_RUN;
  expandedRowMap[data.metadata.name] = true;
  if (expandingRows[data.metadata.name] === undefined) {
    expandingRows[data.metadata.name] = true;
  }
  // Set default active tab for error case (no taskRuns)
  if (!data.status?.childReferences) {
    activeExpandTab[data.metadata.name] = `error-${data.info?.name || data.metadata.name}`;
  }
  loopTaskRuns(data.metadata.name);
  // Start pipeline status polling when row is expanded
  if (isStatusPending(data.status)) {
    loopPipelineById(data.metadata.name);
  }
};

const onRowCollapse = (event: any) => {
  const data = event.data as PIPELINE_RUN;
  const pipelineName = data.metadata.name;
  expandedRowMap[pipelineName] = false;
  delete activeExpandTab[pipelineName];
  data.status?.taskRuns?.forEach((taskRun: TASK_RUN) => {
    taskRun.status.steps?.forEach(step => {
      const activeIndex = getActiveIndex(taskRun.status.podName, step.container);
      fetchingLogs[activeIndex]?.abort();
      delete fetchingLogs[activeIndex];
      delete logs.value[activeIndex];
      delete truncatedLogs[activeIndex];
      delete logErrors[activeIndex];
    });
  });
  // A run's polling pauses while one of its logs streams and resumes when the
  // stream ends; aborting the stream here must resume it too, or the row freezes.
  if (isStatusPending(data.status)) {
    loopPipelineById(pipelineName);
  }
};

const processItem = (_item: PIPELINE_RUN) => {
  const item = { ..._item };
  // A run Tekton has not resolved yet may have no status / pipelineSpec (PCP-27624).
  item.status = item.status || ({} as PIPELINE_RUN["status"]);
  item.info = {
    name: item.metadata.name,
    pipeline: item.metadata.labels?.["tekton.dev/pipeline"],
    note: item.metadata.labels?.[`${PIPELINE_TEMPLATE_LABEL_KEY_NOTE.value}`],
    instance: item.metadata.labels?.[PIPELINE_TEMPLATE_LABEL_KEY_INSTANCE.value] || "",
    tests: parseTestModes(item.metadata.labels?.[PIPELINE_TEMPLATE_LABEL_KEY_TESTS.value]),
    namespace: item.metadata.namespace,
    account: runParam(item.status, "awsAccount"),
    region: runParam(item.status, "awsRegion"),
    created: dayjs(item.metadata.creationTimestamp).fromNow(),
    duration: dayjs.duration(dayjs(item.status.completionTime).diff(dayjs(item.status.startTime))).humanize()
  };

  item.showStatus = {
    completionTime: item.status.completionTime,
    conditions: item.status.conditions,
    podName: item.status.podName,
    startTime: item.status.startTime
  };

  item.finished = isStatusSucceed(item.status) || isStatusFailed(item.status);

  if (item.status["taskRuns"] && Array.isArray(item.status["taskRuns"])) {
    // Sort tasks (TROP-18441)
    item.status["taskRuns"].sort(compareTaskRunStart);

    // convert status.taskRuns to showTaskStatus
    item.showTaskStatus = {};
    item.status.taskRuns.forEach((taskRun) => {
      item.showTaskStatus[taskRun.id] = {
        completionTime: taskRun.status.completionTime,
        conditions: taskRun.status.conditions,
        podName: taskRun.status.podName,
        startTime: taskRun.status.startTime
      };
    });
  }
  const previous = items.value.find((_item) => _item.metadata.name === item.metadata.name);
  if (!item.status["taskRuns"] && previous?.status?.["taskRuns"]) {
    item.status["taskRuns"] = previous.status["taskRuns"];
  }
  if (!item.showTaskStatus && previous?.showTaskStatus) {
    item.showTaskStatus = previous.showTaskStatus;
  }
  return item;
};

const getStatus = () => {
  unsubscribeFilterQuery();
  isFiltering.value = true;
  let label = `labelSelector=${PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT.value}=${params.account}`;
  if (params.action !== "all") {
    label += `,${PIPELINE_TEMPLATE_LABEL_KEY_ACTION.value}=${params.action}`;
  }
  utils.httpGet(`/cic2-ws/v1/pipelineruns?${label}`).then((response: PIPELINE_RUN) => {
    if (response.items && !unmounted) {
      // sort the items by creationTimestamp desc
      response.items.sort((a, b) => new Date(b.metadata.creationTimestamp).getTime() - new Date(a.metadata.creationTimestamp).getTime());

      items.value = [...response.items];

      for (let i = 0; i < items.value.length; i++) {
        items.value[i] = processItem(items.value[i]);
        if (isStatusPending(items.value[i]?.status)) {
          console.log("Start fetching for item: ", items.value[i].metadata.name);
          loopPipelineById(items.value[i].metadata.name);
        }
      }
    }
  }).finally(() => {
    isFiltering.value = false;
  });
};

const loopTaskRuns = (expandPipelineName: string) => {
  // One load per row at a time, so responses can never land out of order and move
  // the task states backwards. A refresh asked for meanwhile runs once it lands:
  // a load slower than the poll interval still completes, and its result is never
  // the last word on a run that changed while it was in flight.
  if (taskRunLoads.has(expandPipelineName)) {
    taskRunReloads.add(expandPipelineName);
    return;
  }
  const data = items.value.find((item) => item.metadata.name === expandPipelineName);
  if (!data?.status?.childReferences?.length) {
    // Nothing to load (the run has no task runs yet): show the run status instead of "Expanding...".
    expandingRows[expandPipelineName] = false;
    return;
  }

  const observables = data.status.childReferences.map((child) => {
    const taskId = child.name;
    return abortable((signal) => utils.getTaskRunById(taskId, { signal, timeout: REQUEST_TIMEOUT })).pipe(
      map(
        (response) =>
          ({
            id: taskId,
            pipelineTaskName: child.pipelineTaskName,
            status: response.status
          }) as TASK_RUN
      )
    );
  });

  const landed = () => {
    taskRunLoads.delete(expandPipelineName);
    if (taskRunReloads.delete(expandPipelineName)) {
      loopTaskRuns(expandPipelineName);
    }
  };
  const load = forkJoin(observables).subscribe({
    next: (results) => {
      landed();
      if (!expandedRowMap[expandPipelineName]) {
        return;
      }
      // Re-find index in case items array was modified during async fetch
      const currentIndex = items.value.findIndex((item) => item.metadata.name === expandPipelineName);
      if (currentIndex === -1) return;
      const currentData = items.value[currentIndex];

      currentData.status["taskRuns"] = results;
      // Mutate in place to preserve object reference in expandedRows
      Object.assign(items.value[currentIndex], processItem(currentData));
      expandingRows[expandPipelineName] = false;
      // Set default active tab to first task if not already set (or if it is
      // still the run-status tab shown while the run had no task runs)
      const activeTab = activeExpandTab[expandPipelineName];
      if (results.length > 0 && (!activeTab || activeTab === `error-${expandPipelineName}`)) {
        activeExpandTab[expandPipelineName] = results[0].id;
      }
    },
    error: (err) => {
      landed();
      // Ignore cancelled requests (triggered by Filter / onSubmit)
      if (axios.isCancel(err)) return;
      expandingRows[expandPipelineName] = false;
      console.error("Error fetching task runs:", err);
    }
  });
  // A load that finished synchronously has already run landed(): storing its
  // closed subscription would block every later load of the row.
  if (!load.closed) {
    taskRunLoads.set(expandPipelineName, load);
  }
};

const hasActiveStreaming = (pipelineId: string): boolean => {
  const item = items.value.find((i) => i.metadata.name === pipelineId);
  if (!item?.status?.taskRuns) return false;
  return item.status.taskRuns.some((taskRun: TASK_RUN) =>
    taskRun.status.steps?.some(step => {
      const activeIndex = getActiveIndex(taskRun.status.podName, step.container);
      return !!fetchingLogs[activeIndex];
    })
  );
};

/**
 * Poll a run every STATUS_QUERY_INTERVAL while it is pending.
 * @param pipelineId run name
 * @param restart fetch now even when the run is already polled (after Stop):
 *   its pending request or wait is cancelled and the chain starts again
 */
const loopPipelineById = (pipelineId: string, restart = false) => {
  // Prevent duplicate polling chains for the same pipeline. The chain is the map
  // entry itself, so cancelling it can never leave a stale "polling" flag behind.
  if (unmounted || (pipelinePolls.has(pipelineId) && !restart)) {
    return;
  }
  pipelinePolls.get(pipelineId)?.unsubscribe();

  pipelinePolls.set(pipelineId, abortable<PIPELINE_RUN>((signal) => utils.getPipelineById(pipelineId, { signal, timeout: REQUEST_TIMEOUT })).subscribe({
    next: (response: PIPELINE_RUN) => {
      pipelinePolls.delete(pipelineId);
      const item = items.value.find((_item) => _item.metadata.name === pipelineId);
      if (!item) return;
      // Mutate in place to preserve object reference in expandedRows
      Object.assign(item, processItem(response));

      if (isStatusPending(response?.status)) {
        // Skip polling if streaming log is active — the streaming end
        // signal will trigger a final status refresh instead
        if (hasActiveStreaming(pipelineId)) {
          return;
        }
        // If row is expanded, also refresh task runs (steps may not
        // be available yet if the task just started)
        if (expandedRowMap[pipelineId]) {
          loopTaskRuns(pipelineId);
        }
        // Always continue polling for running pipelines (every 20s)
        scheduleNextPoll(pipelineId);
      } else if (expandedRowMap[pipelineId]) {
        // Pipeline just completed while row is expanded — refresh task runs
        loopTaskRuns(pipelineId);
      }
    },
    error: (error) => {
      pipelinePolls.delete(pipelineId);
      // Ignore cancelled requests (triggered by Filter / onSubmit)
      if (axios.isCancel(error)) return;
      console.error("Error occurred while fetching logs for item", error);
      // A transient failure (network, timeout, 5xx, 408, 429) must not end the chain
      // and leave the row "Running" for good; a 404 or 403 will not recover.
      if (!isPermanentHttpError(error?.response?.status)) {
        scheduleNextPoll(pipelineId);
      }
    }
  }));
};

const scheduleNextPoll = (pipelineId: string) => {
  pipelinePolls.set(
    pipelineId,
    timer(STATUS_QUERY_INTERVAL).subscribe(() => {
      pipelinePolls.delete(pipelineId);
      loopPipelineById(pipelineId);
    })
  );
};
// Succeeded or failed: a run that has not started yet has no condition.
const isStatusFinished = (status: PIPELINE_BASE_STATUS) => {
  const s = status?.conditions?.[0]?.status;
  return s === "True" || s === "False";
};
const failedSeverity = (reason: string) => {
  return reason === "Cancelled" ? "secondary" : reason === "PipelineRunTimeout" ? "warn" : "danger";
};
const isAnalyzable = (item: PIPELINE_RUN) => {
  return isStatusFailed(item.showStatus) && item.showStatus.conditions[0].reason === ANALYZABLE_REASON;
};

const visibleAnalyzableRuns = computed(() => {
  return items.value
    .slice(firstRow.value, firstRow.value + pageSize.value)
    .filter((item) => item.showStatus && isAnalyzable(item))
    .map((item) => item.metadata.name);
});

const loadAnalysisSummaries = (runNames: string[]) => {
  const pending = runNames.filter((name) => !analysisSummaryRequested.has(name));
  pending.forEach((name) => analysisSummaryRequested.add(name));
  runLimited(pending, ANALYSIS_SUMMARY_CONCURRENCY, (name) =>
    utils
      .getFailureAnalysis(name, true)
      .then((summary: FAILURE_ANALYSIS_SUMMARY) => {
        analysisSummaries[name] = summary;
        // No tag yet ("none": the analysis may be uploaded late; "error": S3
        // trouble): ask again on a later visit; the server caches the answer.
        if (summary.state === "error" || summary.state === "none") analysisSummaryRequested.delete(name);
      })
      .catch(() => {
        // Not fatal: the row shows "n/a" (the dialog still has the error lines); a later page visit retries.
        analysisSummaries[name] = { state: "error" };
        analysisSummaryRequested.delete(name);
      })
  );
};

// Keyed on the names, so only a real change of the visible failed runs (paging,
// Filter) triggers requests, not the status polling that rebuilds the rows.
watch(
  () => visibleAnalyzableRuns.value.join(","),
  () => loadAnalysisSummaries(visibleAnalyzableRuns.value)
);

const reasonBadges = computed(() => {
  const badges: { [runName: string]: REASON_BADGE } = {};
  Object.entries(analysisSummaries).forEach(([name, summary]) => {
    if (summary) badges[name] = reasonBadge(summary);
  });
  return badges;
});

const openAnalysis = (runName: string) => {
  analysisDialog.runName = runName;
  analysisDialog.visible = true;
};

// The instance names line up: as wide as the longest one on the current page (monospace, in ch),
// up to INSTANCE_WIDTH_MAX; a longer name is cut with an ellipsis (its title has it whole).
const INSTANCE_WIDTH_MAX = 32;
const instanceWidth = computed(() =>
  Math.min(
    INSTANCE_WIDTH_MAX,
    Math.max(1, ...items.value.slice(firstRow.value, firstRow.value + pageSize.value).map((item) => item.info?.instance?.length || 0))
  )
);

// The task-run load plus the test-report request.
const TEST_REPORTS_BOX_WAIT_MS = REQUEST_TIMEOUT + 25 * 1000;

/**
 * The Tests label of a run: expand its row and bring its Test reports box into view,
 * highlighted. The box shows up once the row and its reports have loaded.
 */
const openTestReports = async (pipelineName: string) => {
  const row = items.value.find((item) => item.metadata.name === pipelineName);
  if (!row) {
    return;
  }
  if (!expandedRowMap[pipelineName]) {
    expandedRows.value = { ...expandedRows.value, [pipelineName]: true };
    onRowExpand({ data: row });
  }
  const findBox = () => document.querySelector<HTMLElement>(`#tasks-status [data-testid="test-reports"][data-run="${CSS.escape(pipelineName)}"]`);
  // The box shows up after the row's task runs (each request up to REQUEST_TIMEOUT) and then
  // its reports have loaded; stops waiting when the row is collapsed meanwhile.
  const box = (await waitFor(() => findBox() || !expandedRowMap[pipelineName], TEST_REPORTS_BOX_WAIT_MS)) ? findBox() : null;
  if (!box) {
    return;
  }
  box.classList.remove("test-reports-flash");
  // Restart the animation when the label is clicked again.
  void box.offsetWidth;
  box.classList.add("test-reports-flash");
  box.scrollIntoView({ block: "nearest", behavior: "smooth" });
};

/**
 * Show a line cited by the failure analysis in the run's log pane: expand the
 * row, open the step's log, then scroll to and highlight the line. When the log
 * cannot be loaded or the line is not in its loaded tail, say so (a new tab is
 * not opened from here: after these awaits a browser would block the popup).
 */
const jumpToLogLine = async (pipelineName: string, jump: LOG_JUMP) => {
  const findRow = () => items.value.find((item) => item.metadata.name === pipelineName);
  const row = findRow();
  if (!row) return;
  if (!expandedRowMap[pipelineName]) {
    expandedRows.value = { ...expandedRows.value, [pipelineName]: true };
    onRowExpand({ data: row });
  }
  const loaded = await waitFor(() => !expandingRows[pipelineName] && findRow()?.status?.taskRuns?.length);
  const taskRuns = findRow()?.status?.taskRuns || [];
  const taskRun = taskRuns.find((taskRun: TASK_RUN) => taskRun.status.podName === jump.pod);
  if (!loaded || !taskRun) {
    toast.error("The step of this log line could not be found.");
    return;
  }
  setActiveTab(pipelineName, `${taskRun.id}-${jump.container}`);
  loopPodLog(jump.pod, jump.container, pipelineName);
  const logKey = getActiveIndex(jump.pod, jump.container);
  await waitFor(() => logErrors[logKey] || (logs.value[logKey] && !fetchingLogs[logKey] && findLogPre(logKey)));
  await nextTick();
  if (logErrors[logKey]) {
    toast.error("The log of this step could not be loaded.");
  } else if (!highlightLogLine(logKey, jump.logLine)) {
    toast.info(`The line is not in the last ${LOG_TAIL_LINES} lines shown here. Open the full log from the log pane.`);
  }
};

const LOG_HIGHLIGHT_MS = 6000;
// Only one line is highlighted at a time; a new jump clears the previous mark.
let activeHighlight: { mark: HTMLElement; timer: ReturnType<typeof setTimeout> } | null = null;
const clearHighlight = () => {
  if (!activeHighlight) return;
  clearTimeout(activeHighlight.timer);
  unmark(activeHighlight.mark);
  activeHighlight = null;
};
const findLogPre = (logKey: string) => {
  return document.querySelector<HTMLElement>(`[data-log-key="${CSS.escape(logKey)}"] .code-block-view pre`);
};
// Marks the cited line's own text (not a positioned overlay), so the highlight
// stays on the line however the log wraps or the layout shifts afterwards.
const highlightLogLine = (logKey: string, logLine: string): boolean => {
  clearHighlight();
  // A scroll still pending for this pane must not move it away from the line.
  clearTimeout(scrollTimers.get(logKey));
  scrollTimers.delete(logKey);
  const pre = findLogPre(logKey);
  const text = pre ? logTextRoot(pre) : null;
  const index = text ? findLogLineIndex(text.textContent || "", logLine) : -1;
  const range = text && index !== -1 ? lineRange(text, index, logLine) : null;
  if (!range) return false;
  const mark = markRange(range, "log-line-highlight");
  mark.scrollIntoView({ block: "center", inline: "nearest" });
  activeHighlight = { mark, timer: setTimeout(clearHighlight, LOG_HIGHLIGHT_MS) };
  return true;
};
/**
 * Loop the pod log
 * @param pod pod name
 * @param container container name
 * @param pipelineName current pipeline name
 */
const loopPodLog = (pod: string, container: string, pipelineName: string) => {
  const currentItem = items.value.find((item) => item.metadata.name === pipelineName);
  // Found by pod, not by position: the task list is re-sorted on every refresh.
  const taskRun = currentItem?.status?.taskRuns?.find((taskRun: TASK_RUN) => taskRun.status?.podName === pod);
  if (!taskRun) {
    return;
  }
  const status: PIPELINE_BASE_STATUS = taskRun.status;
  const activeIndex = getActiveIndex(pod, container);
  const follow = isStatusPending(status);

  // do not fetch the log in below cases:
  // 1. log is not pending and logs have activeIndex value
  // 2. pipeline row is not expanded
  // 3. log is in fetching state
  if ((!isStatusPending(status) && logs.value[activeIndex]) || !expandedRowMap[pipelineName] || fetchingLogs[activeIndex]) {
    // Back on a log that is still streaming: its pane was hidden while new lines
    // arrived, so show the tail again. Same for one that ended while hidden.
    if (fetchingLogs[activeIndex] || tailOnShow.delete(activeIndex)) {
      scrollLogToBottom(activeIndex);
    }
    return;
  }
  // A retry still waiting for this log is superseded by this fetch.
  logRetries.get(activeIndex)?.unsubscribe();
  logRetries.delete(activeIndex);
  // axios does not support fetch streaming API, so we use fetch API to get the streaming responses log
  const controller = new AbortController();
  fetchingLogs[activeIndex] = controller;
  // The pane re-renders the whole log on every update (PCP-28389): keep only its
  // tail, and update it at most once per LOG_FLUSH_MS however many chunks arrive.
  const batcher = createLogBatcher((text, { final, dropped }) => {
    if (controller.signal.aborted) {
      return true;
    }
    // Follow the new lines only if the user has not scrolled up in this pane.
    const followTail = isLogAtBottom(activeIndex);
    // Text that lost lines in the queue no longer follows the shown log: it
    // replaces it (it holds a full tail), rather than continuing its last line.
    const tail = keepLastLines((dropped ? "" : logs.value[activeIndex] || "") + text, LOG_TAIL_LINES);
    const cut = tail.dropped || dropped;
    // Cutting lines from the top would move the text the user scrolled up to
    // read: hold the new lines until they are back at the bottom or the log ends.
    if (cut && !followTail && !final) {
      return false;
    }
    logs.value[activeIndex] = tail.text;
    if (cut) {
      truncatedLogs[activeIndex] = true;
    }
    // after log is rendered in UI, scroll to the bottom
    if (followTail) {
      scrollLogToBottom(activeIndex);
    }
    return true;
  }, LOG_TAIL_LINES);
  controller.signal.addEventListener("abort", () => batcher.cancel(), { once: true });
  fetch(`/cic2-ws/v1/pod/${pod}/${container}/log?follow=${follow}&tailLines=${LOG_TAIL_LINES}`, {
    signal: controller.signal
  }).then((response) => {
    if (!response.ok) {
      throw new Error(`Failed to fetch logs for pod: ${pod}`);
    }
    delete logErrors[activeIndex];
    logs.value[activeIndex] = logs.value[activeIndex] || "Loading...";
    return response.body?.getReader();
  }).then(reader => {
    if (!reader) {
      logs.value[activeIndex] = "No logs available";
      return null;
    }
      const decoder = new TextDecoder();
      logs.value[activeIndex] = "";
      let lineCount = 0;
      let initialChunk = true;

      const processChunk = async () => {
        const { done, value } = await reader.read();
        // A cancelled stream leaves the log key to whatever replaced it.
        if (controller.signal.aborted) {
          return null;
        }
        if (done) {
          // The decoder may still hold the start of a multi-byte character.
          batcher.push(decoder.decode());
          batcher.flush();
          // The pane is re-rendered highlighted now: keep where its user was.
          keepLogScroll(activeIndex);
          delete fetchingLogs[activeIndex];
          // Check if initial load was truncated (got tailLines or more lines)
          if (lineCount >= LOG_TAIL_LINES) {
            truncatedLogs[activeIndex] = true;
          }
          // Streaming ended — container finished. Refresh pipeline status now,
          // without waiting for a poll already scheduled (a followed stream only).
          loopPipelineById(pipelineName, follow);
          return null;
        }

        const text = decoder.decode(value, { stream: true });
        batcher.push(text);
        lineCount += (text.match(/\n/g) || []).length;

        // Detect truncation on the first chunk for streaming mode
        if (initialChunk && lineCount >= LOG_TAIL_LINES) {
          truncatedLogs[activeIndex] = true;
        }
        initialChunk = false;

        return processChunk();
      };
      return processChunk();
    })
    .catch((error) => {
      if (error.name === 'AbortError') {
        console.log('Cancel log fetch: ', error.message);
        return;
      }
      // A broken stream shows its error, not lines still waiting to be shown.
      batcher.cancel();
      // clean up fetchingLogs so retry can proceed
      delete fetchingLogs[activeIndex];
      // in case pod is not created, so no logs on pod
      let errorMsg = `Fail to get log of pod: ${pod}`;
      if (error.response && error.response.data && error.response.data.message) {
        errorMsg = error.response.data.message;
      }
      logs.value[activeIndex] = errorMsg;
      logErrors[activeIndex] = true;
      // The run's polling may have paused for this stream; a stream that fails
      // (rather than ends) must resume it too, or the row freezes.
      if (isStatusPending(items.value.find((item) => item.metadata.name === pipelineName)?.status)) {
        loopPipelineById(pipelineName);
      }
      if (isStatusPending(status)) {
        logRetries.get(activeIndex)?.unsubscribe();
        logRetries.set(
          activeIndex,
          timer(LOG_QUERY_INTERVAL).subscribe(() => {
            logRetries.delete(activeIndex);
            loopPodLog(pod, container, pipelineName);
          })
        );
      }
    });
};

const onSubmit = () => {
  // Cancel all in-flight pipeline/taskrun HTTP requests from the previous session
  unsubscribeFilterQuery();
  expandedRows.value = {};
  firstRow.value = 0;

  // the reactive value cannot be reset directly, so we need to delete the key one by one
  Object.keys(expandingRows).forEach((key) => delete expandingRows[key]);
  Object.keys(expandedRowMap).forEach((key) => delete expandedRowMap[key]);
  Object.keys(fetchingLogs).forEach(key => {
    // abort the fetch request
    fetchingLogs[key]?.abort();
    delete fetchingLogs[key];
  });
  Object.keys(truncatedLogs).forEach(key => delete truncatedLogs[key]);
  Object.keys(logErrors).forEach(key => delete logErrors[key]);
  Object.keys(activeExpandTab).forEach(key => delete activeExpandTab[key]);
  // clear cached logs so re-expand fetches fresh content
  Object.keys(logs.value).forEach(key => delete logs.value[key]);
  getStatus();
};

const isLogAtBottom = (logKey: string): boolean => {
  const pre = findLogPre(logKey);
  return !pre || pre.scrollHeight - pre.scrollTop - pre.clientHeight <= LOG_BOTTOM_SLACK_PX;
};

// Scrolls the pane of this log only (several logs may stream at once), once the
// new text is rendered; one pending scroll per pane however many chunks arrive.
const scrollLogToBottom = (logKey: string) => {
  if (scrollTimers.has(logKey)) return;
  const scheduledTop = findLogPre(logKey)?.scrollTop ?? 0;
  scrollTimers.set(
    logKey,
    setTimeout(() => {
      scrollTimers.delete(logKey);
      const pre = findLogPre(logKey);
      // The user scrolled up meanwhile: leave the pane where they put it.
      if (pre && pre.scrollTop >= scheduledTop) {
        pre.scrollTop = pre.scrollHeight;
      }
    }, 100)
  );
};

// A log whose stream ends is re-rendered (highlighted) in a new element: put the
// new pane where the old one was, at the bottom if its user followed the tail.
const keepLogScroll = (logKey: string) => {
  const old = findLogPre(logKey);
  // A scroll to the tail still pending means the user follows it, even though the
  // lines it is for are already rendered and the pane is not at the bottom yet.
  const atBottom = scrollTimers.has(logKey) || isLogAtBottom(logKey);
  // A hidden pane (another tab of the row) has no layout: show its tail when it is opened.
  if (old && !old.clientHeight) {
    tailOnShow.add(logKey);
    return;
  }
  // Same text, so the same share of the scroll range is the same place in it.
  const range = old ? old.scrollHeight - old.clientHeight : 0;
  const ratio = range > 0 ? old!.scrollTop / range : 0;
  clearTimeout(scrollTimers.get(logKey));
  scrollTimers.set(
    logKey,
    setTimeout(() => {
      scrollTimers.delete(logKey);
      const pre = findLogPre(logKey);
      if (pre) {
        pre.scrollTop = atBottom ? pre.scrollHeight : Math.round(ratio * (pre.scrollHeight - pre.clientHeight));
      }
    }, 100)
  );
};

const cleanUp = () => {
  const finishedPipelines = items.value.filter((item) => item.finished).map((item) => item?.info?.name);

  utils.deletePipelineRun(finishedPipelines).then(
    (responses) => {
      if (responses.some((response) => response.status !== 202)) {
        toast.error("One or more pipelines could be removed.");
      } else {
        toast.success("All the finished pipelines were removed");
      }
      onSubmit();
    },
    (error) => {
      toast.error("Something wrong happened. Please check Logs.");
      console.error("Something wrong happened. Please check Logs ", error);
      onSubmit();
    }
  );
};

const stopPipeline = (taskName: string) => {
  utils
    .httpPost(`/cic2-ws/v1/pipelineruns/${taskName}`)
    .then(() => {
      // Refresh the stopped run only: reloading the whole list would cancel the
      // other runs' polling and drop the task runs of the expanded rows.
      loopPipelineById(taskName, true);
    })
    .catch((error) => {
      // Error stopping pipeline run
      let errorMsg = `Error stopping pipeline run: ${taskName}`;
      if (error.response && error.response.data && error.response.data.error) {
        errorMsg = error.response.data.error;
      }
      toast.error(errorMsg);
    });
};

const openLogInNewTab = (pod: string, container: string) => {
  const url = `/cic2-ws/v1/pod/${pod}/${container}/log`;
  utils.openNewTab(url);
};

const getActiveIndex = (pod: string, container: string): string => {
  return `${pod}_${container}`;
};

const unsubscribeFilterQuery = () => {
  [pipelinePolls, taskRunLoads, logRetries].forEach((subscriptionsByKey) => {
    subscriptionsByKey.forEach((sub) => sub.unsubscribe());
    subscriptionsByKey.clear();
  });
  taskRunReloads.clear();
  scrollTimers.forEach((scrollTimer) => clearTimeout(scrollTimer));
  scrollTimers.clear();
  tailOnShow.clear();
};

onMounted(() => {
  utils.getUiProperties().then((properties) => {
    isCleanUpAvailable.value = properties["PIPELINES_CLEAN_UP_ENABLED"] === "true";
    PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT.value = properties["PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT"] || "";
    PIPELINE_TEMPLATE_LABEL_KEY_ACTION.value = properties["PIPELINE_TEMPLATE_LABEL_KEY_ACTION"] || "";
    PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY.value = properties["PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY"] || "";
    PIPELINE_TEMPLATE_LABEL_KEY_NOTE.value = properties["PIPELINE_TEMPLATE_LABEL_KEY_NOTE"] || "";
    PIPELINE_TEMPLATE_LABEL_KEY_INSTANCE.value = properties["PIPELINE_TEMPLATE_LABEL_KEY_INSTANCE"] || "";
    PIPELINE_TEMPLATE_LABEL_KEY_TESTS.value = properties["PIPELINE_TEMPLATE_LABEL_KEY_TESTS"] || "";
    if (["pipeline", "prepare"].includes(params.action as string)) {
      getStatus();
    }
  });
});

onBeforeUnmount(() => {
  // Late answers (the list, a log stream ending) must not start polling again.
  unmounted = true;
  unsubscribeFilterQuery();
  Object.values(fetchingLogs).forEach((controller) => controller.abort());
});

watch(
  () => store.changedPipelineDeployParams.account,
  (newValue) => {
    if (newValue) {
      params.account = newValue;
    }
    isAccountEmpty.value = !params.account;
  },
  { immediate: true }
);
</script>

<style lang="less" scoped>
.pv-status-view {
  padding-top: 20px;

  .action-btn-group {
    display: flex;
    flex-direction: row;
    align-items: flex-start;
    gap: 0.75rem;
    padding: 0.75rem;
    margin-bottom: 1rem;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);

    :deep(.pv-field-horizontal) {
      padding: 0;
      margin: 0;

      .label-title {
        width: auto;
        font-size: 0.8125rem;
      }
    }
  }
  .is-loading {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px;
    color: var(--primary-color);
    font-size: 0.8125rem;

    i {
      display: inline-block;
    }
  }

  .is-expanding {
    display: flex;
    justify-content: center;
    align-items: center;
    height: 100px;
    color: var(--text-secondary);

    i {
      margin-right: 8px;
      color: var(--primary-color);
    }
  }

  #tasks-status {
    min-width: 1440px;
    border: 1px solid var(--border-color);
    border-radius: var(--radius-sm);
    overflow: hidden;
    margin-bottom: 30px;

    .table-toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border-color);

      .section-title {
        margin: 0;
        font-size: 1rem;
        font-weight: 600;
        color: var(--text-primary);
      }
    }

    // Note: Expand row content styles are in global.less under #tasks-status
    // because template-rendered elements inside DataTable expansion lack scoped attributes.
  }
}
</style>

<style lang="less">
/* MultiSelect header — global (unscoped) because PrimeVue portals to body */
.p-multiselect-header {
  display: none;
}

.select-all-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  cursor: pointer;
  font-size: 0.875rem;
  color: var(--text-primary);
}

/* Failure analysis (PCP-27520) — global: DataTable cells and the log highlight
   element (created at runtime) carry no scoped attribute. */
#tasks-status {
  .failed-status {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
  }

  /* Reason badge: colours and icons as in the failure analysis dialog (option A
     of the badge review): light pills, so they stay apart from the solid Failed tag. */
  .analysis-reason {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.125rem 0.625rem;
    border: 1px solid transparent;
    border-radius: 999px;
    font: inherit;
    font-size: 0.75rem;
    font-weight: 600;
    line-height: 1.5;
    white-space: nowrap;
    cursor: pointer;

    .reason-label {
      font-weight: 500;
      opacity: 0.8;
    }

    .reason-go {
      font-size: 0.65rem;
      opacity: 0;
      transition: opacity 0.15s;
    }

    &:hover,
    &:focus-visible {
      text-decoration: underline;

      .reason-go {
        opacity: 0.8;
      }
    }

    &.tone-danger {
      color: var(--danger-dark);
      background: var(--danger-light);
      border-color: #fbd0d0;
    }

    &.tone-warn {
      color: var(--warning-dark);
      background: var(--warning-light);
      border-color: #efd9b4;
    }

    &.tone-muted {
      color: var(--text-secondary);
      background: var(--bg-secondary);
      border-color: var(--palette-light);
    }
  }

  /* Instance / Tests (PCP-27736): the names share one width, so the labels line up. */
  .instance-tests {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .instance-name {
    display: inline-block;
    box-sizing: border-box;
    width: calc(var(--instance-width, 20) * 1ch + 14px);
    padding: 1px 6px;
    font-family: ui-monospace, Consolas, monospace;
    font-size: 12px;
    color: #0f172a;
    background: #f1f5f9;
    border: 1px solid #e2e8f0;
    border-radius: 4px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: middle;
  }

  .instance-none {
    color: var(--text-secondary);
  }

  .tests-label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 9px;
    border: 1px solid #bfdbfe;
    border-radius: 10px;
    font: inherit;
    font-size: 0.75rem;
    font-weight: 600;
    color: #1d4ed8;
    background: #eff6ff;
    white-space: nowrap;
    cursor: pointer;

    &:hover,
    &:focus-visible {
      background: #dbeafe;
    }
  }

  @media (max-width: 1280px) {
    .instance-tests {
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
    }
  }

  .log-line-highlight {
    color: inherit;
    background: rgba(255, 200, 0, 0.4);
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
}
</style>
