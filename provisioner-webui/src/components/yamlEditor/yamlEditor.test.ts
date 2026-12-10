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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { useMainStore } from "@/stores/store";
import YamlEditor from "./yamlEditor.vue";

// A minimal Ace editor: its session emits "change" like Ace does when the user types.
const session = new EventTarget();
let value = "";
const fakeEditor = {
  setOptions: vi.fn(),
  resize: vi.fn(),
  setReadOnly: vi.fn(),
  getSession: () => session,
  getValue: () => value,
  setValue: (next: string) => {
    value = next;
  }
};
vi.mock("ace-builds", () => ({ default: { edit: () => fakeEditor } }));
vi.mock("ace-builds/src-noconflict/ext-language_tools", () => ({}));

const type = (next: string) => {
  value = next;
  session.dispatchEvent(new Event("change"));
};

describe("yamlEditor: isEditingYaml when the editor closes (PCP-28389)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const mountEditor = async () => {
    return mount(YamlEditor, { props: { content: { meta: { guiEnv: { GUI_A: "a" } } } } });
  };

  it("releases its pending edit when closed within the debounce, so Run / Status are enabled again", async () => {
    const store = useMainStore();
    const wrapper = await mountEditor();
    type("meta:\n  guiEnv:\n    GUI_A: b\n");
    expect(store.isEditingYaml).toBe(true);
    wrapper.unmount(); // the YAML drawer closes before the 600 ms debounce fires
    expect(store.isEditingYaml).toBe(false);
  });

  it("releases it when closed while the YAML does not parse", async () => {
    const store = useMainStore();
    const wrapper = await mountEditor();
    type("meta: [unclosed\n");
    await vi.advanceTimersByTimeAsync(700);
    expect(store.isEditingYaml).toBe(true); // invalid YAML keeps it on while the editor is open
    wrapper.unmount();
    expect(store.isEditingYaml).toBe(false);
  });

  it("keeps a pending form write's hold on isEditingYaml when the editor closes", async () => {
    const store = useMainStore();
    const wrapper = await mountEditor();
    store.setOptionPending("meta.guiEnv.GUI_B", true);
    type("meta:\n  guiEnv:\n    GUI_A: c\n");
    wrapper.unmount();
    expect(store.isEditingYaml).toBe(true);
    store.clearOptionPending("meta.guiEnv.GUI_B");
    expect(store.isEditingYaml).toBe(false);
  });
});
