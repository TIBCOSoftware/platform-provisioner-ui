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

import { describe, it, expect, vi, afterAll } from 'vitest';
import path from 'path';
import fs from 'node:fs';
import os from 'node:os';

// Read recipes from the bundled server/data files (same path the dev server uses).
// Must be set before configmap.js is imported — isFromSource is evaluated at load.
process.env.DEV_START_FROM_SOURCE = 'true';
const configMap = await import('./configmap.js');
configMap.init();

describe('findConfigByTitle', () => {
  const menu = [
    // has a config but no title= query param -> not title-addressable
    { label: 'Plain', url: '/pipelines/generic-runner', config: 'plain.yaml' },
    { label: 'A', url: '/pipelines/generic-runner?title=alpha', config: 'alpha.yaml' },
    { label: 'B', url: '/pipelines/helm-install?title=beta', config: 'beta.yaml' },
    // title= present but no config -> cannot be resolved to a file
    { label: 'NoConfig', url: '/pipelines/generic-runner?title=gamma' },
    {
      label: 'Group',
      items: [{ label: 'Nested', url: '/pipelines/generic-runner?title=nested', config: 'nested.yaml' }],
    },
  ];

  it('returns the config file for a matching title', () => {
    expect(configMap.findConfigByTitle(menu, 'alpha')).toBe('alpha.yaml');
  });

  it('narrows the match by pipeline when provided', () => {
    expect(configMap.findConfigByTitle(menu, 'beta', 'helm-install')).toBe('beta.yaml');
    expect(configMap.findConfigByTitle(menu, 'beta', 'generic-runner')).toBeNull();
  });

  it('searches nested sub-menu items recursively', () => {
    expect(configMap.findConfigByTitle(menu, 'nested')).toBe('nested.yaml');
  });

  it('ignores items that have a title but no config file', () => {
    expect(configMap.findConfigByTitle(menu, 'gamma')).toBeNull();
  });

  it('returns null when no item matches', () => {
    expect(configMap.findConfigByTitle(menu, 'no-such-title')).toBeNull();
  });

  it('returns null for empty or undefined item lists', () => {
    expect(configMap.findConfigByTitle(undefined, 'alpha')).toBeNull();
    expect(configMap.findConfigByTitle([], 'alpha')).toBeNull();
  });
});

describe('getRecipeByTitle (bundled dev recipes)', () => {
  it('returns the full recipe config for a known title', () => {
    const result = configMap.getRecipeByTitle('deploy-cp-tp-cluster');
    expect(result.error).toBeUndefined();
    expect(result.recipe).toBeTypeOf('object');
    // Same payload the REST GET /cic2/public/v1/recipe?title= endpoint returns:
    // UI form metadata + the full pipeline recipe as a YAML string.
    expect(result.recipe.pipelineName).toBe('Deploy TIBCO Control Plane on Platform Cluster');
    expect(typeof result.recipe.recipe).toBe('string');
  });

  it('narrows the lookup by pipeline type', () => {
    expect(configMap.getRecipeByTitle('deploy-cp-tp-cluster', 'generic-runner').recipe).toBeTypeOf('object');
    const mismatch = configMap.getRecipeByTitle('deploy-cp-tp-cluster', 'helm-install');
    expect(mismatch.reason).toBe('title-not-found');
  });

  it('reports title-not-found for an unknown title', () => {
    const result = configMap.getRecipeByTitle('no-such-recipe-xyz');
    expect(result.recipe).toBeUndefined();
    expect(result.reason).toBe('title-not-found');
    expect(result.error).toContain('no-such-recipe-xyz');
  });
});

describe('resolveWithinDir (TPSEC-80 path traversal guard)', () => {
  const base = '/workspace/data';

  it('resolves a plain file name to a direct child of the base dir', () => {
    expect(configMap.resolveWithinDir(base, 'pp-generic-runner.yaml')).toBe(
      path.join(path.resolve(base), 'pp-generic-runner.yaml')
    );
  });

  it('rejects parent-dir traversal', () => {
    expect(configMap.resolveWithinDir(base, '../../../etc/rancher/k3s/k3s.yaml')).toBeNull();
    expect(configMap.resolveWithinDir(base, '..')).toBeNull();
  });

  it('resolves a one-level menu sub-path when allowSubdir is set (SaaS config layout — PCP-22615)', () => {
    // SaaS provisioner-config-cloud references recipes as "menu-deploy/pp-xxx.yaml".
    // The TPSEC-80 guard must contain traversal WITHOUT rejecting these valid sub-paths.
    expect(configMap.resolveWithinDir(base, 'menu-deploy/pp-x.yaml', { allowSubdir: true })).toBe(
      path.join(path.resolve(base), 'menu-deploy', 'pp-x.yaml')
    );
  });

  it('rejects a sub-path by default — bare-only unless allowSubdir (PCP-22615 least-privilege)', () => {
    // Only recipe reads (readYaml) opt into sub-folders; the default (e.g. .md page
    // content) stays bare, so the fix does not widen the /page-content surface.
    expect(configMap.resolveWithinDir(base, 'menu-deploy/pp-x.yaml')).toBeNull();
  });

  it('still rejects backslash, absolute, UNC, deep, traversal and empty segments even with allowSubdir', () => {
    const opts = { allowSubdir: true };
    expect(configMap.resolveWithinDir(base, 'sub\\dir.yaml', opts)).toBeNull();               // backslash
    expect(configMap.resolveWithinDir(base, '/etc/passwd', opts)).toBeNull();                 // absolute
    expect(configMap.resolveWithinDir(base, '//server/share', opts)).toBeNull();              // UNC / absolute
    expect(configMap.resolveWithinDir(base, 'menu-deploy/sub/deep.yaml', opts)).toBeNull();   // deeper than one sub-folder (depth cap)
    expect(configMap.resolveWithinDir(base, 'menu-deploy/../../../etc/passwd', opts)).toBeNull(); // traversal via sub-path
    expect(configMap.resolveWithinDir(base, 'sub/../x.yaml', opts)).toBeNull();               // '..' segment
    expect(configMap.resolveWithinDir(base, 'sub//x.yaml', opts)).toBeNull();                 // empty segment
    expect(configMap.resolveWithinDir(base, 'sub/', opts)).toBeNull();                        // trailing slash
  });

  it('rejects null bytes and non-string / empty input', () => {
    expect(configMap.resolveWithinDir(base, 'x\0.yaml')).toBeNull();
    expect(configMap.resolveWithinDir(base, '')).toBeNull();
    expect(configMap.resolveWithinDir(base, null)).toBeNull();
  });
});

describe('readYaml (TPSEC-80 regression)', () => {
  it('returns a parsed doc for a legitimate bare file name', () => {
    // pp-deploy-cp-tp-cluster.yaml ships in server/data (dev-from-source mode).
    expect(configMap.readYaml('pp-deploy-cp-tp-cluster.yaml')).toBeTypeOf('object');
  });

  it('reads a legitimate one-level sub-folder file (SaaS layout — PCP-22615)', () => {
    // server/data/menu-deploy/pp-sub.yaml ships as a fixture mirroring the SaaS
    // provisioner-config-cloud sub-folder layout (menu-deploy/pp-xxx.yaml).
    // NB: assert content, not just typeof — `typeof null === 'object'` would let a
    // rejected (null) read pass a bare toBeTypeOf('object') check.
    const doc = configMap.readYaml('menu-deploy/pp-sub.yaml');
    expect(doc).not.toBeNull();
    expect(doc).toMatchObject({ kind: 'Recipe' });
  });

  it('returns null for a traversal file name instead of reading outside the data dir', () => {
    expect(configMap.readYaml('../../../etc/rancher/k3s/k3s.yaml')).toBeNull();
    expect(configMap.readYaml('../sso.yaml')).toBeNull();
  });

  it('has no argument that can toggle the containment guard off (traversal stays blocked)', () => {
    // Regression for the split: readYaml no longer accepts an isFullPath flag, so
    // an accidental truthy 2nd arg cannot re-open traversal via the bare-name path.
    expect(configMap.readYaml('../sso.yaml', true)).toBeNull();
  });

  it('readYamlAbsolute reads an already-resolved trusted path (explicit bypass)', () => {
    const abs = `${configMap.dataFolderPath}/pp-deploy-cp-tp-cluster.yaml`;
    expect(configMap.readYamlAbsolute(abs)).toBeTypeOf('object');
  });
});

describe('getPageContent (TPSEC-80 sibling /page-content hardening)', () => {
  it('returns content for a legitimate bare md name', () => {
    // connectDetailsPage.md ships in server/data (dev-from-source mode).
    expect(configMap.getPageContent('connectDetailsPage')).toBeTypeOf('string');
  });

  it('returns null for a traversal md name instead of reading outside the data dir', () => {
    expect(configMap.getPageContent('../../etc/passwd')).toBeNull();
    expect(configMap.getPageContent('../sso')).toBeNull();
  });

  it('returns null for a one-level sub-folder md name — bare-only, PCP-22615 does not widen /page-content', () => {
    // getPageContent does NOT pass allowSubdir, so a sub-folder .md stays rejected —
    // the sub-path relaxation is scoped to recipe yaml (readYaml) only.
    expect(configMap.getPageContent('menu-deploy/foo')).toBeNull();
  });
});

describe('getServableConfigFiles / isServableConfigFile (TPSEC-80 allowlist)', () => {
  it('includes config files referenced by the menu', () => {
    const files = configMap.getServableConfigFiles();
    expect(files.has('pp-deploy-cp-tp-cluster.yaml')).toBe(true);
    expect(files.has('pp-generic-runner.yaml')).toBe(true);
  });

  it('excludes sensitive same-folder files that the menu never references', () => {
    expect(configMap.isServableConfigFile('sso.yaml')).toBe(false);
    expect(configMap.isServableConfigFile('tenantList.yaml')).toBe(false);
    expect(configMap.isServableConfigFile('mockUser.yaml')).toBe(false);
  });

  it('rejects traversal file names', () => {
    expect(configMap.isServableConfigFile('../../../etc/rancher/k3s/k3s.yaml')).toBe(false);
    expect(configMap.isServableConfigFile('')).toBe(false);
    expect(configMap.isServableConfigFile(undefined)).toBe(false);
  });

  it('accepts a menu-referenced config file', () => {
    expect(configMap.isServableConfigFile('pp-deploy-cp-tp-cluster.yaml')).toBe(true);
  });

  it('serves a one-level sub-folder config end-to-end: allowlist + readYaml (PCP-22615 SaaS seam)', () => {
    // menuContent.yaml references menu-deploy/pp-sub.yaml (mirrors the SaaS layout),
    // so the unauthenticated /file-content gate must allow it AND readYaml must read it.
    expect(configMap.isServableConfigFile('menu-deploy/pp-sub.yaml')).toBe(true);
    const doc = configMap.readYaml('menu-deploy/pp-sub.yaml');
    expect(doc).not.toBeNull();
    expect(doc).toMatchObject({ kind: 'Recipe' });
  });

  it('memoizes the servable set — no re-parse of menuContent on repeat calls', () => {
    // Prime the cache for the current menuContent mtime, then assert a second
    // call is a cache hit that never re-reads/parses the menu (perf hardening).
    configMap.getServableConfigFiles();
    const spy = vi.spyOn(configMap, 'getMenuContent');
    const files = configMap.getServableConfigFiles();
    expect(spy).not.toHaveBeenCalled();
    expect(files.has('pp-generic-runner.yaml')).toBe(true);
    spy.mockRestore();
  });
});

describe('listRecipes (bundled dev recipes)', () => {
  it('lists title-addressable recipes with title/pipeline/config', () => {
    const recipes = configMap.listRecipes();
    expect(Array.isArray(recipes)).toBe(true);

    const titles = recipes.map((r) => r.title);
    expect(titles).toContain('deploy-cp-tp-cluster');
    expect(titles).toContain('testing');

    const deploy = recipes.find((r) => r.title === 'deploy-cp-tp-cluster');
    expect(deploy).toMatchObject({
      title: 'deploy-cp-tp-cluster',
      pipeline: 'generic-runner',
      config: 'pp-deploy-cp-tp-cluster.yaml',
    });
  });

  it('every listed recipe is resolvable via getRecipeByTitle', () => {
    for (const r of configMap.listRecipes()) {
      const result = configMap.getRecipeByTitle(r.title, r.pipeline);
      expect(result.error, `recipe "${r.title}" should resolve`).toBeUndefined();
      expect(result.recipe).toBeTypeOf('object');
    }
  });

  it('omits menu items that are not title-addressable', () => {
    const recipes = configMap.listRecipes();
    // "Helm install" (url /pipelines/helm-install, no title=) must not be listed.
    expect(recipes.some((r) => r.config === 'pp-helm-install.yaml')).toBe(false);
  });
});

describe('parsed-YAML caching', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configmap-cache-'));
  afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  // Symlinks need elevation on Windows, so the ConfigMap case is skipped on a
  // dev box that cannot create them rather than failing; it still runs in CI.
  const canSymlink = (() => {
    const probe = path.join(tmpRoot, '.symlink-probe');
    try {
      fs.symlinkSync('some-target', probe, 'dir');
      fs.unlinkSync(probe);
      return true;
    } catch {
      return false;
    }
  })();

  it('serves a repeated read from cache instead of re-parsing', () => {
    const file = path.join(tmpRoot, 'stable.yaml');
    // Pin both writes to the same explicit timestamp. Reading mtime back from
    // stat() and restoring it is not good enough: stat exposes a Date with
    // millisecond resolution while the filesystem keeps finer precision, so the
    // round trip perturbs mtime just enough to look like a real change.
    const pinned = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));

    fs.writeFileSync(file, 'value: aaa\n');
    fs.utimesSync(file, pinned, pinned);
    expect(configMap.readYamlAbsolute(file)).toEqual({ value: 'aaa' });

    // Same byte length, same mtime — indistinguishable from the cached copy as
    // far as stat() is concerned. Without a cache this returns 'bbb', which is
    // what makes this an assertion about caching rather than about reading.
    fs.writeFileSync(file, 'value: bbb\n');
    fs.utimesSync(file, pinned, pinned);
    expect(configMap.readYamlAbsolute(file)).toEqual({ value: 'aaa' });
  });

  it('re-parses once the file actually changes', () => {
    const file = path.join(tmpRoot, 'changing.yaml');
    fs.writeFileSync(file, 'value: 1\n');
    expect(configMap.readYamlAbsolute(file)).toEqual({ value: 1 });

    fs.writeFileSync(file, 'value: 222222\n');
    expect(configMap.readYamlAbsolute(file)).toEqual({ value: 222222 });
  });

  it.skipIf(!canSymlink)('picks up a ConfigMap update published by swapping ..data', () => {
    // Reproduces how kubelet publishes a ConfigMap change: the mounted file is a
    // symlink into `..data`, which itself points at a timestamped directory, and
    // an update writes a NEW directory then re-points `..data`. The mounted path
    // never changes, so a cache keyed on path alone would serve the old config
    // forever and the UI would stop reflecting config edits — exactly the
    // regression this test exists to prevent.
    const mount = path.join(tmpRoot, 'mount');
    fs.mkdirSync(mount);

    const v1 = path.join(mount, '..2026_01_01_00_00_00.111111111');
    fs.mkdirSync(v1);
    fs.writeFileSync(path.join(v1, 'conf.yaml'), 'tenants: 1\n');
    fs.symlinkSync('..2026_01_01_00_00_00.111111111', path.join(mount, '..data'), 'dir');

    const mounted = path.join(mount, 'conf.yaml');
    fs.symlinkSync(path.join('..data', 'conf.yaml'), mounted);
    expect(configMap.readYamlAbsolute(mounted)).toEqual({ tenants: 1 });

    const v2 = path.join(mount, '..2026_01_01_00_05_00.222222222');
    fs.mkdirSync(v2);
    fs.writeFileSync(path.join(v2, 'conf.yaml'), 'tenants: 2\n');
    // A freshly published file is genuinely newer; make that explicit so the
    // test cannot flake when both writes land in the same clock tick.
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(v2, 'conf.yaml'), later, later);

    const dataLink = path.join(mount, '..data');
    const swap = path.join(mount, '..data_tmp');
    fs.symlinkSync('..2026_01_01_00_05_00.222222222', swap, 'dir');
    try {
      // What kubelet does: an atomic rename over the existing link.
      fs.renameSync(swap, dataLink);
    } catch {
      // Windows refuses to rename over an existing symlink. Atomicity is not
      // what this test is about — the point is that the mounted path now
      // resolves to different content.
      fs.unlinkSync(dataLink);
      fs.renameSync(swap, dataLink);
    }

    expect(configMap.readYamlAbsolute(mounted)).toEqual({ tenants: 2 });
  });

  it('does not cache a failed read', () => {
    const missing = path.join(tmpRoot, 'not-there.yaml');
    expect(configMap.readYamlAbsolute(missing)).toBeNull();

    fs.writeFileSync(missing, 'value: now-here\n');
    expect(configMap.readYamlAbsolute(missing)).toEqual({ value: 'now-here' });
  });
});

describe('getMockUser', () => {
  it('does not write its per-call session index back into the shared cache', () => {
    const first = configMap.getMockUser();
    expect(first.mockUser.sessionIndex).toBeTruthy();

    // readYaml now returns a shared cached document. If getMockUser mutated it
    // in place, this edit would leak into every later caller.
    first.mockUser.email = 'mutated@example.com';

    const second = configMap.getMockUser();
    expect(second.mockUser.email).not.toBe('mutated@example.com');
    expect(second.mockUser.sessionIndex).toBeTruthy();
  });
});
