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

/**
 * Per-account authorization shared by BOTH request surfaces (TPSEC-91 /
 * finding-f062): the MCP tools (server/mcp/server.js) and the REST
 * secureRouter (server/routes/ws.js). Both expose the same Tekton operations
 * (get/stop/delete PipelineRun, get TaskRun, read Pod logs, list PipelineRuns),
 * so the account boundary MUST live in one place they both call — otherwise a
 * tenant-A user simply reaches tenant-B resources via whichever surface was
 * left ungated.
 *
 * NOTE: `checkAuth` (server/routes/api.js) only validates `params.awsAccount`
 * and is wired ONLY to the `/:awsAccount/...` api.js routes — it does NOT run
 * for the id-addressed ws.js routes (`/pipelineruns/:id`, `/taskruns/:id`,
 * `/pod/:pod/:container/log`, `/pipelineruns?labelSelector=`). Those routes have
 * no built-in account scoping; they rely on this module.
 *
 * Authorization uses the same source of truth (`configMap.getAccountBySsoUser`)
 * and the same id (`roles[].id`) that `checkAuth` compares awsAccount against.
 * Denials throw a 403-tagged Error: the REST handlers surface it via
 * `handleError` (which maps `err.statusCode` → HTTP 403), and the MCP tool
 * handlers surface `err.message` as an MCP error ({ isError: true }).
 */

// Dependencies are held on a mutable `deps` object (exposed as `_deps`) so tests
// can inject stubs — the same seam server/mcp/oauth.js uses. Do NOT capture
// `deps.configMap` / `deps.k8s` into locals at module load; always read through
// `deps` so an injected replacement is picked up.
const deps = {
  configMap: require('./configmap'),
  k8s: require('./k8s'),
};

/**
 * Build a Forbidden error carrying `statusCode: 403` so the REST `handleError`
 * maps it to HTTP 403; the MCP layer reads only `.message`.
 * @param {string} message
 * @returns {Error}
 */
function forbidden(message) {
  const err = new Error(message);
  err.statusCode = 403;
  return err;
}

/**
 * The k8s label key that carries the account a PipelineRun/TaskRun/Pod belongs
 * to. It is written by k8s.changeMetadata and used by the REST layer
 * (server/routes/api.js) too; kept in one place here so the reader cannot drift.
 * @returns {string|undefined}
 */
function accountLabelKey() {
  return process.env.PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT;
}

/**
 * Collect the set of account ids the user is authorized for.
 *
 * `configMap.getAccountBySsoUser` returns
 *   [{ id: <tenantId>, roles: [{ id: <accountId>, ... }] }]
 * where `roles[].id` is the real account id (e.g. "gcp-98372901679"). This
 * matches what REST checkAuth compares awsAccount against — NOT the top-level
 * `id` (the group id, used only for template visibility).
 *
 * An admin user is handled the same way with no special case: getAccountBySsoUser
 * expands the admin group to every tenant's accounts, so the returned set covers
 * all account ids — identical to how REST checkAuth treats admins.
 *
 * @param {{email: string}} user
 * @returns {Set<string>} stringified authorized account ids (may be empty)
 */
function getAuthorizedAccountIds(user) {
  if (!user || !user.email) {
    return new Set();
  }
  return accountIdsFromAccounts(deps.configMap.getAccountBySsoUser(user.email));
}

/**
 * Extract the set of authorized account ids from an already-fetched accounts
 * array (the shape configMap.getAccountBySsoUser returns). Lets a caller that
 * already holds the accounts (e.g. createPipelineRun, which also passes them to
 * runPipeline) authorize without a second tenantList read.
 * @param {Array<{roles?: Array<{id: *}>}>} accounts
 * @returns {Set<string>}
 */
function accountIdsFromAccounts(accounts) {
  const ids = new Set();
  for (const account of accounts || []) {
    if (account && Array.isArray(account.roles)) {
      for (const role of account.roles) {
        if (role && role.id !== undefined && role.id !== null) {
          ids.add(role.id.toString());
        }
      }
    }
  }
  return ids;
}

function isAccountIn(ids, account) {
  if (account === undefined || account === null || account === '') {
    return false;
  }
  return ids.has(account.toString());
}

/**
 * Whether the user is authorized for the given account id.
 * @param {{email: string}} user
 * @param {*} account
 * @returns {boolean}
 */
function isAccountAuthorized(user, account) {
  return isAccountIn(getAuthorizedAccountIds(user), account);
}

/**
 * Throw a Forbidden error unless the user is authorized for `account`.
 * Mirrors REST checkAuth's 403 (fail-closed: empty/unknown account is denied).
 * @param {{email: string}} user
 * @param {*} account
 */
function assertAccountAuthorized(user, account) {
  if (!isAccountAuthorized(user, account)) {
    throw forbidden(`Forbidden: user does not have access to account '${account}'`);
  }
}

/**
 * Like assertAccountAuthorized but against an already-fetched accounts array, so
 * the caller can authorize AND reuse the same accounts without re-reading the
 * tenant list.
 * @param {Array<object>} accounts
 * @param {*} account
 */
function assertAccountAuthorizedIn(accounts, account) {
  if (!isAccountIn(accountIdsFromAccounts(accounts), account)) {
    throw forbidden(`Forbidden: user does not have access to account '${account}'`);
  }
}

/**
 * Read the account label off a fetched k8s resource, failing closed when it is
 * absent so an unlabeled resource can never bypass the account boundary.
 * @param {*} resource a PipelineRun/TaskRun/Pod object with metadata.labels
 * @returns {string} the account label value (non-empty)
 */
/**
 * Read the account label value off a k8s resource's metadata (or undefined).
 * @param {*} resource
 * @param {string} key the account label key
 * @returns {*}
 */
function readAccountLabel(resource, key) {
  return resource && resource.metadata && resource.metadata.labels
    ? resource.metadata.labels[key]
    : undefined;
}

function accountOfResource(resource) {
  const key = accountLabelKey();
  // Fail closed EXPLICITLY if the account-label key is not configured, rather
  // than relying on labels[undefined] resolving to undefined. A misconfigured
  // deployment must hard-deny (and be visible), never silently authorize.
  if (!key) {
    throw forbidden('Forbidden: account label key is not configured');
  }
  const account = readAccountLabel(resource, key);
  if (account === undefined || account === null || account === '') {
    throw forbidden('Forbidden: resource has no account label');
  }
  return account;
}

/**
 * Authorize access to a PipelineRun by resolving its account label, then return
 * the fetched run so the caller can reuse it (avoids a second fetch).
 * @param {{email: string}} user
 * @param {string} pipelineRunId
 * @returns {Promise<object>} the PipelineRun
 */
async function authorizeByPipelineRun(user, pipelineRunId) {
  const run = await deps.k8s.getPipelineRun({}, { pipelineRunId });
  assertAccountAuthorized(user, accountOfResource(run));
  return run;
}

/**
 * Authorize access to a TaskRun by resolving its account label, then return it.
 * @param {{email: string}} user
 * @param {string} taskRunId
 * @returns {Promise<object>} the TaskRun
 */
async function authorizeByTaskRun(user, taskRunId) {
  const taskRun = await deps.k8s.getTaskRun({}, { taskRunId });
  assertAccountAuthorized(user, accountOfResource(taskRun));
  return taskRun;
}

/**
 * Authorize access to a Pod (for container logs) by resolving its account
 * label. Tekton propagates the account label from PipelineRun → TaskRun → Pod;
 * a Pod without the label is denied (fail-closed).
 * @param {{email: string}} user
 * @param {string} pod
 * @returns {Promise<object>} the Pod
 */
async function authorizeByPod(user, pod) {
  const podObj = await deps.k8s.getPod(pod);
  assertAccountAuthorized(user, accountOfResource(podObj));
  return podObj;
}

/**
 * Filter a list of PipelineRun items down to those in accounts the user is
 * authorized for. Used by listPipelineRuns so allUsers=true means "all users
 * within my accounts" rather than "every tenant".
 * @param {{email: string}} user
 * @param {Array<object>} items
 * @returns {Array<object>}
 */
function filterItemsByAuthorizedAccount(user, items) {
  if (!Array.isArray(items)) {
    return [];
  }
  const authorized = getAuthorizedAccountIds(user);
  const key = accountLabelKey();
  // Fail closed EXPLICITLY: with no account-label key configured we cannot
  // attribute any run to an account, so surface nothing rather than everything.
  if (!key) {
    return [];
  }
  return items.filter((item) => {
    const account = readAccountLabel(item, key);
    return account !== undefined && account !== null && authorized.has(account.toString());
  });
}

module.exports = {
  accountLabelKey,
  getAuthorizedAccountIds,
  isAccountAuthorized,
  assertAccountAuthorized,
  assertAccountAuthorizedIn,
  authorizeByPipelineRun,
  authorizeByTaskRun,
  authorizeByPod,
  filterItemsByAuthorizedAccount,
  // Test seam: overwrite _deps.configMap / _deps.k8s to inject stubs.
  _deps: deps,
};
