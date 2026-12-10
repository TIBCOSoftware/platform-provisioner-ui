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

// The instance and tests labels of a run on the status page (PCP-27736). The server writes
// them when it creates the run (server/runLabels.js); older runs have neither.

/** The test modes of a tests label: "hub-smoke.o11y-full" -> ["hub-smoke", "o11y-full"]. */
export const parseTestModes = (value?: string): string[] => (value ? value.split(".").filter(Boolean) : []);

const PACKAGE_NAMES: Record<string, string> = { hub: "Hub", o11y: "o11y" };

/** The label's text: ["hub-smoke", "o11y-smoke"] -> "Hub smoke · o11y smoke". */
export const testsLabelText = (modes: string[]): string =>
  modes
    .map((mode) => {
      const dash = mode.lastIndexOf("-");
      const pkg = dash === -1 ? mode : mode.substring(0, dash);
      const level = dash === -1 ? "" : mode.substring(dash + 1);
      return [PACKAGE_NAMES[pkg] || pkg, level].filter(Boolean).join(" ");
    })
    .join(" · ");

export const COLUMN_STORAGE_KEY = "task-status-selected-columns-v2";
const COLUMN_STORAGE_KEY_V1 = "task-status-selected-columns";

/**
 * The status page's visible columns. The choice saved before PCP-27736 is carried over with the
 * new Instance / Tests column turned on and Region turned off, as for a new user.
 */
export const savedColumns = (storage: Storage, defaults: string[]): string[] => {
  const saved = readColumns(storage, COLUMN_STORAGE_KEY);
  if (saved) {
    return saved;
  }
  const v1 = readColumns(storage, COLUMN_STORAGE_KEY_V1);
  storage.removeItem(COLUMN_STORAGE_KEY_V1);
  if (v1) {
    // Saved under the new key at once: the old one is gone from now on.
    const columns = [...v1.filter((field) => field !== "info.region"), "info.instance"];
    storage.setItem(COLUMN_STORAGE_KEY, JSON.stringify(columns));
    return columns;
  }
  return defaults;
};

// A saved column list, or null when there is none or it is not a list of names.
const readColumns = (storage: Storage, key: string): string[] | null => {
  try {
    const value = JSON.parse(storage.getItem(key) || "null");
    return Array.isArray(value) && value.every((field) => typeof field === "string") ? value : null;
  } catch {
    return null;
  }
};
