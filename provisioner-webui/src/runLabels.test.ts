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

import { describe, it, expect, beforeEach } from "vitest";
import { COLUMN_STORAGE_KEY, parseTestModes, savedColumns, testsLabelText } from "./runLabels";

describe("parseTestModes", () => {
  it.each([
    ["hub-smoke.o11y-full", ["hub-smoke", "o11y-full"]],
    ["hub-full", ["hub-full"]],
    ["", []],
    [undefined, []]
  ])("reads %j", (value, modes) => {
    expect(parseTestModes(value)).toEqual(modes);
  });
});

describe("testsLabelText", () => {
  it.each([
    [["hub-smoke", "o11y-smoke"], "Hub smoke · o11y smoke"],
    [["hub-full"], "Hub full"],
    [["o11y-full"], "o11y full"],
    // A mode a newer server writes still reads.
    [["bw-smoke", "other"], "bw smoke · other"]
  ])("writes %j as %s", (modes, text) => {
    expect(testsLabelText(modes)).toBe(text);
  });
});

describe("savedColumns", () => {
  const DEFAULTS = ["info.instance", "info.note", "info.created", "info.duration"];
  beforeEach(() => localStorage.clear());

  it("uses the defaults for a new user", () => {
    expect(savedColumns(localStorage, DEFAULTS)).toEqual(DEFAULTS);
  });

  it("keeps the saved choice", () => {
    localStorage.setItem(COLUMN_STORAGE_KEY, JSON.stringify(["info.region"]));
    expect(savedColumns(localStorage, DEFAULTS)).toEqual(["info.region"]);
  });

  it("carries the choice saved before PCP-27736 over, with Instance / Tests on and Region off", () => {
    localStorage.setItem("task-status-selected-columns", JSON.stringify(["info.note", "info.account", "info.region", "info.created"]));
    expect(savedColumns(localStorage, DEFAULTS)).toEqual(["info.note", "info.account", "info.created", "info.instance"]);
    // Carried over once: the old key is gone, and the next visit reads the same choice.
    expect(localStorage.getItem("task-status-selected-columns")).toBeNull();
    expect(savedColumns(localStorage, DEFAULTS)).toEqual(["info.note", "info.account", "info.created", "info.instance"]);
  });

  it.each(["not json", "null", '{"a":1}', '[1,2]'])("uses the defaults when the saved value is %s", (value) => {
    localStorage.setItem(COLUMN_STORAGE_KEY, value);
    localStorage.setItem("task-status-selected-columns", value);
    expect(savedColumns(localStorage, DEFAULTS)).toEqual(DEFAULTS);
  });
});
