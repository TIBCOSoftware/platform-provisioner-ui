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

// Response of GET /cic2-ws/v1/pipelineruns/:id/test-reports (PCP-27522).

export type TEST_REPORTS_STATE = "ready" | "none" | "pending" | "disabled" | "error";

export interface TEST_REPORT_COUNTS {
  passed?: number;
  failed?: number;
  flaky?: number;
  skipped?: number;
  notRun?: number;
  total?: number;
}

export interface TEST_REPORT {
  package: string;
  runId: string;
  // The report has the console's read-only report.html (older consoles only ship index.html).
  hasReport: boolean;
  // The bundle (<runId>.tar.gz) can be downloaded.
  hasBundle: boolean;
  // The signed link to report.html for the caller (present when hasReport); it expires.
  href?: string;
  title?: string;
  outcome?: string;
  counts?: TEST_REPORT_COUNTS;
  durationMs?: number;
  startedAt?: number;
  endedAt?: number;
}

export interface TEST_REPORTS_RESPONSE {
  state: TEST_REPORTS_STATE;
  reports: TEST_REPORT[];
  message?: string;
}
