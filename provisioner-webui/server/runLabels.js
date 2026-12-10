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

'use strict';

// The instance and tests labels of a PipelineRun (PCP-27736), written when the run is created
// and shown on the status page: which GCP / AWS instance the run deploys, and which
// post-install tests (PCP-27522) it runs.
//
// Their keys share the prefix of the create-by label (e.g. env.cloud.tibco.com/), so no
// chart or env change is needed.

/** The key of a label under the same prefix as the create-by label: "<prefix>/<name>". */
const labelKey = (name) => {
  const createBy = process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY || '';
  const slash = createBy.lastIndexOf('/');
  return slash === -1 ? name : `${createBy.substring(0, slash + 1)}${name}`;
};

const instanceLabelKey = () => labelKey('instance');
const testsLabelKey = () => labelKey('tests');

// A recipe value as the pipeline sees it: `${VAR:-default}` also takes the default for an
// empty value. guiEnv values may be booleans or numbers, the shell only sees their text.
const envValue = (guiEnv, key, fallback) => {
  const value = guiEnv?.[key];
  return value === undefined || value === null || value === '' ? fallback : String(value);
};

const MODES = ['smoke', 'full'];

/**
 * The post-install test modes a run selected, e.g. ['hub-smoke', 'o11y-full'], or [] when
 * none. The same rule as the recipe's TP_MCP_TEST_SELECTED (pp-deploy-on-prem-tp-gcp-k3s.yaml
 * in cicinfra-cic2-provisioner-webui): the test tools are installed with TP, and the Hub or
 * the o11y-service auto-run is on at smoke or full. An old saved `true` for o11y means full
 * (PCP-27685). Only that recipe's form sets GUI_TP_MCP_TEST_TOOLS_INSTALL, so other recipes
 * never get the label.
 *
 * @param {object} guiEnv the recipe's meta.guiEnv
 * @returns {string[]}
 */
const testModes = (guiEnv) => {
  if (envValue(guiEnv, 'GUI_TP_MCP_TEST_TOOLS_INSTALL', 'false') !== 'true' || envValue(guiEnv, 'GUI_GCP_INSTANCE_INSTALL_TP', 'true') !== 'true') {
    return [];
  }
  const hub = envValue(guiEnv, 'GUI_TP_MCP_TEST_AUTORUN', 'full');
  const o11y = envValue(guiEnv, 'GUI_TP_MCP_TEST_AUTORUN_O11Y', 'off');
  const modes = [];
  if (MODES.includes(hub)) {
    modes.push(`hub-${hub}`);
  }
  if (MODES.includes(o11y) || o11y === 'true') {
    modes.push(`o11y-${o11y === 'true' ? 'full' : o11y}`);
  }
  return modes;
};

/**
 * The instance a run deploys: the GCP instance name, else the AWS one ('' when neither).
 * Each name is cleaned (e.g. into a label value) before the choice, so a GCP name that cleans
 * away to nothing does not hide the AWS one.
 *
 * @param {object} guiEnv the recipe's meta.guiEnv
 * @param {function(string): string} [clean] applied to each candidate
 * @returns {string}
 */
const instanceName = (guiEnv, clean = (value) => value) =>
  clean(envValue(guiEnv, 'GUI_GCP_INSTANCE_NAME', '')) || clean(envValue(guiEnv, 'GUI_AWS_INSTANCE_NAME', ''));

module.exports = {
  labelKey,
  instanceLabelKey,
  testsLabelKey,
  testModes,
  instanceName,
};
