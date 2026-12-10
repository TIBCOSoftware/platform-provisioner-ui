/*
 * Copyright © 2025. Cloud Software Group, Inc.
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

import type { YAML_EDITOR_CONTENT } from "@/types/props";

export interface PIPELINE_OPTION {
  value: any;
  name: string;
  type: string;
  guiType: string;
  reference: string;
  groupIndex?: number;
  required?: boolean;
  lang?: string;
  description?: string;
  labels?: string[];
  values?: string[];
  error?: string;
  // for guiType: autocomplete
  // dataSourceUrl is the API to get the autocomplete data, it should return an array of string
  dataSourceUrl?: string;

  // for guiType: file, accept is the file type
  // see: https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input/file#accept
  accept?: string;
  fileSize?: number; // in kilobytes

  // array, reference to other reference, e.g. ["meta.fileContent", "meta.deploymentAction"]
  // when current reference is set, the target reference will be disabled
  disableOtherFieldsWhenSet?: string[];
  // when current reference is set, the target reference will be enabled,
  // this has higher priority than disableOtherFieldsWhenSet, better not to use both in the same option
  enableOtherFieldsWhenSet?: string[];
  // array of other boolean field references; when the user changes this field, each target is set
  // to this field's new active value (checked => true, unchecked => false). The user can still
  // change a target afterwards. Not applied on load or YAML edits; non-boolean targets and targets
  // currently disabled by a controlling field are ignored.
  followOtherFieldsWhenChanged?: string[];

  // when true, this option is only visible if ENABLE_UNRELEASED_FEATURE=true is set on the server
  unreleasedFeature?: boolean;

}
export interface PIPELINE_GROUPS {
  index: string | number;
  title: string;
  description: string;
  isValid: boolean;
  options: PIPELINE_OPTION[];
}
export interface PIPELINE {
  id: string;
  name: string;
  description: string;
  defaultValue: string;
  pipelineRun: PIPELINE_RUN;
}
export interface PIPELINES {
  [key: string]: PIPELINE;
}

export interface PIPELINE_RUN {
  apiVersion: string;
  kind: string;
  metadata: PIPELINE_RUN_METADATA;
  spec?: any;
  items?: any[];
  status: PIPELINE_RUN_STATUS;
  info: PIPELINE_RUN_INFO;
  showTaskStatus: { [key: string]: PIPELINE_BASE_STATUS };
  finished: boolean;
  showStatus: PIPELINE_BASE_STATUS;
}

export interface PIPELINE_BASE_STATUS {
  completionTime: Date;
  conditions: TASK_STATUS_CONDITION[];
  podName: string;
  startTime: Date;
}
export interface PIPELINE_RUN_INFO {
  name: string;
  pipeline: string;
  note: string;
  // PCP-27736: from the run's labels; empty for older runs
  instance: string;
  tests: string[];
  namespace: string;
  account: string;
  region: string;
  created: string;
  duration: string;
}
export interface PIPELINE_RUN_METADATA {
  creationTimestamp: Date;
  labels: {
    [key: string]: string;
  };
  name: string;
  namespace: string;
  resourceVersion: string;
  uid: string;
}
export interface PIPELINE_RUN_STATUS extends PIPELINE_BASE_STATUS {
  childReferences: PIPELINE_RUN_STATUS_CHILD_REFERENCES[];
  pipelineSpec: any;
  provenance: any;
  taskRuns: TASK_RUN[];
}
export interface PIPELINE_RUN_STATUS_CHILD_REFERENCES {
  apiVersion: string;
  kind: string;
  name: string;
  pipelineTaskName: string;
}
interface TASK_STATUS_CONDITION {
  status: string;
  reason: string;
}
export interface TASKS_STATUS extends PIPELINE_BASE_STATUS {
  provenance: any;
  sidecars: any[];
  steps: TASK_STATUS_STEP[];
  taskSpec: TASK_STATUS_TASK_SPEC;
}
interface TASK_STATUS_STEP {
  container: string;
  imageID: string;
  name: string;
  terminated: any;
  terminationReason: string;
}
interface TASK_STATUS_TASK_SPEC {
  params: {
    name: string;
    type: string;
  }[];
  sidecars: any[];
  steps: any[];
  volumes: any[];
}
export interface TASK_RUN {
  id: string;
  pipelineTaskName: string;
  status: TASKS_STATUS;
}
export interface PIPELINE_DEPLOY_PARAMS_AWS {
  account: string;
  region: string;
  pipeline: string;
}

export interface PIPELINE_DEPLOY_PARAMS {
  aws: PIPELINE_DEPLOY_PARAMS_AWS;
  content: YAML_EDITOR_CONTENT;
}
export interface PIPELINE_EDITOR_TYPE {
  editor: any;
}
