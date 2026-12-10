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

'use strict';

const crypto = require('crypto');

// Dependencies are held on a mutable `deps` object (exposed as `_deps`) so tests
// can inject stubs — the same seam server/mcp/oauth.js uses. Inside
// createMcpServer, always read through `deps` so injected replacements apply.
const deps = {
  configMap: require('../configmap'),
  k8s: require('../k8s'),
  authz: require('../authz'),
  testReports: require('../testReports'),
};

const sessions = new Map();
const SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;
const SESSION_CLEANUP_INTERVAL_MS = 30 * 60 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of sessions) {
    if (now - entry.createdAt > SESSION_MAX_AGE_MS) {
      entry.transport.close().catch(() => {});
      sessions.delete(id);
    }
  }
}, SESSION_CLEANUP_INTERVAL_MS).unref();

/**
 * @param {{email: string}} user the authenticated caller every tool acts as
 * @param {{baseUrl?: string}} [options] baseUrl: this server's external origin, for the absolute
 *   download URLs listTestReports returns
 */
async function createMcpServer(user, { baseUrl = '' } = {}) {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { z } = await import('zod');

  const server = new McpServer({
    name: 'tibco-platform-provisioner',
    version: '1.0.0',
  });

  // whoami — Get current user identity
  server.tool('whoami', 'Get current user identity', {}, async () => {
    return { content: [{ type: 'text', text: JSON.stringify(user) }] };
  });

  // listAccounts — List accounts accessible by the current user
  server.tool('listAccounts', 'List accounts accessible by the current user', {}, async () => {
    try {
      const accounts = deps.configMap.getAccountBySsoUser(user.email);
      return { content: [{ type: 'text', text: JSON.stringify(accounts, null, 2) }] };
    } catch (err) {
      return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
    }
  });

  // listPipelines — List available pipeline templates
  server.tool('listPipelines', 'List available pipeline templates', {}, async () => {
    try {
      const accounts = deps.configMap.getAccountBySsoUser(user.email);
      const templates = await deps.k8s.getPipelineTemplates(accounts);
      return { content: [{ type: 'text', text: JSON.stringify(templates, null, 2) }] };
    } catch (err) {
      return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
    }
  });

  // listPipelineRuns — List pipeline runs with optional label selector
  server.tool(
    'listPipelineRuns',
    'List pipeline runs with optional label selector. By default returns only runs created by the current user. Set allUsers=true to list all runs.',
    {
      labelSelector: z.string().optional().describe(
        'K8s label selector. Short keys like "create-by", "account", "name" are auto-prefixed with the configured label domain.'
      ),
      allUsers: z.boolean().optional().describe(
        'If true, list all pipeline runs. If false/omitted, only list runs created by the current user.'
      ),
    },
    async ({ labelSelector, allUsers }) => {
      try {
        let selector = labelSelector || '';
        // Auto-prefix short label keys with the configured domain
        const labelPrefix = (process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY || 'created-by').replace(/\/create-by$/, '');
        if (selector) {
          selector = selector.replace(/(?<![a-zA-Z0-9./])(?:create-by|account|action|name|note)(?==)/g, (key) => {
            const envMap = {
              'create-by': process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY,
              'account': process.env.PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT,
              'action': process.env.PIPELINE_TEMPLATE_LABEL_KEY_ACTION,
              'name': process.env.PIPELINE_TEMPLATE_LABEL_KEY_NAME,
              'note': process.env.PIPELINE_TEMPLATE_LABEL_KEY_NOTE,
            };
            return envMap[key] || key;
          });
        }
        if (!allUsers && !selector.includes(process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY || 'created-by')) {
          const emailPrefix = user.email.split('@')[0].replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 63);
          const createByKey = process.env.PIPELINE_TEMPLATE_LABEL_KEY_CREATE_BY || 'created-by';
          const userFilter = `${createByKey}=${emailPrefix}`;
          selector = selector ? `${selector},${userFilter}` : userFilter;
        }
        const result = await deps.k8s.getPipelineRuns({}, { labelSelector: selector || undefined });
        // Restrict to runs in accounts the user is authorized for, so allUsers=true
        // means "all users within my accounts" and can't enumerate other tenants.
        result.items = deps.authz.filterItemsByAuthorizedAccount(user, result.items);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // getPipelineRun — Get details of a specific pipeline run
  server.tool(
    'getPipelineRun',
    'Get details of a specific pipeline run',
    { pipelineRunId: z.string() },
    async ({ pipelineRunId }) => {
      try {
        // Authorize by the run's account label; reuse the fetched run.
        const result = await deps.authz.authorizeByPipelineRun(user, pipelineRunId);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // listTestReports — The post-install test reports a run uploaded, with signed download URLs (PCP-28261)
  server.tool(
    'listTestReports',
    'List the post-install test reports a finished pipeline run uploaded (one per test package and console run), as on the Status page. ' +
      'Each report has its outcome and counts, a reportUrl (report.html) and a bundleUrl: the console bundle (.tar.gz, tens of MB) the Status page Download button gives. ' +
      'The URLs are signed for the current user and need no cookie or token: fetch the bundle with curl -fLo <file> "<bundleUrl>" right away rather than inline. ' +
      'They are credentials: do not paste them into logs, tickets or comments. bundleUrl expires after 15 minutes and reportUrl after 8 hours; call this tool again for fresh ones. ' +
      'state is ready, none (the run uploaded no report), pending (the run has not finished), disabled (no reports bucket configured) or error.',
    { pipelineRunId: z.string() },
    async ({ pipelineRunId }) => {
      try {
        // Authorize by the run's account label; reuse the fetched run.
        const run = await deps.authz.authorizeByPipelineRun(user, pipelineRunId);
        const listing = await deps.testReports.listForRun(run, user, { bundleLinks: true });
        const reports = listing.reports.map(({ href, bundleHref, ...rest }) => ({
          ...rest,
          ...(href ? { reportUrl: baseUrl + href } : {}),
          ...(bundleHref ? { bundleUrl: baseUrl + bundleHref } : {}),
        }));
        return { content: [{ type: 'text', text: JSON.stringify({ ...listing, reports }, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // createPipelineRun — Create and run a new pipeline
  server.tool(
    'createPipelineRun',
    'Create and run a new pipeline',
    {
      pipeline: z.string(),
      account: z.string(),
      region: z.string(),
      content: z.string(),
      note: z.string().optional(),
    },
    async ({ pipeline, account, region, content, note }) => {
      try {
        // Read the user's accounts once, then both authorize the target account
        // and pass the accounts to runPipeline (template visibility) — no double
        // tenant-list read.
        const accounts = deps.configMap.getAccountBySsoUser(user.email);
        deps.authz.assertAccountAuthorizedIn(accounts, account);
        const contentObj = JSON.parse(content);
        if (note) {
          contentObj.meta = contentObj.meta || {};
          contentObj.meta.guiEnv = contentObj.meta.guiEnv || {};
          contentObj.meta.guiEnv.note = note;
        }
        const body = {
          aws: { pipeline, account, region },
          createdBy: { email: user.email },
          content: contentObj,
        };
        const result = await deps.k8s.runPipeline(body, {}, accounts);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // stopPipelineRun — Stop a running pipeline
  server.tool(
    'stopPipelineRun',
    'Stop a running pipeline',
    { pipelineRunId: z.string() },
    async ({ pipelineRunId }) => {
      try {
        // Authorize by the run's account label before cancelling it.
        await deps.authz.authorizeByPipelineRun(user, pipelineRunId);
        const result = await deps.k8s.stopPipelineRun({}, { pipelineRunId });
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // deletePipelineRun — Delete a pipeline run
  server.tool(
    'deletePipelineRun',
    'Delete a pipeline run',
    { pipelineRunId: z.string() },
    async ({ pipelineRunId }) => {
      try {
        // Authorize by the run's account label before deleting it.
        await deps.authz.authorizeByPipelineRun(user, pipelineRunId);
        const result = await deps.k8s.deletePipelineRun({}, { pipelineRunId });
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // loadRecipe — Load a recipe configuration.
  // No account authz: this reads the GLOBAL, non-tenant `deploy-<deployType>`
  // template ConfigMaps (seeded cluster-wide), not the per-account payloads
  // saveRecipe writes as `<account>-<region>-deploy-<deployType>`. It therefore
  // cannot address another tenant's saved data. (whoami/listAccounts/
  // listPipelines/getRecipe/listRecipes are likewise not account-private.)
  server.tool(
    'loadRecipe',
    'Load a recipe configuration by deployType (e.g. "tp-base" loads ConfigMap "deploy-tp-base")',
    {
      deployType: z.string(),
    },
    async ({ deployType }) => {
      try {
        const result = await deps.k8s.loadPayload({}, { configMapName: 'deploy-' + deployType });
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // getRecipe — Fetch a published recipe template by title (per-user OAuth; no team API key)
  server.tool(
    'getRecipe',
    'Fetch a published recipe template by title — the same payload as REST GET /cic2/public/v1/recipe?title=, served over per-user OAuth (no shared PROVISIONER_API_KEY needed). Returns the recipe config: UI form metadata plus the full pipeline recipe as a YAML string under "recipe". ' +
      'LARGE RESPONSE: ~22KB for the biggest bundled recipe, ~88KB for production deploy-tp-on-prem-gcp-k3s, and may grow. Consume it via the provisioner-mcp.py subprocess wrapper writing to a file (get-recipe --title ... -o recipe.json) so the payload stays out of the agent context — do not inline it. Use listRecipes to discover valid titles.',
    {
      title: z.string().describe(
        'Recipe title, e.g. "deploy-tp-on-prem-gcp-k3s" (as listed by listRecipes / shown in the UI catalog).'
      ),
      pipeline: z.string().optional().describe(
        'Optional pipeline type to narrow the lookup, e.g. "generic-runner".'
      ),
    },
    async ({ title, pipeline }) => {
      try {
        const result = deps.configMap.getRecipeByTitle(title, pipeline || null);
        if (result.error) {
          return { content: [{ type: 'text', text: 'Error: ' + result.error }], isError: true };
        }
        return { content: [{ type: 'text', text: JSON.stringify(result.recipe, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // listRecipes — List published recipe titles (mirrors the UI catalog)
  server.tool(
    'listRecipes',
    'List the published recipe templates available by title (mirrors the UI catalog). Returns title/label/pipeline/config for each entry; pass a title to getRecipe to fetch the full template. Authenticated by per-user OAuth (no team API key). Small response (one line per recipe).',
    {},
    async () => {
      try {
        const recipes = deps.configMap.listRecipes();
        return { content: [{ type: 'text', text: JSON.stringify(recipes, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // saveRecipe — Save a recipe configuration
  server.tool(
    'saveRecipe',
    'Save a recipe configuration',
    {
      account: z.string(),
      region: z.string(),
      deployType: z.string(),
      content: z.string(),
    },
    async ({ account, region, deployType, content }) => {
      try {
        // Reject saving a recipe under an account the user does not own.
        deps.authz.assertAccountAuthorized(user, account);
        const contentObj = JSON.parse(content);
        const body = {
          aws: { account, region },
          createdBy: { email: user.email },
          content: contentObj,
        };
        const result = await deps.k8s.savePayload(body, { deployType });
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // getTaskRunDetails — Get details of a specific task run
  server.tool(
    'getTaskRunDetails',
    'Get details of a specific task run',
    { taskRunId: z.string() },
    async ({ taskRunId }) => {
      try {
        // Authorize by the task run's account label; reuse the fetched task run.
        const result = await deps.authz.authorizeByTaskRun(user, taskRunId);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  // getContainerLog — Get logs from a container
  server.tool(
    'getContainerLog',
    'Get logs from a container',
    {
      pod: z.string(),
      container: z.string(),
      tailLines: z.number().optional(),
    },
    async ({ pod, container, tailLines }) => {
      try {
        // Authorize by the pod's account label before returning its log.
        await deps.authz.authorizeByPod(user, pod);
        const result = await deps.k8s.getContainerLog({ pod, container }, false, tailLines || 1000);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true };
      }
    }
  );

  return server;
}

/**
 * @param {object} ctx the Koa context (ctx.state.mcpUser: the authenticated caller)
 * @param {string} [baseUrl] this server's external origin (routes/mcp.js getBaseUrl)
 */
async function handleMcpRequest(ctx, baseUrl) {
  const { StreamableHTTPServerTransport } = await import(
    '@modelcontextprotocol/sdk/server/streamableHttp.js'
  );

  const sessionId = ctx.get('mcp-session-id');
  const user = ctx.state.mcpUser;

  // An MCP session is owned by the user who initialized it: the session's tool
  // handlers close over that user and are authorized as that user (see
  // createMcpServer). A different authenticated caller must NEVER be able to
  // drive an existing session by presenting its mcp-session-id — that would let
  // them act with the initializer's account authorization, defeating the
  // per-account authz (TPSEC-91 follow-up). Only return a session that belongs
  // to the currently-authenticated caller; treat any other as non-existent.
  const ownedSession = (id) => {
    if (!id || !sessions.has(id)) return null;
    const s = sessions.get(id);
    return s && s.user && user && s.user.email === user.email ? s : null;
  };

  if (ctx.method === 'GET') {
    // SSE connection for notifications
    const existing = ownedSession(sessionId);
    if (!existing) {
      ctx.status = 400;
      ctx.body = { error: 'Invalid session' };
      return;
    }
    ctx.respond = false;
    await existing.transport.handleRequest(ctx.req, ctx.res);
    return;
  }

  if (ctx.method === 'DELETE') {
    const existing = ownedSession(sessionId);
    if (existing) {
      await existing.transport.close();
      sessions.delete(sessionId);
    }
    ctx.status = 200;
    ctx.body = { ok: true };
    return;
  }

  // POST — existing session (only if it belongs to this caller)
  const owned = ownedSession(sessionId);
  if (owned) {
    ctx.respond = false;
    await owned.transport.handleRequest(ctx.req, ctx.res, ctx.request.body);
    return;
  }

  // POST — new session (initialize message)
  const server = await createMcpServer(user, { baseUrl });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    onsessioninitialized: (id) => {
      sessions.set(id, { transport, server, user, createdAt: Date.now() });
    },
  });

  await server.connect(transport);
  ctx.respond = false;
  await transport.handleRequest(ctx.req, ctx.res, ctx.request.body);
}

module.exports = {
  handleMcpRequest,
  createMcpServer,
  // Test seam: overwrite _deps.configMap / _deps.k8s / _deps.authz to inject stubs.
  _deps: deps,
};
