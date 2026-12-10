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

import { describe, it, expect, vi, beforeEach } from 'vitest';

// authz.js reads its collaborators through _deps (the same test seam as
// server/mcp/oauth.js), so we inject stubs by overwriting _deps rather than
// vi.mock (which does not reliably intercept require() for these CJS modules).
const authz = await import('./authz.js');

const ACCOUNT_KEY = 'platform-provisioner/account';
const USER = { email: 'user@example.com' };

const mockGetAccountBySsoUser = vi.fn();
const mockGetPipelineRun = vi.fn();
const mockGetTaskRun = vi.fn();
const mockGetPod = vi.fn();

authz._deps.configMap = { getAccountBySsoUser: mockGetAccountBySsoUser };
authz._deps.k8s = {
  getPipelineRun: mockGetPipelineRun,
  getTaskRun: mockGetTaskRun,
  getPod: mockGetPod,
};

// A user authorized for the given account ids (one tenant, one role per id).
function grantAccounts(...ids) {
  mockGetAccountBySsoUser.mockReturnValue([
    { id: 'tenant1', roles: ids.map((id) => ({ id })) },
  ]);
}

function labeled(account) {
  return account === undefined
    ? { metadata: { labels: {} } }
    : { metadata: { labels: { [ACCOUNT_KEY]: account } } };
}

describe('authz (shared MCP + REST)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT = ACCOUNT_KEY;
  });

  describe('getAuthorizedAccountIds', () => {
    it('collects every roles[].id (the account id, not the group id)', () => {
      grantAccounts('A', 'C');
      const ids = authz.getAuthorizedAccountIds(USER);
      expect([...ids].sort()).toEqual(['A', 'C']);
    });

    it('stringifies numeric account ids', () => {
      mockGetAccountBySsoUser.mockReturnValue([{ id: 't', roles: [{ id: 12345 }] }]);
      expect(authz.getAuthorizedAccountIds(USER).has('12345')).toBe(true);
    });

    it('returns an empty set for a user with no accounts / no email', () => {
      mockGetAccountBySsoUser.mockReturnValue([]);
      expect(authz.getAuthorizedAccountIds(USER).size).toBe(0);
      expect(authz.getAuthorizedAccountIds(undefined).size).toBe(0);
    });

    it('covers all accounts for an admin (getAccountBySsoUser expands admin)', () => {
      // configMap.getAccountBySsoUser returns every tenant's accounts for an
      // admin; authz must therefore grant all of them (same as REST checkAuth).
      mockGetAccountBySsoUser.mockReturnValue([
        { id: 'tenant1', roles: [{ id: 'A' }] },
        { id: 'tenant2', roles: [{ id: 'B' }, { id: 'C' }] },
      ]);
      const ids = authz.getAuthorizedAccountIds(USER);
      expect([...ids].sort()).toEqual(['A', 'B', 'C']);
    });
  });

  describe('assertAccountAuthorized', () => {
    it('passes for an owned account', () => {
      grantAccounts('A');
      expect(() => authz.assertAccountAuthorized(USER, 'A')).not.toThrow();
    });

    it('throws Forbidden for an account the user does not own', () => {
      grantAccounts('A');
      expect(() => authz.assertAccountAuthorized(USER, 'B')).toThrow(/Forbidden/);
    });

    it('throws Forbidden for an empty / missing account (fail-closed)', () => {
      grantAccounts('A');
      expect(() => authz.assertAccountAuthorized(USER, '')).toThrow(/Forbidden/);
      expect(() => authz.assertAccountAuthorized(USER, undefined)).toThrow(/Forbidden/);
    });

    it('accepts a numeric account id (stringified on both sides, like REST)', () => {
      mockGetAccountBySsoUser.mockReturnValue([{ id: 't', roles: [{ id: 12345 }] }]);
      expect(() => authz.assertAccountAuthorized(USER, 12345)).not.toThrow();
      expect(() => authz.assertAccountAuthorized(USER, '12345')).not.toThrow();
      expect(() => authz.assertAccountAuthorized(USER, 999)).toThrow(/Forbidden/);
    });
  });

  describe('assertAccountAuthorizedIn (pre-fetched accounts, no extra read)', () => {
    const accounts = [{ id: 'tenant1', roles: [{ id: 'A' }, { id: 'C' }] }];

    it('passes for an owned account without touching configMap', () => {
      expect(() => authz.assertAccountAuthorizedIn(accounts, 'A')).not.toThrow();
      expect(mockGetAccountBySsoUser).not.toHaveBeenCalled();
    });

    it('throws Forbidden for an unowned or empty account', () => {
      expect(() => authz.assertAccountAuthorizedIn(accounts, 'B')).toThrow(/Forbidden/);
      expect(() => authz.assertAccountAuthorizedIn(accounts, '')).toThrow(/Forbidden/);
      expect(() => authz.assertAccountAuthorizedIn([], 'A')).toThrow(/Forbidden/);
    });
  });

  describe('authorizeByPipelineRun', () => {
    it('returns the run when its account label is authorized', async () => {
      grantAccounts('A');
      mockGetPipelineRun.mockResolvedValue(labeled('A'));
      await expect(authz.authorizeByPipelineRun(USER, 'run-1')).resolves.toEqual(labeled('A'));
    });

    it('throws for a run in another account', async () => {
      grantAccounts('A');
      mockGetPipelineRun.mockResolvedValue(labeled('B'));
      await expect(authz.authorizeByPipelineRun(USER, 'run-1')).rejects.toThrow(/Forbidden/);
    });

    it('fails closed when the run has no account label', async () => {
      grantAccounts('A');
      mockGetPipelineRun.mockResolvedValue(labeled(undefined));
      await expect(authz.authorizeByPipelineRun(USER, 'run-1')).rejects.toThrow(/Forbidden/);
    });
  });

  describe('authorizeByTaskRun / authorizeByPod', () => {
    it('authorizes a task run by its account label', async () => {
      grantAccounts('A');
      mockGetTaskRun.mockResolvedValue(labeled('A'));
      await expect(authz.authorizeByTaskRun(USER, 'tr-1')).resolves.toEqual(labeled('A'));
      mockGetTaskRun.mockResolvedValue(labeled('B'));
      await expect(authz.authorizeByTaskRun(USER, 'tr-1')).rejects.toThrow(/Forbidden/);
    });

    it('authorizes a pod by its account label', async () => {
      grantAccounts('A');
      mockGetPod.mockResolvedValue(labeled('A'));
      await expect(authz.authorizeByPod(USER, 'pod-1')).resolves.toEqual(labeled('A'));
      mockGetPod.mockResolvedValue(labeled('B'));
      await expect(authz.authorizeByPod(USER, 'pod-1')).rejects.toThrow(/Forbidden/);
    });
  });

  describe('filterItemsByAuthorizedAccount', () => {
    it('keeps only items in authorized accounts', () => {
      grantAccounts('A');
      const items = [labeled('A'), labeled('B'), labeled('A'), labeled(undefined)];
      const kept = authz.filterItemsByAuthorizedAccount(USER, items);
      expect(kept).toHaveLength(2);
      expect(kept.every((i) => i.metadata.labels[ACCOUNT_KEY] === 'A')).toBe(true);
    });

    it('returns [] for a non-array input', () => {
      grantAccounts('A');
      expect(authz.filterItemsByAuthorizedAccount(USER, undefined)).toEqual([]);
    });
  });

  describe('fail-closed when PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT is unset', () => {
    beforeEach(() => {
      delete process.env.PIPELINE_TEMPLATE_LABEL_KEY_ACCOUNT;
    });

    it('authorizeByPipelineRun denies even a legitimately-owned run', async () => {
      grantAccounts('A');
      mockGetPipelineRun.mockResolvedValue(labeled('A'));
      await expect(authz.authorizeByPipelineRun(USER, 'run-1')).rejects.toThrow(/Forbidden/);
    });

    it('filterItemsByAuthorizedAccount surfaces nothing', () => {
      grantAccounts('A');
      expect(authz.filterItemsByAuthorizedAccount(USER, [labeled('A')])).toEqual([]);
    });
  });
});
