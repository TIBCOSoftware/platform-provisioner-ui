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

import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';

const runLabels = await import('./runLabels.js');

// TP_MCP_TEST_SELECTED, copied verbatim from
// cicinfra-cic2-provisioner-webui charts/provisioner-config-cloud/recipes/pp-deploy-on-prem-tp-gcp-k3s.yaml
// (master, PCP-27685). The tests label must be set exactly when this prints "true":
// change both together.
const RECIPE_TEST_SELECTED = '$([ "${GUI_TP_MCP_TEST_TOOLS_INSTALL:-false}" = "true" ] && [ "${GUI_GCP_INSTANCE_INSTALL_TP:-true}" = "true" ] && ( [ "${GUI_TP_MCP_TEST_AUTORUN:-full}" = "smoke" ] || [ "${GUI_TP_MCP_TEST_AUTORUN:-full}" = "full" ] || [ "${GUI_TP_MCP_TEST_AUTORUN_O11Y:-off}" = "smoke" ] || [ "${GUI_TP_MCP_TEST_AUTORUN_O11Y:-off}" = "full" ] || [ "${GUI_TP_MCP_TEST_AUTORUN_O11Y:-off}" = "true" ] ) && echo true || echo false)';

const KEYS = ['GUI_TP_MCP_TEST_TOOLS_INSTALL', 'GUI_GCP_INSTANCE_INSTALL_TP', 'GUI_TP_MCP_TEST_AUTORUN', 'GUI_TP_MCP_TEST_AUTORUN_O11Y'];
// undefined = not in guiEnv (the recipe default applies)
const VALUES = {
  GUI_TP_MCP_TEST_TOOLS_INSTALL: [undefined, true, false, 'true', ''],
  GUI_GCP_INSTANCE_INSTALL_TP: [undefined, true, false],
  GUI_TP_MCP_TEST_AUTORUN: [undefined, '', 'off', 'smoke', 'full'],
  GUI_TP_MCP_TEST_AUTORUN_O11Y: [undefined, '', 'off', 'smoke', 'full', true, 'true'],
};

const combinations = () =>
  KEYS.reduce((all, key) => all.flatMap((env) => VALUES[key].map((value) => (value === undefined ? env : { ...env, [key]: value }))), [{}]);

const hasBash = spawnSync('bash', ['-c', 'true']).status === 0;

describe('testModes', () => {
  it.skipIf(!hasBash)("selects tests exactly when the recipe's TP_MCP_TEST_SELECTED is true", () => {
    const envs = combinations();
    // The same test without its subshells ($(...) and ( ... ) become a group): a fork per
    // combination takes minutes under Git Bash.
    const test = RECIPE_TEST_SELECTED.slice(2, -1).replace(' ( [', ' { [').replace(' ] ) &&', ' ]; } &&');
    expect(test).not.toMatch(/\(|\)/);
    // One shell for every combination (the script on stdin), each with only its own values set.
    const script = envs
      .map((env) => `unset ${KEYS.join(' ')}; ${Object.entries(env).map(([k, v]) => `${k}='${v}'; `).join('')}${test}`)
      .join('\n');
    const result = spawnSync('bash', ['-s'], { input: script, encoding: 'utf8' });
    expect(result.status).toBe(0);
    const recipe = result.stdout.trim().split(/\r?\n/);
    expect(recipe).toHaveLength(envs.length);
    envs.forEach((env, i) => {
      expect({ env, selected: runLabels.testModes(env).length > 0 }).toEqual({ env, selected: recipe[i] === 'true' });
    });
    // The matrix covers both answers.
    expect(recipe).toContain('true');
    expect(recipe).toContain('false');
  });

  it.each([
    [{ GUI_TP_MCP_TEST_TOOLS_INSTALL: true }, ['hub-full']],
    [{ GUI_TP_MCP_TEST_TOOLS_INSTALL: true, GUI_TP_MCP_TEST_AUTORUN: 'smoke', GUI_TP_MCP_TEST_AUTORUN_O11Y: 'smoke' }, ['hub-smoke', 'o11y-smoke']],
    [{ GUI_TP_MCP_TEST_TOOLS_INSTALL: 'true', GUI_TP_MCP_TEST_AUTORUN: 'off', GUI_TP_MCP_TEST_AUTORUN_O11Y: 'full' }, ['o11y-full']],
    // An o11y auto-run saved before PCP-27685 is a boolean: true means full.
    [{ GUI_TP_MCP_TEST_TOOLS_INSTALL: true, GUI_TP_MCP_TEST_AUTORUN: 'off', GUI_TP_MCP_TEST_AUTORUN_O11Y: true }, ['o11y-full']],
    [{ GUI_TP_MCP_TEST_TOOLS_INSTALL: true, GUI_TP_MCP_TEST_AUTORUN: 'off', GUI_TP_MCP_TEST_AUTORUN_O11Y: 'off' }, []],
    [{ GUI_TP_MCP_TEST_TOOLS_INSTALL: true, GUI_GCP_INSTANCE_INSTALL_TP: false }, []],
    [{ GUI_TP_MCP_TEST_AUTORUN: 'smoke' }, []],
    [undefined, []],
  ])('reads the modes of %j', (guiEnv, modes) => {
    expect(runLabels.testModes(guiEnv)).toEqual(modes);
  });
});

describe('instanceName', () => {
  it.each([
    [{ GUI_GCP_INSTANCE_NAME: 'ins-a', GUI_AWS_INSTANCE_NAME: 'aws-b' }, 'ins-a'],
    [{ GUI_GCP_INSTANCE_NAME: '', GUI_AWS_INSTANCE_NAME: 'aws-b' }, 'aws-b'],
    [{ note: 'x' }, ''],
    [undefined, ''],
  ])('reads %j', (guiEnv, name) => {
    expect(runLabels.instanceName(guiEnv)).toBe(name);
  });

  it('falls back to the AWS name when the GCP one cleans away to nothing', () => {
    const clean = (value) => value.replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '');
    expect(runLabels.instanceName({ GUI_GCP_INSTANCE_NAME: '---', GUI_AWS_INSTANCE_NAME: 'aws-b' }, clean)).toBe('aws-b');
    expect(runLabels.instanceName({ GUI_GCP_INSTANCE_NAME: 'ins-a', GUI_AWS_INSTANCE_NAME: 'aws-b' }, clean)).toBe('ins-a');
  });
});

describe('label keys', () => {
  const original = process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY;
  afterEach(() => {
    process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY = original;
  });

  it('share the prefix of the create-by label', () => {
    process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY = 'env.cloud.tibco.com/create-by';
    expect(runLabels.instanceLabelKey()).toBe('env.cloud.tibco.com/instance');
    expect(runLabels.testsLabelKey()).toBe('env.cloud.tibco.com/tests');
  });

  it('have no prefix when the create-by label has none', () => {
    process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY = 'created-by';
    expect(runLabels.instanceLabelKey()).toBe('instance');
    expect(runLabels.testsLabelKey()).toBe('tests');
  });
});
