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

import { describe, it, expect, beforeEach } from 'vitest';
import yaml from 'js-yaml';

// Import the module — changeMetadata and isTemplateAccessible are now exported
const k8s = await import('./k8s.js');

// A valid Kubernetes label value: empty, or <=63 chars of alphanumerics / '-' /
// '_' / '.' that begin and end with an alphanumeric. A value that fails this is
// exactly what makes the k8s API reject a PipelineRun with a 422 (PCP-19684).
// (dash kept last in the char class so it is an unambiguous literal, not a range)
const LABEL_VALUE_RE = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,61}[a-zA-Z0-9])?)?$/;

describe('changeMetadata', () => {
  let data;

  beforeEach(() => {
    data = {
      metadata: {
        name: 'test-pipeline',
        labels: {}
      },
      spec: {
        params: []
      }
    };
  });

  it('should set account and action labels', () => {
    k8s.changeMetadata(data, 'my-account', 'deploy', null, null);
    expect(data.metadata.labels['account']).toBe('my-account');
    expect(data.metadata.labels['action']).toBe('deploy');
  });

  it('should extract note from input param', () => {
    const inputJson = JSON.stringify({ meta: { guiEnv: { note: 'test-note' } } });
    data.spec.params = [{ name: 'input', value: inputJson }];
    k8s.changeMetadata(data, 'acc', 'deploy', null, null);
    expect(data.metadata.labels['note']).toBe('test-note');
  });

  it('should set empty note when input has no note field', () => {
    const inputJson = JSON.stringify({ meta: {} });
    data.spec.params = [{ name: 'input', value: inputJson }];
    k8s.changeMetadata(data, 'acc', 'deploy', null, null);
    expect(data.metadata.labels['note']).toBe('');
  });

  // PCP-19684: a note with spaces / label-invalid characters must not be written
  // verbatim — it has to come out as a value the k8s API will accept (no 422).
  it('should sanitize a note containing spaces into a valid k8s label value', () => {
    const inputJson = JSON.stringify({ meta: { guiEnv: { note: 'my deploy note' } } });
    data.spec.params = [{ name: 'input', value: inputJson }];
    k8s.changeMetadata(data, 'acc', 'deploy', null, null);
    expect(data.metadata.labels['note']).toMatch(LABEL_VALUE_RE);
    expect(data.metadata.labels['note']).not.toMatch(/\s/);
  });

  it('should leave an already label-safe note unchanged', () => {
    const inputJson = JSON.stringify({ meta: { guiEnv: { note: 'release-1.19.0' } } });
    data.spec.params = [{ name: 'input', value: inputJson }];
    k8s.changeMetadata(data, 'acc', 'deploy', null, null);
    expect(data.metadata.labels['note']).toBe('release-1.19.0');
  });

  it('should produce a valid k8s label value for arbitrary invalid note characters', () => {
    const inputJson = JSON.stringify({ meta: { guiEnv: { note: 'env: prod / region=us-west-2 !!' } } });
    data.spec.params = [{ name: 'input', value: inputJson }];
    k8s.changeMetadata(data, 'acc', 'deploy', null, null);
    expect(data.metadata.labels['note']).toMatch(LABEL_VALUE_RE);
  });

  it('should truncate a long note to a valid (<=63 char) label value', () => {
    const longNote = 'a'.repeat(80) + ' tail';
    const inputJson = JSON.stringify({ meta: { guiEnv: { note: longNote } } });
    data.spec.params = [{ name: 'input', value: inputJson }];
    k8s.changeMetadata(data, 'acc', 'deploy', null, null);
    expect(data.metadata.labels['note'].length).toBeLessThanOrEqual(63);
    expect(data.metadata.labels['note']).toMatch(LABEL_VALUE_RE);
  });

  it('should reduce an all-invalid note to an empty (still valid) label value', () => {
    const inputJson = JSON.stringify({ meta: { guiEnv: { note: '!!!' } } });
    data.spec.params = [{ name: 'input', value: inputJson }];
    k8s.changeMetadata(data, 'acc', 'deploy', null, null);
    expect(data.metadata.labels['note']).toBe('');
    expect(data.metadata.labels['note']).toMatch(LABEL_VALUE_RE);
  });

  it('should set name label and metadata.name when name provided', () => {
    k8s.changeMetadata(data, 'acc', 'deploy', 'custom-name', null);
    expect(data.metadata.labels['name']).toBe('custom-name');
    expect(data.metadata.name).toBe('custom-name');
  });

  it('should generate unique metadata.name when no name provided', () => {
    k8s.changeMetadata(data, 'acc', 'deploy', null, null);
    expect(data.metadata.name).toMatch(/^test-pipeline-acc-\d+$/);
  });

  it('should set created-by label from tenant', () => {
    k8s.changeMetadata(data, 'acc', 'deploy', null, { tenant: 'my-tenant' });
    expect(data.metadata.labels['created-by']).toBe('my-tenant');
  });

  it('should set created-by label from email (strip domain)', () => {
    k8s.changeMetadata(data, 'acc', 'deploy', null, { email: 'user@example.com' });
    expect(data.metadata.labels['created-by']).toBe('user');
  });

  it('should sanitize special characters in created-by', () => {
    k8s.changeMetadata(data, 'acc', 'deploy', null, { tenant: 'user!@#$name' });
    expect(data.metadata.labels['created-by']).toBe('user----name');
  });

  it('should truncate created-by to 63 characters', () => {
    const longName = 'a'.repeat(100);
    k8s.changeMetadata(data, 'acc', 'deploy', null, { tenant: longName });
    expect(data.metadata.labels['created-by'].length).toBeLessThanOrEqual(63);
  });

  it('should strip leading special characters from created-by', () => {
    k8s.changeMetadata(data, 'acc', 'deploy', null, { tenant: '---user' });
    expect(data.metadata.labels['created-by']).toBe('user');
  });

  // PCP-27736: the status page shows the instance and, once the run has ended, its tests.
  const withGuiEnv = (guiEnv) => {
    data.spec.params = [{ name: 'input', value: JSON.stringify({ meta: { guiEnv } }) }];
    k8s.changeMetadata(data, 'acc', 'deploy', null, null);
    return data.metadata.labels;
  };

  it('labels the instance and the selected test modes', () => {
    const labels = withGuiEnv({ GUI_GCP_INSTANCE_NAME: 'ins-owen-mcp-181', GUI_TP_MCP_TEST_TOOLS_INSTALL: true, GUI_TP_MCP_TEST_AUTORUN: 'smoke', GUI_TP_MCP_TEST_AUTORUN_O11Y: 'smoke' });
    expect(labels['instance']).toBe('ins-owen-mcp-181');
    expect(labels['tests']).toBe('hub-smoke.o11y-smoke');
  });

  it('labels the AWS instance when there is no GCP one, sanitized', () => {
    const labels = withGuiEnv({ GUI_AWS_INSTANCE_NAME: 'my aws/instance' });
    expect(labels['instance']).toBe('my-aws-instance');
    expect(labels['instance']).toMatch(LABEL_VALUE_RE);
  });

  it('labels the AWS instance when the GCP name is not a valid label value', () => {
    expect(withGuiEnv({ GUI_GCP_INSTANCE_NAME: '---', GUI_AWS_INSTANCE_NAME: 'aws-b' })['instance']).toBe('aws-b');
  });

  it('sets neither label for a run without an instance or tests', () => {
    const labels = withGuiEnv({ note: 'n', GUI_TP_MCP_TEST_TOOLS_INSTALL: false });
    expect(labels).not.toHaveProperty('instance');
    expect(labels).not.toHaveProperty('tests');
  });
});

// Recipes read the caller only from meta.guiEnv.actorEmail (e.g. the GCE `owner`
// label). Before this was stamped server-side, only the web UI front end set it,
// so every MCP / REST run created an unowned instance.
describe('stampActorEmail', () => {
  it('stamps the authenticated email when the client sent none (MCP / REST)', () => {
    const content = { meta: { guiEnv: { GUI_GCP_INSTANCE_NAME: 'ins-a' } } };
    k8s.stampActorEmail(content, { email: 'alice@tibco.com' });
    expect(content.meta.guiEnv.actorEmail).toBe('alice@tibco.com');
    expect(content.meta.guiEnv.GUI_GCP_INSTANCE_NAME).toBe('ins-a');
  });

  it('overwrites a client-supplied actorEmail instead of trusting it', () => {
    const content = { meta: { guiEnv: { actorEmail: 'bob@tibco.com' } } };
    k8s.stampActorEmail(content, { email: 'alice@tibco.com' });
    expect(content.meta.guiEnv.actorEmail).toBe('alice@tibco.com');
  });

  it('creates guiEnv when the recipe has meta but no guiEnv', () => {
    const content = { meta: {} };
    k8s.stampActorEmail(content, { email: 'alice@tibco.com' });
    expect(content.meta.guiEnv).toEqual({ actorEmail: 'alice@tibco.com' });
  });

  it('leaves content untouched for a tenant token, which carries no user email', () => {
    const content = { meta: { guiEnv: { actorEmail: 'svc@tibco.com' } } };
    k8s.stampActorEmail(content, { tenant: 'automation' });
    expect(content.meta.guiEnv.actorEmail).toBe('svc@tibco.com');
  });

  it('does not invent a meta block for a non-recipe payload', () => {
    const content = { tasks: [] };
    k8s.stampActorEmail(content, { email: 'alice@tibco.com' });
    expect(content.meta).toBeUndefined();
  });
});

describe('isTemplateAccessible', () => {
  const groupsKey = process.env.PIPELINE_TEMPLATE_LABEL_KEY_CONFIG_GROUPS;

  it('should return false when account is null', () => {
    expect(k8s.isTemplateAccessible({}, null)).toBe(false);
  });

  it('should return false when account is empty array', () => {
    expect(k8s.isTemplateAccessible({}, [])).toBe(false);
  });

  it('should return true for admin user', () => {
    const template = { metadata: { annotations: {} } };
    expect(k8s.isTemplateAccessible(template, [{ id: 'admin' }])).toBe(true);
  });

  it('should return true when no config-groups annotation exists', () => {
    const template = { metadata: { annotations: {} } };
    expect(k8s.isTemplateAccessible(template, [{ id: 'tenant1' }])).toBe(true);
  });

  it('should return true when config-groups.all is true', () => {
    const template = {
      metadata: { annotations: { [groupsKey]: JSON.stringify({ all: true }) } }
    };
    expect(k8s.isTemplateAccessible(template, [{ id: 'tenant1' }])).toBe(true);
  });

  it('should return true when tenant is in config-groups.tenants', () => {
    const template = {
      metadata: { annotations: { [groupsKey]: JSON.stringify({ tenants: ['tenant1', 'tenant2'] }) } }
    };
    expect(k8s.isTemplateAccessible(template, [{ id: 'tenant1' }])).toBe(true);
  });

  it('should return false when tenant is not in config-groups.tenants', () => {
    const template = {
      metadata: { annotations: { [groupsKey]: JSON.stringify({ tenants: ['tenant1'] }) } }
    };
    expect(k8s.isTemplateAccessible(template, [{ id: 'tenant2' }])).toBe(false);
  });

  it('should return false when config-groups is invalid JSON', () => {
    const template = {
      metadata: { annotations: { [groupsKey]: 'not-valid-json' } }
    };
    expect(k8s.isTemplateAccessible(template, [{ id: 'tenant1' }])).toBe(false);
  });

  it('should return false when config-groups.all is false and no tenants', () => {
    const template = {
      metadata: { annotations: { [groupsKey]: JSON.stringify({ all: false }) } }
    };
    expect(k8s.isTemplateAccessible(template, [{ id: 'tenant1' }])).toBe(false);
  });
});

describe('stripPipelineRunFields', () => {
  it('should remove spec from item', () => {
    const item = { spec: { params: [{ name: 'input' }] }, metadata: {}, status: {} };
    k8s.stripPipelineRunFields(item);
    expect(item.spec).toBeUndefined();
  });

  it('should remove metadata.managedFields', () => {
    const item = { metadata: { name: 'test', managedFields: [{ manager: 'kubectl' }] }, status: {} };
    k8s.stripPipelineRunFields(item);
    expect(item.metadata.managedFields).toBeUndefined();
    expect(item.metadata.name).toBe('test');
  });

  it('should remove metadata.annotations', () => {
    const item = { metadata: { name: 'test', annotations: { key: 'value' } }, status: {} };
    k8s.stripPipelineRunFields(item);
    expect(item.metadata.annotations).toBeUndefined();
    expect(item.metadata.name).toBe('test');
  });

  it('should remove status.provenance', () => {
    const item = { metadata: {}, status: { conditions: [{ type: 'Succeeded' }], provenance: { refSource: {} } } };
    k8s.stripPipelineRunFields(item);
    expect(item.status.provenance).toBeUndefined();
    expect(item.status.conditions).toEqual([{ type: 'Succeeded' }]);
  });

  it('should strip all four fields at once', () => {
    const item = {
      spec: { params: [] },
      metadata: { name: 'run-1', managedFields: [], annotations: { a: 'b' }, labels: { x: 'y' } },
      status: { conditions: [], provenance: {}, childReferences: [] }
    };
    k8s.stripPipelineRunFields(item);
    expect(item.spec).toBeUndefined();
    expect(item.metadata).toEqual({ name: 'run-1', labels: { x: 'y' } });
    expect(item.status).toEqual({ conditions: [], childReferences: [] });
  });

  it('should not crash when metadata is missing', () => {
    const item = { status: { provenance: {} } };
    expect(() => k8s.stripPipelineRunFields(item)).not.toThrow();
    expect(item.status.provenance).toBeUndefined();
  });

  it('should not crash when status is missing', () => {
    const item = { metadata: { managedFields: [] } };
    expect(() => k8s.stripPipelineRunFields(item)).not.toThrow();
    expect(item.metadata.managedFields).toBeUndefined();
  });

  it('should remove input param from pipelineSpec.finally[*].params', () => {
    const item = {
      metadata: {},
      status: {
        pipelineSpec: {
          tasks: [],
          finally: [{
            name: 'cleanup',
            params: [
              { name: 'input', value: '{"large":"json"}' },
              { name: 'status', value: 'done' }
            ]
          }]
        }
      }
    };
    k8s.stripPipelineRunFields(item);
    expect(item.status.pipelineSpec.finally[0].params).toEqual([{ name: 'status', value: 'done' }]);
  });

  it('should remove input param from pipelineSpec.tasks[*].params', () => {
    const item = {
      metadata: {},
      status: {
        pipelineSpec: {
          tasks: [{
            name: 'task-1',
            params: [
              { name: 'input', value: '{"meta":{"very":"large json"}}' },
              { name: 'awsAccount', value: 'gcp-123' },
              { name: 'awsRegion', value: 'us-west-2' }
            ]
          }]
        }
      }
    };
    k8s.stripPipelineRunFields(item);
    expect(item.status.pipelineSpec.tasks[0].params).toEqual([
      { name: 'awsAccount', value: 'gcp-123' },
      { name: 'awsRegion', value: 'us-west-2' }
    ]);
  });

  it('should remove input param from all tasks', () => {
    const item = {
      metadata: {},
      status: {
        pipelineSpec: {
          tasks: [
            { name: 't1', params: [{ name: 'input', value: 'big' }, { name: 'foo', value: 'bar' }] },
            { name: 't2', params: [{ name: 'input', value: 'big2' }] }
          ]
        }
      }
    };
    k8s.stripPipelineRunFields(item);
    expect(item.status.pipelineSpec.tasks[0].params).toEqual([{ name: 'foo', value: 'bar' }]);
    expect(item.status.pipelineSpec.tasks[1].params).toEqual([]);
  });

  it('should handle tasks without params', () => {
    const item = {
      metadata: {},
      status: { pipelineSpec: { tasks: [{ name: 't1' }] } }
    };
    expect(() => k8s.stripPipelineRunFields(item)).not.toThrow();
  });
});

describe('normalizeError (PCP-19676)', () => {
  it('should not throw and should surface the message for a plain Error', () => {
    // Regression: the old `e.error.message` threw on a plain Error (no .error),
    // producing "Cannot read properties of undefined (reading 'message')" and
    // masking the true failure.
    const e = new Error('real underlying failure');
    let result;
    expect(() => { result = k8s.normalizeError(e); }).not.toThrow();
    expect(result).toBe('real underlying failure');
  });

  it('should surface the k8s API Status message from axios response.data', () => {
    const e = new Error('Request failed with status code 400');
    e.response = { status: 400, data: { kind: 'Status', message: 'admission webhook denied the request', reason: 'BadRequest', code: 400 } };
    expect(k8s.normalizeError(e)).toBe('admission webhook denied the request');
  });

  it('should fall back to response.data.reason when no message present', () => {
    const e = new Error('Request failed with status code 404');
    e.response = { status: 404, data: { kind: 'Status', reason: 'NotFound', code: 404 } };
    expect(k8s.normalizeError(e)).toBe('NotFound');
  });

  it('should surface a string response body', () => {
    const e = new Error('Request failed with status code 500');
    e.response = { status: 500, data: 'Internal Server Error' };
    expect(k8s.normalizeError(e)).toBe('Internal Server Error');
  });

  it('should serialize an API body object that has no message or reason', () => {
    const e = new Error('Request failed with status code 422');
    e.response = { status: 422, data: { code: 422, details: { causes: ['bad field'] } } };
    expect(k8s.normalizeError(e)).toBe('{"code":422,"details":{"causes":["bad field"]}}');
  });

  it('should not throw on a non-serializable (circular) API body', () => {
    const circular = { code: 500 };
    circular.self = circular;
    const e = new Error('boom');
    e.response = { status: 500, data: circular };
    let result;
    expect(() => { result = k8s.normalizeError(e); }).not.toThrow();
    expect(result).toBe('boom');
  });

  it('should fall back to e.message when there is no response body', () => {
    const e = new Error('socket hang up');
    expect(k8s.normalizeError(e)).toBe('socket hang up');
  });

  it('should still honor the legacy { error: { message } } shape', () => {
    const e = { error: { message: 'legacy nested message' } };
    expect(k8s.normalizeError(e)).toBe('legacy nested message');
  });

  it('should return "Unknown error" for null/undefined/empty errors', () => {
    expect(k8s.normalizeError(null)).toBe('Unknown error');
    expect(k8s.normalizeError(undefined)).toBe('Unknown error');
    expect(k8s.normalizeError({})).toBe('Unknown error');
  });
});

// PCP-19160: the AI prompt travels inside the recipe as base64 (eval-safe).
describe('buildPipelineParams (PCP-19160)', () => {
  const recipeWith = (guiEnv) => ({ kind: 'generic-runner', meta: { guiEnv: { note: 'n', ...guiEnv } } });
  const guiEnvOf = (params) => JSON.parse(params[0].value).meta.guiEnv;
  const LEGACY_KEY = 'GUI_AI_ANALYSIS_PROMPT_B64'; // must never be created
  const decode = (b64) => Buffer.from(b64, 'base64').toString('utf8');
  const on = (prompt) => guiEnvOf(k8s.buildPipelineParams(recipeWith({ GUI_AI_ANALYSIS_ENABLE: true, GUI_AI_ANALYSIS_PROMPT: prompt })));

  it('replaces the prompt in place and never creates a _B64 key', () => {
    const env = on('hello');
    expect(LEGACY_KEY in env).toBe(false);
    expect(env.GUI_AI_ANALYSIS_PROMPT).toBe(Buffer.from('hello').toString('base64'));
  });

  it('sends only the input param', () => {
    const params = k8s.buildPipelineParams(recipeWith({ GUI_AI_ANALYSIS_ENABLE: true, GUI_AI_ANALYSIS_PROMPT: 'p' }));
    expect(params.map(p => p.name)).toEqual(['input']);
  });

  it.each([[true, true], ['true', true], ['TRUE', true], [false, false], ['false', false], [undefined, false]])(
    'GUI_AI_ANALYSIS_ENABLE=%s -> boolean %s', (flag, expected) => {
      const env = guiEnvOf(k8s.buildPipelineParams(recipeWith({ GUI_AI_ANALYSIS_ENABLE: flag, GUI_AI_ANALYSIS_PROMPT: 'p' })));
      expect(env.GUI_AI_ANALYSIS_ENABLE).toBe(expected);
      expect(LEGACY_KEY in env).toBe(false);
      expect(env.GUI_AI_ANALYSIS_PROMPT).toBe(expected ? Buffer.from('p').toString('base64') : '');
      expect(env.note).toBe('n');
    });

  it('round-trips hostile and non-ASCII prompts exactly', () => {
    ['two words', `it's "q"`, '$(touch x)', 'a; rm -rf /', '`id`', 'line1\nline2\ttab', '中文 prompt é 🙂'].forEach(prompt => {
      expect(decode(on(prompt).GUI_AI_ANALYSIS_PROMPT)).toBe(prompt);
    });
  });

  it('produces an eval-safe base64 value', () => {
    expect(on('a; $(touch x) "q" 中文 ???>>>').GUI_AI_ANALYSIS_PROMPT).toMatch(/^[A-Za-z0-9+/=]*$/);
  });

  it('caps the prompt at 2000 bytes of UTF-8 before encoding', () => {
    // ASCII: 1 byte per char
    expect(decode(on('x'.repeat(3000)).GUI_AI_ANALYSIS_PROMPT)).toBe('x'.repeat(2000));
    // CJK: 3 bytes per char -> 666 chars = 1998 bytes, no partial character
    const cjk = '中'.repeat(1000);
    const cjkOut = decode(on(cjk).GUI_AI_ANALYSIS_PROMPT);
    expect(cjkOut).toBe('中'.repeat(666));
    expect(Buffer.byteLength(cjkOut, 'utf8')).toBe(1998);
    // Emoji: 4 bytes (surrogate pair) at every offset near the boundary
    [0, 1, 2, 3].forEach(pad => {
      const text = 'a'.repeat(1996 + pad) + '🙂'.repeat(10);
      const b64 = on(text).GUI_AI_ANALYSIS_PROMPT;
      const out = decode(b64);
      expect(out).not.toContain('\uFFFD');
      expect(text.startsWith(out)).toBe(true);
      expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(2000);
      expect(b64.length).toBeLessThanOrEqual(2668);
    });
    // exactly at the cap is untouched
    expect(decode(on('y'.repeat(2000)).GUI_AI_ANALYSIS_PROMPT)).toBe('y'.repeat(2000));
    expect(on('x'.repeat(100000)).GUI_AI_ANALYSIS_PROMPT.length).toBeLessThanOrEqual(2668);
  });

  it('gives an empty prompt value for an empty or missing prompt', () => {
    expect(on('').GUI_AI_ANALYSIS_PROMPT).toBe('');
    expect(on(undefined).GUI_AI_ANALYSIS_PROMPT).toBe('');
  });

  it('disabled drops the prompt even when one is set', () => {
    const env = guiEnvOf(k8s.buildPipelineParams(recipeWith({ GUI_AI_ANALYSIS_ENABLE: false, GUI_AI_ANALYSIS_PROMPT: 'secret' })));
    expect(env.GUI_AI_ANALYSIS_PROMPT).toBe('');
  });

  it('passes a recipe without AI keys through untouched', () => {
    const noKeys = recipeWith({});
    const noEnv = { kind: 'generic-runner', meta: {} };
    expect(k8s.buildPipelineParams(noKeys)).toEqual([{ name: 'input', value: JSON.stringify(noKeys, null, 4) }]);
    expect(k8s.buildPipelineParams(noEnv)).toEqual([{ name: 'input', value: JSON.stringify(noEnv, null, 4) }]);
  });

  it('does not mutate the caller object', () => {
    const content = recipeWith({ GUI_AI_ANALYSIS_ENABLE: 'TRUE', GUI_AI_ANALYSIS_PROMPT: 'p' });
    const before = JSON.stringify(content);
    k8s.buildPipelineParams(content);
    expect(JSON.stringify(content)).toBe(before);
  });
});

// PCP-19160: the prompt text (plain or base64) must not reach the server logs.
describe('AI prompt log masking (PCP-19160)', () => {
  const PROMPT = 'my private prompt';
  const MARKER = `<redacted, ${PROMPT.length} chars>`;
  const B64 = Buffer.from(PROMPT).toString('base64');
  const B64_MARKER = `<redacted, ${B64.length} chars>`;
  const recipe = () => ({ meta: { guiEnv: { note: 'n', GUI_AI_ANALYSIS_ENABLE: true, GUI_AI_ANALYSIS_PROMPT: PROMPT } } });

  it('api.js request log: masks the prompt key (raw or base64), body unchanged', () => {
    const body = { aws: { account: '1' }, content: recipe() };
    expect(k8s.maskAiPromptInBody(body).content.meta.guiEnv.GUI_AI_ANALYSIS_PROMPT).toBe(MARKER);
    body.content.meta.guiEnv.GUI_AI_ANALYSIS_PROMPT = B64;
    const before = JSON.stringify(body);
    const logged = k8s.maskAiPromptInBody(body);
    expect(JSON.stringify(logged)).not.toContain(PROMPT);
    expect(JSON.stringify(logged)).not.toContain(B64);
    expect(logged.content.meta.guiEnv.GUI_AI_ANALYSIS_PROMPT).toBe(B64_MARKER);
    expect(JSON.stringify(body)).toBe(before);
  });

  it('post() PipelineRun log: masks the encoded prompt inside the input param, data unchanged', () => {
    const data = { metadata: { name: 'run' }, spec: { params: k8s.buildPipelineParams(recipe()) } };
    expect(data.spec.params[0].value).toContain(B64);
    const before = JSON.stringify(data);
    const logged = k8s.maskAiPromptInResource(data);
    expect(JSON.stringify(logged)).not.toContain(B64);
    expect(JSON.stringify(logged)).not.toContain(PROMPT);
    expect(JSON.parse(logged.spec.params[0].value).meta.guiEnv.GUI_AI_ANALYSIS_PROMPT).toBe(B64_MARKER);
    expect(JSON.parse(logged.spec.params[0].value).meta.guiEnv.note).toBe('n');
    expect(JSON.stringify(data)).toBe(before);
  });

  it('post() PipelineRun log: leaves an input param without a prompt alone', () => {
    const data = { spec: { params: k8s.buildPipelineParams({ kind: 'x', meta: { guiEnv: { note: 'n' } } }) } };
    expect(k8s.maskAiPromptInResource(data).spec.params).toEqual(data.spec.params);
  });

  it('post() savePayload ConfigMap log: recipe.yaml with a prompt is logged by size only, data unchanged', () => {
    const data = { metadata: { name: 'cm' }, data: { 'recipe.yaml': yaml.dump(recipe()) } };
    const before = JSON.stringify(data);
    const logged = k8s.maskAiPromptInResource(data);
    expect(JSON.stringify(logged)).not.toContain(PROMPT);
    expect(logged.data['recipe.yaml']).toBe(`<redacted, ${data.data['recipe.yaml'].length} chars>`);
    expect(JSON.stringify(data)).toBe(before);
  });
});

describe('recipeOfRun (PCP-27520)', () => {
  const run = (value) => ({ spec: { params: [{ name: 'awsAccount', value: 'a' }, { name: 'input', value }] } });

  it('parses a JSON input recipe', () => {
    const recipe = k8s.recipeOfRun(run('{"kind":"generic-runner","meta":{"guiEnv":{"GUI_GCP_INSTANCE_NAME":"ins-1"}}}'));
    expect(recipe.meta.guiEnv.GUI_GCP_INSTANCE_NAME).toBe('ins-1');
  });

  it('parses a YAML input recipe', () => {
    const recipe = k8s.recipeOfRun(run('kind: generic-runner\nmeta:\n  guiEnv:\n    GUI_GCP_INSTANCE_NAME: ins-2\n'));
    expect(recipe.meta.guiEnv.GUI_GCP_INSTANCE_NAME).toBe('ins-2');
  });

  it('returns null for a missing, empty or unreadable input', () => {
    expect(k8s.recipeOfRun({ spec: { params: [] } })).toBeNull();
    expect(k8s.recipeOfRun(undefined)).toBeNull();
    expect(k8s.recipeOfRun(run('  '))).toBeNull();
    expect(k8s.recipeOfRun(run('just a string'))).toBeNull();
    expect(k8s.recipeOfRun(run('key: [unclosed'))).toBeNull();
  });
});
