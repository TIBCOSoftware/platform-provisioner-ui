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

import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['server/**/*.test.js'],
    exclude: ['node_modules/**'],
    root: fileURLToPath(new URL('./', import.meta.url)),
    setupFiles: ['server/__tests__/setup.js']
    // NOTE: intentionally NO `server.deps.inline` for the CommonJS server
    // sources. A previous attempt inlined them (`inline: [/server\//]`) so that
    // `vi.mock()` could intercept a sibling `require()` — but that only worked on
    // POSIX. On Windows the regex never matched the back-slash module id, the
    // modules stayed external, and `vi.mock` silently no-op'd. With the default
    // (externalized) behavior the CJS modules resolve through Node's native
    // require cache on BOTH platforms, so a test can obtain the exact same
    // instance a route file uses via `createRequire(...)` + `vi.spyOn(...)`.
    // See server/routes/ws.test.js (TPSEC-107).
  }
})
