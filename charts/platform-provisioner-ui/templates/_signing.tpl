#
# Copyright © 2026. Cloud Software Group, Inc.
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
#

{{/*
  Stable signing secrets for MCP_JWT_SECRET and SESSION_SECRET, derived from
  sso.pem.private.

  Without a stable value the server generates a random key per process, so
  every pod restart invalidates every MCP OAuth client and token and every web
  session at once. A random value cannot be persisted from the chart when it is
  rendered by a GitOps tool (`helm template` has no cluster access, so `lookup`
  is always empty). A value derived deterministically from a secret the chart
  already receives is stable across renders and needs no extra step.

  The PEM is the only input, so the derived keys are exactly as confidential as
  the PEM itself, which already sits in the same Secret. sha256 is one-way, and
  a distinct label per purpose keeps the two keys different.

  Guard: with no PEM, or one too short to be a real key, nothing is derived.
  Hashing an empty input would produce a publicly computable signing key.
  In that case the caller falls back to the server's per-process random key.
*/}}

{{/* "true" when sso.pem.private can be used to derive signing secrets. */}}
{{- define "platform-provisioner-ui.signing.enabled" -}}
{{- if ge (len (trim (.Values.sso.pem.private | default "" | toString))) 512 -}}true{{- end -}}
{{- end -}}

{{/* Derived secret for a given purpose label, hex-encoded (64 chars). */}}
{{- define "platform-provisioner-ui.signing.derive" -}}
{{- printf "platform-provisioner-ui/%s/v1:%s" .purpose (trim (.root.Values.sso.pem.private | toString)) | sha256sum -}}
{{- end -}}
