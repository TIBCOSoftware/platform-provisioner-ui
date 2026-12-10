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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';

// Native require: the same CJS instance the route uses; collaborators are
// injected through _deps (memory: vitest-server-mock-cjs).
const nodeRequire = createRequire(import.meta.url);
const fa = nodeRequire('./failureAnalysis');

// Shaped after the analysis of staging run generic-runner-gcp-98372901679-1793185861309
// (GCE n2d-standard-16 stockout in us-central1-b, analyzer 1.1.0).
const RAW_ANALYSIS = {
  schemaVersion: '1.6',
  status: 'failure',
  complete: true,
  category: 'capacity',
  severity: 'high',
  error: 'create-ubuntu-instance could not create VM ins-sneha-latest.',
  rootCause: 'Google Compute Engine reported a stockout of n2d-standard-16 capacity in us-central1-b, so create-ubuntu-instance could not create ins-sneha-latest. Retry later.',
  evidence: [
    { file: 'pipeline.log', line: 6, text: 'Adding ***EMAIL*** to instance ins-sneha-latest metadata for ownership tracking', why: 'Identifies the instance.', verified: true },
    { file: 'pipeline.log', line: 31, text: '    reason: stockout', why: 'GCE classifies the failure as a stockout.', verified: true },
  ],
  causeEvidence: 1,
  transient: true,
  recommendations: ['Retry in another zone.'],
  notInLog: [],
  confidence: 0.99,
  confidenceBand: 'high',
  bandReasons: [],
  model: 'gpt-6-sol',
  analyzerVersion: { version: '1.1.0', runbookSha: 'e96bb34d9a7e', bundleDir: '/workspace/ai/bundle' },
  usage: { costUSD: 0.02 },
  symptomSignature: { algo: 'sig2' },
};

const POD_LOG = [
  '### [2026-10-28T11:11:29+0000][INFO]: running task #2, task name: "create-ubuntu-instance"',
  'Adding owner@example.com to instance ins-sneha-latest metadata for ownership tracking',
  'ERROR: (gcloud.compute.instances.create) Could not fetch resource:',
  '  - code: ZONE_RESOURCE_POOL_EXHAUSTED',
  '    reason: stockout',
  '### [2026-10-28T11:11:42+0000][ERROR]: Run task #2 failed after 0 retry/retries',
  'run.sh error',
].join('\n');

const failedRun = {
  metadata: { name: 'generic-runner-gcp-1-1', uid: 'uid-1' },
  status: {
    startTime: '2026-10-28T11:11:01Z',
    completionTime: '2026-10-28T11:12:13Z',
    conditions: [{ status: 'False', reason: 'Failed' }],
    pipelineSpec: { finally: [{ name: 'send-notification-end' }] },
    childReferences: [
      { kind: 'TaskRun', name: 'tr-start', pipelineTaskName: 'send-notification-start' },
      { kind: 'TaskRun', name: 'tr-runner', pipelineTaskName: 'generic-runner' },
      { kind: 'TaskRun', name: 'tr-end', pipelineTaskName: 'send-notification-end' },
    ],
  },
};

const taskRuns = {
  'tr-start': { metadata: { name: 'tr-start' }, status: { podName: 'p-start', startTime: '2026-10-28T11:11:01Z', conditions: [{ status: 'True' }], steps: [{ container: 'step-notify' }] } },
  'tr-runner': {
    metadata: { name: 'tr-runner' },
    status: {
      podName: 'p-runner',
      startTime: '2026-10-28T11:11:05Z',
      conditions: [{ status: 'False' }],
      steps: [{ container: 'step-prepare', terminated: { exitCode: 0 } }, { container: 'step-generic-runner', terminated: { exitCode: 1 } }],
    },
  },
  'tr-end': { metadata: { name: 'tr-end' }, status: { podName: 'p-end', startTime: '2026-10-28T11:12:03Z', conditions: [{ status: 'False' }], steps: [{ container: 'step-notify' }] } },
};

const realDeps = { ...fa._deps };
let k8s;
let s3;

beforeEach(() => {
  fa._cache.clear();
  k8s = {
    getTaskRun: vi.fn(async (_p, { taskRunId }) => taskRuns[taskRunId]),
    getContainerLog: vi.fn(async () => POD_LOG),
    getPipelineRunRecipe: vi.fn(async () => ({ meta: { guiEnv: { GUI_GCP_INSTANCE_NAME: 'ins-sneha-latest' } } })),
  };
  s3 = {
    isEnabled: vi.fn(() => true),
    instanceName: vi.fn((recipe) => recipe?.meta?.guiEnv?.GUI_GCP_INSTANCE_NAME || ''),
    findAnalysis: vi.fn(async () => ({ key: 'reports/k/ai-analysis/analysis.json', analysis: RAW_ANALYSIS })),
  };
  fa._deps.k8s = k8s;
  fa._deps.reportsS3 = s3;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  Object.assign(fa._deps, realDeps);
  vi.restoreAllMocks();
});

describe('sanitizeAnalysis', () => {
  it('keeps only the rendered fields', () => {
    const a = fa.sanitizeAnalysis(RAW_ANALYSIS);
    expect(a).toMatchObject({ category: 'capacity', transient: true, confidenceBand: 'high', model: 'gpt-6-sol', analyzerVersion: '1.1.0', causeEvidence: 1 });
    expect(a).not.toHaveProperty('usage');
    expect(a).not.toHaveProperty('symptomSignature');
    expect(a).not.toHaveProperty('status');
    expect(a.evidence[0]).toEqual(RAW_ANALYSIS.evidence[0]);
  });

  it('tolerates a missing or malformed record', () => {
    const a = fa.sanitizeAnalysis({ category: 'made-up', evidence: 'x', recommendations: [1, 'ok'], confidenceBand: 'huge', causeEvidence: 7 });
    expect(a.category).toBe('unknown');
    expect(a.evidence).toEqual([]);
    expect(a.recommendations).toEqual(['ok']);
    expect(a).not.toHaveProperty('confidenceBand');
    expect(a.causeEvidence).toBeNull();
    expect(fa.sanitizeAnalysis(null).category).toBe('unknown');
  });

  it('caps long text and long lists', () => {
    const a = fa.sanitizeAnalysis({ rootCause: 'x'.repeat(5000), recommendations: Array(50).fill('r') });
    expect(a.rootCause).toHaveLength(2000);
    expect(a.recommendations).toHaveLength(20);
  });
});

describe('firstSentence', () => {
  it('returns the first sentence', () => {
    expect(fa.firstSentence('One thing failed. Then another.')).toBe('One thing failed.');
  });

  it('returns the whole text when there is no sentence end', () => {
    expect(fa.firstSentence('no period here')).toBe('no period here');
    expect(fa.firstSentence(undefined)).toBe('');
  });
});

describe('evidence matching', () => {
  it('treats redaction placeholders as wildcards', () => {
    const m = fa.evidenceMatcher('Adding ***EMAIL*** to instance ins-sneha-latest metadata');
    expect(m('Adding owner@example.com to instance ins-sneha-latest metadata for ownership tracking')).toBe(true);
    expect(m('Adding to instance other metadata')).toBe(false);
  });

  it('escapes regex characters in the cited text', () => {
    const m = fa.evidenceMatcher('ERROR: (gcloud.compute.instances.create) Could not fetch resource:');
    expect(m('ERROR: (gcloud.compute.instances.create) Could not fetch resource:')).toBe(true);
    expect(m('ERROR: Xgcloud.compute.instances.createX Could not fetch resource:')).toBe(false);
  });

  it('refuses text too short to locate reliably', () => {
    expect(fa.evidenceMatcher('***SECRET*** x')).toBeNull();
    expect(fa.evidenceMatcher(undefined)).toBeNull();
  });

  it('attaches the raw log line and its context, last match wins', () => {
    const lines = ['a', 'reason: stockout', 'b', 'c', 'reason: stockout', 'd'];
    const [located] = fa.locateEvidence([{ text: 'reason: stockout', why: 'w' }], lines);
    expect(located.logLine).toBe('reason: stockout');
    expect(located.context).toEqual({ start: 2, line: 5, lines: ['reason: stockout', 'b', 'c', 'reason: stockout', 'd'] });
  });

  it('leaves evidence that is not in the log unchanged', () => {
    const e = { text: 'this line is not in the log at all', why: 'w' };
    expect(fa.locateEvidence([e], ['a', 'b'])).toEqual([e]);
  });
});

describe('extractErrorLines', () => {
  it('returns the last ERROR-looking lines', () => {
    expect(fa.extractErrorLines(POD_LOG.split('\n'))).toEqual([
      'ERROR: (gcloud.compute.instances.create) Could not fetch resource:',
      '### [2026-10-28T11:11:42+0000][ERROR]: Run task #2 failed after 0 retry/retries',
      'run.sh error',
    ]);
  });

  it('skips lines the runner tagged INFO or WARNING even if they mention an error', () => {
    const lines = [
      '### [2026-10-28T17:45:43+0000][INFO]: {"apiVersion": "v1", "tasks": [{"script": {"content": "echo \'ERROR: boom\'"}}]}',
      '### [2026-10-28T17:45:43+0000][WARNING]: retrying after error: timeout',
      'ERROR: boom',
      '### [2026-10-28T17:45:43+0000][ERROR]: Run task #0 failed after 0 retry/retries',
    ];
    expect(fa.extractErrorLines(lines)).toEqual([
      'ERROR: boom',
      '### [2026-10-28T17:45:43+0000][ERROR]: Run task #0 failed after 0 retry/retries',
    ]);
  });

  it('keeps at most 20 lines', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `ERROR ${i}`);
    const out = fa.extractErrorLines(lines);
    expect(out).toHaveLength(20);
    expect(out[19]).toBe('ERROR 29');
  });
});

describe('findFailedStep', () => {
  it('picks the failed non-finally task and its failing step', async () => {
    expect(await fa.findFailedStep(failedRun)).toEqual({ taskRun: 'tr-runner', pod: 'p-runner', container: 'step-generic-runner' });
    expect(k8s.getTaskRun).not.toHaveBeenCalledWith({}, { taskRunId: 'tr-end' });
  });

  it('returns null when no task failed', async () => {
    k8s.getTaskRun.mockResolvedValue({ status: { conditions: [{ status: 'True' }] } });
    expect(await fa.findFailedStep(failedRun)).toBeNull();
  });

  it('survives a task run that can no longer be read', async () => {
    k8s.getTaskRun.mockRejectedValue(new Error('NotFound'));
    expect(await fa.findFailedStep(failedRun)).toBeNull();
  });
});

describe('getFailureAnalysis', () => {
  it('returns the analysis with evidence located in the step log', async () => {
    const result = await fa.getFailureAnalysis(failedRun);
    expect(result.state).toBe('ready');
    expect(result.step).toEqual({ taskRun: 'tr-runner', pod: 'p-runner', container: 'step-generic-runner' });
    expect(result.analysis.evidence[0].logLine).toBe('Adding owner@example.com to instance ins-sneha-latest metadata for ownership tracking');
    expect(result.analysis.evidence[1].logLine).toBe('    reason: stockout');
    expect(result).not.toHaveProperty('errorLines');
    expect(s3.findAnalysis).toHaveBeenCalledWith('generic-runner-gcp-1-1', 'ins-sneha-latest', '2026-10-28T11:11:01Z', '2026-10-28T11:12:13Z');
    expect(k8s.getContainerLog).toHaveBeenCalledWith({ pod: 'p-runner', container: 'step-generic-runner' }, false, 20000);
  });

  it('falls back to the last ERROR lines when there is no analysis', async () => {
    s3.findAnalysis.mockResolvedValue(null);
    const result = await fa.getFailureAnalysis(failedRun);
    expect(result.state).toBe('none');
    expect(result.errorLines).toContain('run.sh error');
    expect(result).not.toHaveProperty('analysis');
  });

  it('falls back without touching S3 when the feature is off', async () => {
    s3.isEnabled.mockReturnValue(false);
    const result = await fa.getFailureAnalysis(failedRun);
    expect(result.state).toBe('disabled');
    expect(result.errorLines.length).toBeGreaterThan(0);
    expect(s3.findAnalysis).not.toHaveBeenCalled();
  });

  it('reports an S3 error without caching it', async () => {
    s3.findAnalysis.mockRejectedValueOnce(new Error('AccessDenied'));
    const first = await fa.getFailureAnalysis(failedRun);
    expect(first.state).toBe('error');
    expect(first.message).not.toContain('AccessDenied');
    const second = await fa.getFailureAnalysis(failedRun);
    expect(second.state).toBe('ready');
    expect(s3.findAnalysis).toHaveBeenCalledTimes(2);
  });

  it('caches the result of a finished run', async () => {
    await fa.getFailureAnalysis(failedRun);
    await fa.getFailureAnalysis(failedRun);
    expect(s3.findAnalysis).toHaveBeenCalledTimes(1);
    expect(k8s.getContainerLog).toHaveBeenCalledTimes(1);
  });

  it('still renders the analysis when the pod log is gone', async () => {
    k8s.getContainerLog.mockRejectedValue(new Error('pods "p-runner" not found'));
    const result = await fa.getFailureAnalysis(failedRun);
    expect(result.state).toBe('ready');
    expect(result.analysis.evidence[0]).not.toHaveProperty('logLine');
  });
});

describe('getAnalysisSummary', () => {
  it('returns the category and the first root-cause sentence', async () => {
    expect(await fa.getAnalysisSummary(failedRun)).toEqual({
      state: 'ready',
      category: 'capacity',
      transient: true,
      confidenceBand: 'high',
      summary: 'Google Compute Engine reported a stockout of n2d-standard-16 capacity in us-central1-b, so create-ubuntu-instance could not create ins-sneha-latest.',
    });
    expect(k8s.getContainerLog).not.toHaveBeenCalled();
  });

  it('returns only the state when there is no analysis', async () => {
    s3.findAnalysis.mockResolvedValue(null);
    expect(await fa.getAnalysisSummary(failedRun)).toEqual({ state: 'none' });
  });

  it('shares the S3 lookup with the full form', async () => {
    await fa.getAnalysisSummary(failedRun);
    await fa.getFailureAnalysis(failedRun);
    expect(s3.findAnalysis).toHaveBeenCalledTimes(1);
  });
});

describe('cross-review regressions (PCP-27520)', () => {
  it('evidence matching stays fast on hostile input (no regex from the text)', () => {
    // Many placeholders with little literal text between them used to compile to
    // a regex with dozens of lazy quantifiers; matching must stay linear.
    const hostile = Array.from({ length: 15 }, (_, i) => `ab${i}***X***`).join(' ');
    const m = fa.evidenceMatcher(hostile);
    const longLine = 'ab0 '.repeat(200000);
    const started = Date.now();
    expect(m(longLine)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('rejects evidence with too many placeholders', () => {
    const text = Array.from({ length: 20 }, () => 'word ***X***').join(' ');
    expect(fa.evidenceMatcher(text)).toBeNull();
  });

  it('a placeholder needs at least one character, at the start, middle and end', () => {
    expect(fa.evidenceMatcher('***X*** to instance ins-1')('owner@x to instance ins-1')).toBe(true);
    expect(fa.evidenceMatcher('***X*** to instance ins-1')('to instance ins-1')).toBe(false);
    // "Adding " + at least one character + " to instance" (the same as the old regex).
    expect(fa.evidenceMatcher('Adding ***X*** to instance')('Adding x to instance')).toBe(true);
    expect(fa.evidenceMatcher('Adding ***X*** to instance')('Adding  to instance')).toBe(false);
    expect(fa.evidenceMatcher('created instance ***X***')('created instance a')).toBe(true);
    expect(fa.evidenceMatcher('created instance ***X***')('created instance ')).toBe(false);
  });

  it('does not send a huge matched log line as the jump target', () => {
    const huge = 'reason: stockout ' + 'x'.repeat(5000);
    const [located] = fa.locateEvidence([{ text: 'reason: stockout' }], ['a', huge]);
    expect(located).not.toHaveProperty('logLine');
    expect(located.context.lines[1]).toHaveLength(2000);
  });

  it('takes the analyzer version from a plain string too', () => {
    expect(fa.sanitizeAnalysis({ analyzerVersion: '1.2.0' }).analyzerVersion).toBe('1.2.0');
  });

  it('caches by run uid, so a reused run name gets its own result', async () => {
    await fa.getAnalysisSummary(failedRun);
    await fa.getAnalysisSummary({ ...failedRun, metadata: { ...failedRun.metadata, uid: 'uid-2' } });
    expect(s3.findAnalysis).toHaveBeenCalledTimes(2);
  });

  it('re-checks "no analysis" after its time-to-live', async () => {
    vi.useFakeTimers();
    try {
      s3.findAnalysis.mockResolvedValue(null);
      await fa.getAnalysisSummary(failedRun);
      await fa.getAnalysisSummary(failedRun);
      expect(s3.findAnalysis).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(11 * 60 * 1000);
      await fa.getAnalysisSummary(failedRun);
      expect(s3.findAnalysis).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not cache a result whose log could not be read', async () => {
    k8s.getContainerLog.mockRejectedValueOnce(new Error('connection reset'));
    const first = await fa.getFailureAnalysis(failedRun);
    expect(first.analysis.evidence[1]).not.toHaveProperty('logLine');
    const second = await fa.getFailureAnalysis(failedRun);
    expect(second.analysis.evidence[1].logLine).toBe('    reason: stockout');
  });

  it('looks up the key without an instance when the recipe has none', async () => {
    k8s.getPipelineRunRecipe.mockResolvedValue(null);
    await fa.getAnalysisSummary(failedRun);
    expect(s3.findAnalysis).toHaveBeenCalledWith('generic-runner-gcp-1-1', '', '2026-10-28T11:11:01Z', '2026-10-28T11:12:13Z');
  });

  it('treats a failed recipe read as a retryable error, not as "no instance"', async () => {
    k8s.getPipelineRunRecipe.mockRejectedValueOnce(new Error('etcd timeout'));
    expect(await fa.getAnalysisSummary(failedRun)).toEqual({ state: 'error' });
    expect(s3.findAnalysis).not.toHaveBeenCalled();
    expect((await fa.getAnalysisSummary(failedRun)).state).toBe('ready');
  });
});

describe('Copilot review regressions (PR #94)', () => {
  it('sends the whole last ERROR line as the jump target, or none when it is too long', () => {
    expect(fa.errorJumpLine(['ok', 'ERROR: boom', 'run.sh error'])).toBe('run.sh error');
    expect(fa.errorJumpLine(['ERROR: ' + 'x'.repeat(3000)])).toBeUndefined();
    expect(fa.errorJumpLine(['nothing here'])).toBeUndefined();
  });

  it('returns the jump target with the fallback lines', async () => {
    s3.findAnalysis.mockResolvedValue(null);
    const result = await fa.getFailureAnalysis(failedRun);
    expect(result.errorJumpLine).toBe('run.sh error');
  });

  it('does not cache a result whose failed step could not be resolved', async () => {
    k8s.getTaskRun.mockRejectedValueOnce(new Error('etcd timeout')).mockRejectedValueOnce(new Error('etcd timeout')).mockRejectedValueOnce(new Error('etcd timeout'));
    const first = await fa.getFailureAnalysis(failedRun);
    expect(first.step).toBeNull();
    const second = await fa.getFailureAnalysis(failedRun);
    expect(second.step).toEqual({ taskRun: 'tr-runner', pod: 'p-runner', container: 'step-generic-runner' });
  });
});

describe('isFailed', () => {
  it('is true only for a False condition', () => {
    expect(fa.isFailed({ conditions: [{ status: 'False' }] })).toBe(true);
    expect(fa.isFailed({ conditions: [{ status: 'Unknown' }] })).toBe(false);
    expect(fa.isFailed(undefined)).toBe(false);
  });
});
