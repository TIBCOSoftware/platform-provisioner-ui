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

const configMap = require('./configmap');
const axios = require("axios");
const fs = require("fs");

const base64Encode = function(str) {
  const buff = Buffer.from(str);
  return buff.toString('base64');
};

const base64Decode = function(str) {
  const buff = Buffer.from(str, 'base64');
  return buff.toString();
};

/**
 * The value will be converted to string.
 * @param {Object} jsonObj
 */
const cleanEmptyProperty = function(jsonObj) {
  if(jsonObj) {
    const objArray = [];
    Object.keys(jsonObj).forEach(key => {
      if(jsonObj[key] !== null && (jsonObj[key]+'').trim() !== '') {
        objArray.push({
          name: key,
          value: (jsonObj[key]+'').trim()
        });
      }
    });
    return objArray;
  }
  return [];
};

const parseBasicAuth = function(auth) {
  const decodedAuth = base64Decode(auth);
  const p = decodedAuth.indexOf(':');
  if(p > 0) {
    return {
      name: decodedAuth.substring(0, p),
      pass: decodedAuth.substring(p+1),
      auth: auth
    };
  } else {
    return {};
  }
};

const parseBasicAuthHeader = function(auth) {
  if(auth && auth.trim()) {
    auth = auth.trim();
    const values = auth.split(" ");
    if(values.length === 2 && values[0] === 'Basic') {
      return parseBasicAuth(values[1]);
    }
  }
  return null;
};

const authenticateUser = function(username, password) {
  if(username && password) {
    // Passwords are not stored on the server, only the hash of the password and the salt used to generate the hash
    // The basicAuth value is a base64 encoded value in the following format:
    // <username>:<salted password hash>:<salt used to generate hash>
    const authInfo = configMap.getTenantBasicAuth(username);
    if(authInfo) {
      // Using the password from the request, apply salt and perform the same hash logic
      const crypto = require('crypto');
      const generatedHash = crypto.createHash('sha512').update(password + authInfo.salt).digest('hex');
      // If the generated hash matches the stored hash, the user is authenticated
      if(generatedHash === authInfo.sha) {
        return authInfo;
      }
    }
    else {
      console.error('Username ' + username + ' was not found in ConfigMap');
    }
  }
  return null;
};

const handleError = function (ctx, e, message) {
  message = message ? message + ", error: " + e.message : e.message;
  console.error(message);
  ctx.status = e.statusCode || 500;
  ctx.body = {
    error: ctx.status,
    message: message
  };
};

const delay = function (ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const simpleHelmChartUrlToFileName = function(helmChartUrl, sep = "_") {
  if (!helmChartUrl || typeof helmChartUrl !== "string") {
    return "";
  }
  const url = new URL(helmChartUrl);
  // Extract owner/repo/blob/branch/path/to/file.ext
  const parts = url.pathname.split("/").filter(p => p);
  // If the structure is abnormal, degrade to a sanitized entire URL
  if (parts.length < 5 || parts[2] !== "blob") {
    return helmChartUrl.replace(/[^A-Za-z0-9]+/g, sep);
  }
  const owner = parts[0];
  const repo = parts[1];
  const branch = parts[3];
  const fileParts = parts.slice(4);
  const fileName = fileParts.join(sep);
  return `${owner}${sep}${repo}${sep}${branch}${sep}${fileName}`.toLowerCase();
}

// Hosts we are willing to fetch a user-supplied helm chart file from.
// Helm chart index.yaml files only ever live on GitHub (public github.com or the
// TIBCO internal repo on raw.githubusercontent.com), so we hard-restrict to these.
const ALLOWED_HELM_CHART_HOSTS = new Set([
  "github.com",
  "raw.githubusercontent.com",
]);

/**
 * Validate that a user-supplied helm chart URL is safe to fetch (anti-SSRF).
 * Only https:// URLs pointing at a GitHub host are permitted; everything else
 * (other schemes, internal IPs/hosts, cloud metadata endpoints, malformed URLs)
 * is rejected. This prevents unauthenticated full-URL SSRF via helmChartUrl.
 * @param {string} helmChartUrl - The user-supplied URL to validate.
 * @returns {boolean} true if the URL is an allowed GitHub https URL.
 */
const isAllowedHelmChartUrl = function(helmChartUrl) {
  if (!helmChartUrl || typeof helmChartUrl !== "string") {
    return false;
  }
  let url;
  try {
    url = new URL(helmChartUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") {
    return false;
  }
  // Reject non-default ports: GitHub only serves on 443, so a custom port would
  // only broaden egress. (new URL() already normalizes the host to lowercase
  // ASCII/punycode, which defeats case, userinfo "@" and IDN-homograph tricks.)
  if (url.port !== "" && url.port !== "443") {
    return false;
  }
  return ALLOWED_HELM_CHART_HOSTS.has(url.hostname.toLowerCase());
}

/**
 * Sanitize a post-login redirect target to prevent open-redirect attacks.
 * Only same-origin, root-relative paths are allowed; anything else (absolute
 * URLs like "https://evil.com", protocol-relative URLs like "//evil.com", or
 * backslash variants like "/\evil.com" that browsers may normalize into a
 * cross-origin redirect) falls back to "/".
 * @param {string} rawUrl - The untrusted callback URL (e.g. from a query param).
 * @returns {string} A safe same-origin path, or "/" when the input is unsafe.
 */
const getSafeCallbackUrl = function (rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    return "/";
  }
  // Reject control characters (incl. TAB/CR/LF) outright. Browsers strip these
  // from a URL before parsing, so "/\t/evil.com" would collapse to "//evil.com"
  // (cross-origin). Rejecting keeps this helper self-contained and safe at any
  // redirect sink, not just Koa's (which happens to percent-encode them).
  if (Array.from(rawUrl).some(c => c.charCodeAt(0) <= 0x1f || c.charCodeAt(0) === 0x7f)) {
    return "/";
  }
  // The RAW input must already be root-relative (a single leading "/"). Reject
  // anything else up front — absolute URLs ("https://evil.com") and even a
  // leading backslash ("\evil.com") that would otherwise be coerced into a
  // path — so we only ever pass through genuinely same-origin input.
  if (rawUrl.charCodeAt(0) !== 0x2f) {
    return "/";
  }
  // Normalize backslashes so "/\evil.com" can't be reinterpreted by the browser
  // into a protocol-relative (cross-origin) URL, then reject "//host".
  const normalized = rawUrl.replace(/\\/g, "/");
  if (normalized.charCodeAt(1) === 0x2f) {
    return "/";
  }
  // Same-origin root-relative path (incl. host-looking "/evil.com") preserved
  // with its query and hash.
  return normalized;
};

/**
 * Fetch a helm chart file from GitHub, supports ETag for caching
 * @param {string} helmChartUrl - The URL of the helm chart file from GitHub to fetch,
 * can be a standard GitHub URL or a raw.githubusercontent.com URL.
 * @param {string} [token] - Optional GitHub access token for authentication.
 * @param {string} [etag] - Optional ETag value for caching.
 * @returns {Promise<axios.AxiosResponse<any>>}
 */
const fetchHelmChartFile = async function(helmChartUrl, token = "", etag = "") {
  // Defense-in-depth: never issue a request to a non-allowlisted URL, even if a
  // caller forgot to validate. Callers should reject with 400 before reaching here.
  if (!isAllowedHelmChartUrl(helmChartUrl)) {
    const err = new Error(`Refusing to fetch disallowed helm chart URL: ${helmChartUrl}`);
    err.statusCode = 400;
    throw err;
  }
  // if the url is a GitHub url, change it to raw.githubusercontent.com format
  if (!helmChartUrl.includes("raw.githubusercontent.com")) {
    helmChartUrl = helmChartUrl
      .replace("https://github.com/", "https://raw.githubusercontent.com/")
      .replace("/blob/", "/");
  }
  const headers = {
    Accept: "application/vnd.github.raw"
  };
  if (token) {
    headers["Authorization"] = `token ${token}`;
  }
  if (etag) {
    headers["If-None-Match"] = etag;
  }
  console.log(`Fetching Helm chart file from Github: ${helmChartUrl}`);
  return axios.get(helmChartUrl, {
    headers: headers,
    responseType: "text",
    // Do not follow redirects (anti-SSRF): the allowlist only validates the initial
    // URL, so a 30x from an allowlisted GitHub host to an internal address would
    // otherwise reintroduce SSRF. The github.com -> raw.githubusercontent.com rewrite
    // above returns the file body directly with 200, so the normal path never redirects.
    maxRedirects: 0,
    validateStatus: (status) => {
      return status === 200 || status === 304;
    }
  });
}

const saveHelmChartFile = function(filePath, content, newEtag = "") {
  // if file exists, remove it first
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
  if (newEtag) {
    // add etag as the last line of the file
    content += `\netag: ${newEtag}\n`;
  }
  let generatedAt = configMap.loadYamlContent(content)?.generated;
  if (!generatedAt) {
    generatedAt = new Date().toISOString();
    content += `\ngenerated: ${generatedAt}\n`;
  }
  console.log("Saved Helm chart file to " + filePath);
  fs.writeFileSync(filePath, content, 'utf8');
  return generatedAt;
}

module.exports = {
  base64Encode: base64Encode,
  base64Decode: base64Decode,
  delay: delay,
  cleanEmptyProperty: cleanEmptyProperty,
  handleError: handleError,
  parseBasicAuthHeader: parseBasicAuthHeader,
  parseBasicAuth: parseBasicAuth,
  authenticateUser: authenticateUser,
  simpleHelmChartUrlToFileName: simpleHelmChartUrlToFileName,
  getSafeCallbackUrl: getSafeCallbackUrl,
  isAllowedHelmChartUrl: isAllowedHelmChartUrl,
  fetchHelmChartFile: fetchHelmChartFile,
  saveHelmChartFile: saveHelmChartFile,
};
