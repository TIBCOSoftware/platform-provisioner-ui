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

const yaml = require('js-yaml');
const path = require('path');
const fs = require('fs');
const nconf = require('nconf');
const isOnPrem = process.env.ON_PREM_MODE === 'true';
const isFromSource = process.env.DEV_START_FROM_SOURCE === 'true';

let tenantListPath;
let templatesPath;
let menuContentPath;
let mockUserPath;
let pipelinesTemplatesPath;
let ssoPath;
// PIPELINE_MENU_CONFIG is the path to the data folder, which contains the YAML files
// PIPELINE_MENU_CONFIG could be an absolute path or a relative path to the root of the project
// e.g., PIPELINE_MENU_CONFIG=charts/provisioner-config-cloud/config
// e.g. PIPELINE_MENU_CONFIG=~/provisioner-webui/server/data
let dataPath = process.env.PIPELINE_MENU_CONFIG || path.resolve(__dirname, `data`);
if (path.isAbsolute(dataPath) === false) {
  dataPath = path.resolve(__dirname, "../..", dataPath);
}
// download folder path for any temporary downloaded files
let downloadFolderPath = "/tmp";
// if it is windows, use %TEMP% environment variable
if (process.platform === "win32") {
  downloadFolderPath = process.env.TEMP || "C:\\Temp";
}

exports.init = function() {
  if (isFromSource) {
    tenantListPath = `${dataPath}/tenantList.yaml`;
    templatesPath = `${dataPath}/templates.yaml`;
    menuContentPath = `${dataPath}/menuContent.yaml`;
    pipelinesTemplatesPath = `${dataPath}/pipelinesTemplates.yaml`;
    mockUserPath = path.resolve(__dirname, `mockData/mockUser.yaml`);
  } else {
    tenantListPath = nconf.get('configmap:tenantList');
    templatesPath = nconf.get('configmap:templates');
    menuContentPath = nconf.get('configmap:menuContent');
    pipelinesTemplatesPath = nconf.get('configmap:pipelinesTemplates');
    mockUserPath = nconf.get('configmap:mockUser');
  }
  if (!isOnPrem) {
    ssoPath = isFromSource ? `${dataPath}/sso.yaml` : nconf.get('configmap:sso');
  }
};

// Parsed YAML, keyed by resolved file path, invalidated when the file's mtime
// or size changes. Both readYaml and readYamlAbsolute funnel through here, so
// every config read benefits.
//
// Why: these files are read on the request path — tenantList.yaml on every
// authenticated request (getTenantBasicAuth / getAccountBySsoUser), and the
// tp-helm-charts index on every /helm-chart-version call. js-yaml parses
// synchronously, so re-parsing them blocks the event loop. Measured on the
// production pod: 81 MB of YAML parsed in 3 minutes — a 15 MB Helm index parsed
// 5 times plus a 45 KB tenantList read 61 times — which stalled the process
// long enough that it missed its readiness probe and was pulled out of the
// Service endpoints, logging users out.
//
// This must NOT break ConfigMap hot-reload. Kubernetes mounts a ConfigMap as
// `<file> -> ..data/<file>`, where `..data` is a symlink to a timestamped
// directory; an update is published by writing a NEW directory and atomically
// re-pointing `..data`. fs.statSync follows symlinks, so it reports the real
// file behind `..data` and a publish always shows a new mtime. Invalidation is
// immediate — the first request after the update already sees the new content,
// with no TTL window to wait out. configmap.test.js reproduces that swap.
//
// The cached document is returned BY REFERENCE and must be treated as read-only
// by callers; anything that needs to mutate it clones first (see getMockUser).
const yamlCache = new Map();

const readYaml = function(yamlFile) {
  try {
    // Follows symlinks, so for a ConfigMap mount this stats the real file
    // behind `..data`, not the symlink that never changes.
    const stats = fs.statSync(yamlFile);
    const cached = yamlCache.get(yamlFile);
    if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
      return cached.doc;
    }
    const doc = yaml.load(fs.readFileSync(yamlFile, 'utf8'));
    yamlCache.set(yamlFile, { mtimeMs: stats.mtimeMs, size: stats.size, doc });
    console.log('Loading YAML content from ' + yamlFile);
    return doc;
  } catch (e) {
    console.error("Error reading YAML file: " +  yamlFile + ", error: " + e.message);
  }
  return null;
};

exports.dataFolderPath = dataPath;
exports.downloadFolderPath = downloadFolderPath;

exports.loadYamlContent = function(yamlFileContent) {
  try {
    return yaml.load(yamlFileContent);
  } catch (e) {
    console.error("Error reading YAML file content, error: " + e.message);
  }
  return null;
};

/**
 * Resolve a user-supplied file name to an absolute path that is guaranteed to
 * stay inside `baseDir`. Returns null when the name is unsafe.
 *
 * TPSEC-80: the /file-content endpoint fed `fileName` straight into a path
 * concat + fs.readFileSync. This keeps the traversal containment (parent-dir
 * refs, absolute paths, backslashes and null bytes are rejected, and the
 * resolved path must stay under `baseDir`). By default only a BARE file name is
 * accepted; pass `allowSubdir` to also accept ONE level of menu sub-folder — the
 * SaaS provisioner-config-cloud recipe layout, e.g. "menu-deploy/pp-x.yaml"
 * (PCP-22615). Only recipe reads (readYaml) opt in; .md page content stays bare,
 * so the fix does not widen the unauthenticated /page-content surface. Containment
 * is lexical (path.resolve does not resolve symlinks) — the same posture as the
 * original guard; the mounted config dir is ops-controlled and read-only. The
 * unauthenticated /file-content endpoint's real gate is the menuContent allowlist
 * (isServableConfigFile); this only contains.
 * @param {string} baseDir - the directory the file must live in
 * @param {string} fileName - the untrusted file name (bare, or one sub-folder deep if allowSubdir)
 * @param {{allowSubdir?: boolean}} [opts] - allowSubdir: accept one menu sub-folder level
 * @returns {string|null} absolute path inside baseDir, or null if unsafe
 */
function resolveWithinDir(baseDir, fileName, { allowSubdir = false } = {}) {
  if (!baseDir || typeof baseDir !== 'string' || !fileName || typeof fileName !== 'string') {
    return null;
  }
  // Reject NUL bytes, backslashes (Windows separator / trick) and absolute paths.
  if (fileName.includes('\0') || /\\/.test(fileName) || path.isAbsolute(fileName)) {
    return null;
  }
  // Recipe configs (readYaml, allowSubdir) may live ONE level deep in a menu
  // sub-folder — the SaaS provisioner-config-cloud layout, e.g. "menu-deploy/pp-x.yaml"
  // (PCP-22615). Every other caller (e.g. .md page content) stays bare. Require the
  // allowed number of segments, none empty (blocks "//", leading/trailing "/"),
  // none "." or ".." (blocks parent-dir traversal).
  const segments = fileName.split('/');
  const maxSegments = allowSubdir ? 2 : 1;
  if (segments.length > maxSegments || segments.some((s) => s === '' || s === '.' || s === '..')) {
    return null;
  }
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, fileName);
  // Defence in depth: the resolved path must stay strictly under baseDir.
  if (resolved !== path.join(resolvedBase, fileName) ||
      !resolved.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolved;
}
exports.resolveWithinDir = resolveWithinDir;

// Read a YAML config file by name — a bare name (e.g. "pp-generic-runner.yaml") or
// one menu sub-folder deep (e.g. "menu-deploy/pp-x.yaml" — the SaaS layout,
// PCP-22615), always contained to the config dir via resolveWithinDir. This is the
// ONLY entry point that should ever see caller/user-supplied names — the containment
// guard can no longer be toggled off by an argument (TPSEC-80 hardening). For an
// already-resolved, trusted server-side path use readYamlAbsolute instead.
exports.readYaml = function(yamlFileName) {
  const baseDir = isFromSource ? dataPath : nconf.get('configmap:yamlConfigFolderPath');
  const yamlConfigFile = resolveWithinDir(baseDir, yamlFileName, { allowSubdir: true });
  if (!yamlConfigFile) {
    console.error('Rejected unsafe YAML file name: ' + yamlFileName);
    return null;
  }
  return readYaml(yamlConfigFile);
};

// Read a YAML file from an ALREADY-RESOLVED, trusted server-side absolute path
// (e.g. downloadFolderPath + a sanitized helm-chart file name) — never raw user
// input. Deliberately skips resolveWithinDir; the distinct name makes every
// unguarded read greppable, so it cannot be reached by accident from a bare name.
exports.readYamlAbsolute = function(resolvedPath) {
  return readYaml(resolvedPath);
};

/**
 * Collect the set of config file names that the menu config explicitly
 * references (the `config` field on any menu item, at any depth). These are the
 * only files the unauthenticated /file-content endpoint is allowed to serve —
 * sensitive same-folder files (sso.yaml, tenantList.yaml, mockUser.yaml) are
 * never menu-referenced, so they are excluded by construction. TPSEC-80.
 * @returns {Set<string>} servable config file names
 */
// Memoized servable-file set, invalidated by the menuContent file's mtime. The
// unauthenticated /file-content endpoint calls isServableConfigFile on EVERY
// request; without this it would re-read + YAML-parse menuContent and re-walk the
// tree each time — synchronous work an unauthenticated caller could drive on the
// shared event loop. Rebuild only when the file changes (mtime differs).
let servableFilesCache = null; // { mtimeMs, files }

function menuContentMtimeMs() {
  try {
    return fs.statSync(menuContentPath).mtimeMs;
  } catch (e) {
    return null; // file missing/unreadable → don't serve from cache
  }
}

exports.getServableConfigFiles = function() {
  const mtimeMs = menuContentMtimeMs();
  if (mtimeMs !== null && servableFilesCache && servableFilesCache.mtimeMs === mtimeMs) {
    return servableFilesCache.files;
  }
  const menuContent = exports.getMenuContent();
  const files = new Set();
  const walk = (items) => {
    if (!items) return;
    for (const item of items) {
      if (item.config) files.add(item.config);
      if (item.items) walk(item.items);
    }
  };
  if (menuContent && menuContent.menuConfig) {
    walk(menuContent.menuConfig);
  }
  // Only cache a successful stat; a null mtime (missing file) rebuilds next time
  // so a later-appearing menu is picked up.
  if (mtimeMs !== null) {
    servableFilesCache = { mtimeMs, files };
  }
  return files;
};

/**
 * Whether `fileName` is a config file the menu config references, i.e. safe to
 * serve via the unauthenticated /file-content endpoint. TPSEC-80.
 * @param {string} fileName
 * @returns {boolean}
 */
exports.isServableConfigFile = function(fileName) {
  return !!fileName && exports.getServableConfigFiles().has(fileName);
};

exports.getTemplates = function() {
  return readYaml(templatesPath);
};

exports.getMenuContent = function() {
  return readYaml(menuContentPath);
};

exports.getPipelinesTemplates = function() {
  return readYaml(pipelinesTemplatesPath);
};

exports.getSsoConfig = function() {
  return readYaml(ssoPath);
};

exports.getMockUser = function() {
  const cached = readYaml(mockUserPath);
  // readYaml hands back the shared cached document, so clone the branch we are
  // about to mutate — writing sessionIndex straight into it would poison the
  // cache and give every later caller the same "fresh" session index.
  // Spreading null still throws on the property access below, which preserves
  // the original failure behaviour for a missing/unreadable mock user file.
  const mockUserData = { ...cached, mockUser: { ...cached["mockUser"] } };
  mockUserData["mockUser"]["sessionIndex"] = "id" + (new Date()).getTime() + "." + Math.floor(Number(process.hrtime.bigint()) / 1e8);
  return mockUserData;
};

exports.getPageContent = function(mdFile) {
  // TPSEC-80: /page-content/:content and the non-yaml branch of /file-content both
  // reach this on the unauthenticated router. In production the path comes from a
  // keyed nconf lookup (no concat, safe), but the isFromSource branch concatenated
  // `mdFile` straight into a path — a `%2f`-encoded traversal read arbitrary .md
  // files. Route the from-source lookup through resolveWithinDir so the whole
  // file-read surface (not just /file-content) is contained.
  let configMapPath = nconf.get('configmap:md:' + mdFile);
  if (isFromSource) {
    // Bare-only (no allowSubdir): .md page content never lives in a sub-folder, so
    // the PCP-22615 sub-path relaxation does NOT widen the unauthenticated
    // /page-content surface — only recipe yaml (readYaml) opts into sub-folders.
    configMapPath = resolveWithinDir(dataPath, `${mdFile}.md`);
  }
  if (configMapPath && fs.existsSync(configMapPath)) {
    return fs.readFileSync(configMapPath, 'utf8');
  } else {
    console.error('Error reading MD file: ' + mdFile);
    return null;
  }
};

function getTenantAccounts(tenantId, doc) {
  const accounts = [];
  if (tenantId && doc.tenants) {
    if (tenantId === 'admin') {
      // return all accounts
      Object.keys(doc.tenants).forEach((id) => {
        accounts.push({
          id: id,
          roles: doc.tenants[id].accounts
        });
      });
    } else {
      for (const tId in doc.tenants) {
        if (tId === tenantId) {
          accounts.push({
            id: tenantId,
            roles: doc.tenants[tenantId].accounts
          });
          break;
        }
      }
    }
  }
  return accounts;
}

exports.getTenantBasicAuth = function(tenant) {
  const doc = readYaml(tenantListPath);
  if(doc && doc.tenants) {
    const idArray = Object.keys(doc.tenants);
    for(let i = 0; i < idArray.length; i++) {
      // The basicAuth value stored in the ConfigMap is a base64 encoded value in the following format:
      // <username>:<salted password hash>:<salt used to generate hash>
      const authInfo = Buffer.from(doc.tenants[idArray[i]].basicAuth, 'base64').toString().split(':');
      if(authInfo && (authInfo.length === 3)) {
        const username = authInfo[0];
        if(tenant === username) {
          return {
            username: username,
            sha: authInfo[1],
            salt: authInfo[2],
            basicAuth: doc.tenants[idArray[i]].basicAuth,
            accounts: getTenantAccounts(username, doc)
          };
        }
      }
    }
  }
  return null;
};

exports.getAccountBySsoUser = function(userEmail) {
  const email = userEmail.trim().toLowerCase();
  const doc = readYaml(tenantListPath);
  if(doc && doc.tenants && doc.users) {
    const users = doc.users;

    // lookup user
    let groups = null;
    for(const user of users) {
      if (user.email && user.email.toLowerCase() === email) {
        groups = user.groups;
        break;
      }
    }

    if (groups && groups.length > 0) {

      if (groups.indexOf('admin') !== -1) {
        return getTenantAccounts('admin', doc);
      } else {
        let accounts = [];
        for (const tenantId in doc.tenants) {
          if (groups.indexOf(tenantId) !== -1) {
            accounts = accounts.concat(getTenantAccounts(tenantId, doc));
          }
        }
        return accounts;
      }

    }
  }
  return [];
};

/**
 * Recursively search menu config items for a matching recipe title.
 * A recipe is title-addressable when its menu item carries both a `config`
 * file and a `title=<title>` query parameter in its `url`.
 * @param {Array} items - Menu config items
 * @param {string} title - Recipe title to search for
 * @param {string} [pipeline] - Optional pipeline type to narrow the search
 * @returns {string|null} Config filename or null
 */
function findConfigByTitle(items, title, pipeline) {
  if (!items) return null;
  for (const item of items) {
    if (item.url) {
      const urlMatch = item.url.includes(`title=${title}`);
      const pipelineMatch = !pipeline || item.url.includes(`/pipelines/${pipeline}`);
      if (urlMatch && pipelineMatch && item.config) {
        return item.config;
      }
    }
    if (item.items) {
      const found = findConfigByTitle(item.items, title, pipeline);
      if (found) return found;
    }
  }
  return null;
}
exports.findConfigByTitle = findConfigByTitle;

/**
 * Look up a published recipe template by title. Shared by the REST
 * `GET /cic2/public/v1/recipe` endpoint and the MCP `getRecipe` tool so both
 * return the identical payload. This is a pure config-file lookup (menu config
 * + recipe YAML on disk) — it needs no shared team API key, only that the
 * caller is already authenticated (Basic/SSO for REST, per-user OAuth for MCP).
 * @param {string} title - Recipe title (e.g. "deploy-tp-on-prem-gcp-k3s")
 * @param {string} [pipeline] - Optional pipeline type to narrow the lookup
 * @returns {{recipe: object} | {error: string, reason: 'no-menu'|'title-not-found'|'file-not-found'}}
 */
exports.getRecipeByTitle = function(title, pipeline) {
  const menuContent = exports.getMenuContent();
  if (!menuContent || !menuContent.menuConfig) {
    return { error: 'Menu configuration not available', reason: 'no-menu' };
  }
  const configFile = findConfigByTitle(menuContent.menuConfig, title, pipeline || null);
  if (!configFile) {
    return { error: `Recipe not found for title: ${title}`, reason: 'title-not-found' };
  }
  const recipe = exports.readYaml(configFile);
  if (!recipe) {
    return { error: `Recipe file not found: ${configFile}`, reason: 'file-not-found' };
  }
  return { recipe };
};

/**
 * List the title-addressable published recipes (menu items that expose a recipe
 * via a `title=` query param + a `config` file). Mirrors the UI catalog so a
 * caller can discover the titles accepted by getRecipeByTitle.
 * @returns {Array<{title: string, label: string|null, pipeline: string|null, config: string}>}
 */
exports.listRecipes = function() {
  const menuContent = exports.getMenuContent();
  const recipes = [];
  const walk = (items) => {
    if (!items) return;
    for (const item of items) {
      if (item.url && item.config) {
        const titleMatch = item.url.match(/[?&]title=([^&]+)/);
        if (titleMatch) {
          const pipelineMatch = item.url.match(/\/pipelines\/([^/?]+)/);
          recipes.push({
            title: decodeURIComponent(titleMatch[1]),
            label: item.label || null,
            pipeline: pipelineMatch ? pipelineMatch[1] : null,
            config: item.config,
          });
        }
      }
      if (item.items) walk(item.items);
    }
  };
  if (menuContent && menuContent.menuConfig) {
    walk(menuContent.menuConfig);
  }
  return recipes;
};

