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

// Responses of GET /cic2-ws/v1/pipelineruns/:id/analysis (PCP-27520).

export type ANALYSIS_STATE = "ready" | "none" | "disabled" | "error";

export interface ANALYSIS_EVIDENCE {
  file?: string;
  line?: number;
  text?: string;
  why?: string;
  verified?: boolean;
  // The matching raw line of the pod log, when it was found there.
  logLine?: string;
  context?: { start: number; line: number; lines: string[] };
}

export interface FAILURE_ANALYSIS {
  schemaVersion?: string;
  complete?: boolean;
  category: string;
  severity?: string;
  error?: string;
  rootCause?: string;
  evidence: ANALYSIS_EVIDENCE[];
  causeEvidence: number | null;
  transient?: boolean;
  recommendations: string[];
  notInLog: string[];
  confidence?: number;
  confidenceBand?: string;
  bandReasons: string[];
  model?: string;
  analyzerVersion?: string;
}

export interface FAILED_STEP {
  taskRun: string;
  pod: string;
  container: string;
}

export interface FAILURE_ANALYSIS_RESPONSE {
  state: ANALYSIS_STATE;
  step: FAILED_STEP | null;
  analysis?: FAILURE_ANALYSIS;
  errorLines?: string[];
  // The whole last ERROR line, when it is short enough to jump to.
  errorJumpLine?: string;
  message?: string;
}

export interface FAILURE_ANALYSIS_SUMMARY {
  state: ANALYSIS_STATE;
  category?: string;
  transient?: boolean;
  confidenceBand?: string;
  summary?: string;
}

// Emitted by the dialog to jump to a cited line in the run's log pane.
export interface LOG_JUMP {
  pod: string;
  container: string;
  logLine: string;
}
