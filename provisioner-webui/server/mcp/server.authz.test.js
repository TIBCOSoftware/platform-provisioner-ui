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

// TPSEC-91 / finding-f062 regression: the MCP tools must enforce the same
// per-account authorization as the REST layer. These tests drive each wired
// tool handler and assert that a cross-tenant request is denied (isError) AND
// that the underlying k8s mutation/read is never reached. The real authz logic
// runs end-to-end; only its collaborators (configMap/k8s) are stubbed via the
// _deps seam.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Capture tool registrations by stubbing the MCP SDK's McpServer.
const registered = new Map();
vi.mock('@modelcontextprotocol/sdk/server/mcp.js', () => ({
  McpServer: class {
    tool(name, description, schema, handler) {
      registered.set(name, { description, schema, handler });
    }
  },
}));

const server = await import('./server.js');
// Use the exact authz instance server.js requires (vitest may hand a different
// instance to import('./authz.js') than require('./authz')), so stubs land on
// the copy actually exercised end-to-end.
const authz = server._deps.authz;

const ACCOUNT_KEY = 'platform-provisioner/account';
const USER = { email: 'user@example.com', name: 'User' };
const VALID_CONTENT = JSON.stringify({ meta: {} });

// One shared configMap + k8s stub, injected into BOTH the authz module (for the
// authorization decision) and the server module (for its own k8s calls).
const configMapStub = { getAccountBySsoUser: vi.fn() };
const k8sStub = {
  getPipelineTemplates: vi.fn(),
  getPipelineRuns: vi.fn(),
  getPipelineRun: vi.fn(),
  runPipeline: vi.fn(),
  stopPipelineRun: vi.fn(),
  deletePipelineRun: vi.fn(),
  getTaskRun: vi.fn(),
  getPod: vi.fn(),
  getContainerLog: vi.fn(),
  savePayload: vi.fn(),
};

authz._deps.configMap = configMapStub;
authz._deps.k8s = k8sStub;
server._deps.configMap = configMapStub;
server._deps.k8s = k8sStub;
// server._deps.authz stays the real authz module (exercised end-to-end).

// The user owns account 'A' only.
function grantAccountA() {
  configMapStub.getAccountBySsoUser.mockReturnValue([
    { id: 'tenant1', roles: [{ id: 'A' }] },
  ]);
}

function run(account) {
  return { metadata: { name: 'r', labels: { [ACCOUNT_KEY]: account } } };
}

describe('MCP per-account authorization (TPSEC-91)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT = ACCOUNT_KEY;
    registered.clear();
    grantAccountA();
    await server.createMcpServer(USER);
  });

  describe('createPipelineRun', () => {
    it('denies a run targeting another account and never calls k8s', async () => {
      const { handler } = registered.get('createPipelineRun');
      const res = await handler({ pipeline: 'p', account: 'B', region: 'r', content: VALID_CONTENT });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toMatch(/Forbidden/);
      expect(k8sStub.runPipeline).not.toHaveBeenCalled();
    });

    it('allows a run for an owned account', async () => {
      k8sStub.runPipeline.mockResolvedValue({ metadata: { name: 'ok' } });
      const { handler } = registered.get('createPipelineRun');
      const res = await handler({ pipeline: 'p', account: 'A', region: 'r', content: VALID_CONTENT });
      expect(res.isError).toBeFalsy();
      expect(k8sStub.runPipeline).toHaveBeenCalledOnce();
      // Reads the tenant list exactly once (authorize + runPipeline reuse it).
      expect(configMapStub.getAccountBySsoUser).toHaveBeenCalledTimes(1);
    });
  });

  describe('saveRecipe', () => {
    it('denies saving under another account and never calls k8s', async () => {
      const { handler } = registered.get('saveRecipe');
      const res = await handler({ account: 'B', region: 'r', deployType: 'tp-base', content: VALID_CONTENT });
      expect(res.isError).toBe(true);
      expect(k8sStub.savePayload).not.toHaveBeenCalled();
    });

    it('allows saving under an owned account', async () => {
      k8sStub.savePayload.mockResolvedValue({ metadata: { name: 'ok' } });
      const { handler } = registered.get('saveRecipe');
      const res = await handler({ account: 'A', region: 'r', deployType: 'tp-base', content: VALID_CONTENT });
      expect(res.isError).toBeFalsy();
      expect(k8sStub.savePayload).toHaveBeenCalledOnce();
    });
  });

  describe('getPipelineRun / stopPipelineRun / deletePipelineRun', () => {
    it('getPipelineRun denies another tenant\'s run', async () => {
      k8sStub.getPipelineRun.mockResolvedValue(run('B'));
      const { handler } = registered.get('getPipelineRun');
      const res = await handler({ pipelineRunId: 'x' });
      expect(res.isError).toBe(true);
    });

    it('stopPipelineRun denies + does not cancel another tenant\'s run', async () => {
      k8sStub.getPipelineRun.mockResolvedValue(run('B'));
      const { handler } = registered.get('stopPipelineRun');
      const res = await handler({ pipelineRunId: 'x' });
      expect(res.isError).toBe(true);
      expect(k8sStub.stopPipelineRun).not.toHaveBeenCalled();
    });

    it('deletePipelineRun denies + does not delete another tenant\'s run', async () => {
      k8sStub.getPipelineRun.mockResolvedValue(run('B'));
      const { handler } = registered.get('deletePipelineRun');
      const res = await handler({ pipelineRunId: 'x' });
      expect(res.isError).toBe(true);
      expect(k8sStub.deletePipelineRun).not.toHaveBeenCalled();
    });

    it('stopPipelineRun allows + cancels an owned run', async () => {
      k8sStub.getPipelineRun.mockResolvedValue(run('A'));
      k8sStub.stopPipelineRun.mockResolvedValue({ metadata: { name: 'ok' } });
      const { handler } = registered.get('stopPipelineRun');
      const res = await handler({ pipelineRunId: 'x' });
      expect(res.isError).toBeFalsy();
      expect(k8sStub.stopPipelineRun).toHaveBeenCalledOnce();
    });
  });

  describe('getTaskRunDetails', () => {
    it('denies another tenant\'s task run', async () => {
      k8sStub.getTaskRun.mockResolvedValue(run('B'));
      const { handler } = registered.get('getTaskRunDetails');
      const res = await handler({ taskRunId: 'x' });
      expect(res.isError).toBe(true);
    });
  });

  describe('getContainerLog', () => {
    it('denies + never reads another tenant\'s pod log', async () => {
      k8sStub.getPod.mockResolvedValue(run('B'));
      const { handler } = registered.get('getContainerLog');
      const res = await handler({ pod: 'p', container: 'c' });
      expect(res.isError).toBe(true);
      expect(k8sStub.getContainerLog).not.toHaveBeenCalled();
    });

    it('allows reading an owned pod log', async () => {
      k8sStub.getPod.mockResolvedValue(run('A'));
      k8sStub.getContainerLog.mockResolvedValue('log-line');
      const { handler } = registered.get('getContainerLog');
      const res = await handler({ pod: 'p', container: 'c' });
      expect(res.isError).toBeFalsy();
      expect(k8sStub.getContainerLog).toHaveBeenCalledOnce();
    });
  });

  describe('listTestReports (PCP-28261)', () => {
    const BASE_URL = 'https://provisioner.example.com';
    const testReportsStub = { listForRun: vi.fn() };
    const realTestReports = server._deps.testReports;

    beforeEach(async () => {
      server._deps.testReports = testReportsStub;
      registered.clear();
      await server.createMcpServer(USER, { baseUrl: BASE_URL });
    });

    afterEach(() => {
      server._deps.testReports = realTestReports;
    });

    it('denies another tenant\'s run with the same error as getPipelineRun, without listing its reports', async () => {
      k8sStub.getPipelineRun.mockResolvedValue(run('B'));
      const res = await registered.get('listTestReports').handler({ pipelineRunId: 'x' });
      const other = await registered.get('getPipelineRun').handler({ pipelineRunId: 'x' });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toBe(other.content[0].text);
      expect(testReportsStub.listForRun).not.toHaveBeenCalled();
    });

    it('lists an owned run\'s reports for the caller, with absolute signed URLs', async () => {
      const owned = run('A');
      k8sStub.getPipelineRun.mockResolvedValue(owned);
      testReportsStub.listForRun.mockResolvedValue({
        state: 'ready',
        reports: [
          {
            package: 'tp-mcp-hub', runId: 'r1', hasReport: true, hasBundle: true, outcome: 'failed', counts: { passed: 1, failed: 1, total: 2 },
            href: '/cic2-ws/v1/test-report-files/t.s/report.html', bundleHref: '/cic2-ws/v1/test-report-files/t.s/bundle.tar.gz',
          },
          { package: 'tp-o11y-service', runId: 'r2', hasReport: false, hasBundle: false },
        ],
      });
      const res = await registered.get('listTestReports').handler({ pipelineRunId: 'x' });
      expect(res.isError).toBeFalsy();
      // The tool, and only the tool, asks for bundle links (the Status page uses its cookie route).
      expect(testReportsStub.listForRun).toHaveBeenCalledWith(owned, USER, { bundleLinks: true });
      const body = JSON.parse(res.content[0].text);
      expect(body.state).toBe('ready');
      expect(body.reports[0]).toEqual({
        package: 'tp-mcp-hub', runId: 'r1', hasReport: true, hasBundle: true, outcome: 'failed', counts: { passed: 1, failed: 1, total: 2 },
        reportUrl: `${BASE_URL}/cic2-ws/v1/test-report-files/t.s/report.html`,
        bundleUrl: `${BASE_URL}/cic2-ws/v1/test-report-files/t.s/bundle.tar.gz`,
      });
      // No URL for a report without the file.
      expect(body.reports[1]).toEqual({ package: 'tp-o11y-service', runId: 'r2', hasReport: false, hasBundle: false });
    });

    it('tells the agent the URLs are short-lived credentials', () => {
      const { description } = registered.get('listTestReports');
      expect(description).toMatch(/credentials/);
      expect(description).toMatch(/15 minutes/);
    });

    it('passes a run that has not finished (pending) on as is', async () => {
      k8sStub.getPipelineRun.mockResolvedValue(run('A'));
      testReportsStub.listForRun.mockResolvedValue({ state: 'pending', reports: [] });
      const res = await registered.get('listTestReports').handler({ pipelineRunId: 'x' });
      expect(JSON.parse(res.content[0].text)).toEqual({ state: 'pending', reports: [] });
    });
  });

  describe('listPipelineRuns', () => {
    it('returns only runs in the user\'s accounts, even with allUsers=true', async () => {
      k8sStub.getPipelineRuns.mockResolvedValue({ items: [run('A'), run('B'), run('A')] });
      const { handler } = registered.get('listPipelineRuns');
      const res = await handler({ allUsers: true });
      expect(res.isError).toBeFalsy();
      const body = JSON.parse(res.content[0].text);
      expect(body.items).toHaveLength(2);
      expect(body.items.every((i) => i.metadata.labels[ACCOUNT_KEY] === 'A')).toBe(true);
    });
  });
});
