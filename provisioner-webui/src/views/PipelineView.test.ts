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

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { flushPromises, mount, shallowMount } from "@vue/test-utils";
import { setActivePinia, createPinia } from "pinia";
import { defineComponent } from "vue";
import _ from "lodash";
import type { PIPELINE_OPTION } from "@/types/pipeline";
import PipelineView from "./PipelineView.vue";
import pipelinesOptions from "@/components/pipelinesOptions.vue";
import menuContentService from "../services/menuContentService";
import { useMainStore } from "@/stores/store";

vi.mock("../services/menuContentService", () => ({
  default: {
    getMenuContent: vi.fn().mockResolvedValue({ menuConfig: [] }),
    findConfigFileFromMenuConfig: vi.fn().mockReturnValue(""),
    getPageContent: vi.fn()
  }
}));

vi.mock("../utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils")>();
  return {
    ...actual,
    default: {
      ...actual.default,
      getUiProperties: vi.fn().mockResolvedValue({})
    }
  };
});

vi.mock("vue-router", () => ({
  useRoute: vi.fn(() => ({ hash: "", params: {}, query: {}, path: "/pipelines" }))
}));

vi.mock("@/router", () => ({
  default: { push: vi.fn(), replace: vi.fn() }
}));

vi.mock("vue3-toastify", () => ({
  toast: { clearAll: vi.fn(), error: vi.fn(), success: vi.fn() }
}));

/**
 * Replicate the filtering logic from PipelineView.vue for unit testing.
 */
function filterUnreleasedOptions(
  options: PIPELINE_OPTION[],
  enableUnreleasedFeature: boolean
): PIPELINE_OPTION[] {
  return enableUnreleasedFeature
    ? options.filter((opt) => !opt.unreleasedFeature)
    : options;
}

const makeOption = (name: string, unreleasedFeature?: boolean): PIPELINE_OPTION => ({
  value: "",
  name,
  type: "string",
  guiType: "input",
  reference: `meta.guiEnv.${name}`,
  unreleasedFeature
});

describe("filterUnreleasedOptions", () => {
  it("returns all options when flag is off", () => {
    const options = [
      makeOption("Field1"),
      makeOption("Field2", true),
      makeOption("Field3", false)
    ];

    const result = filterUnreleasedOptions(options, false);
    expect(result).toHaveLength(3);
  });

  it("hides options with unreleasedFeature: true when flag is on", () => {
    const options = [
      makeOption("Field1"),
      makeOption("Field2", true),
      makeOption("Field3", false)
    ];

    const result = filterUnreleasedOptions(options, true);
    expect(result).toHaveLength(2);
    expect(result.map((o) => o.name)).toEqual(["Field1", "Field3"]);
  });

  it("returns all options when none have unreleasedFeature", () => {
    const options = [
      makeOption("Field1"),
      makeOption("Field2"),
      makeOption("Field3")
    ];

    const result = filterUnreleasedOptions(options, true);
    expect(result).toHaveLength(3);
  });

  it("returns empty array when all options are unreleased and flag is on", () => {
    const options = [
      makeOption("Field1", true),
      makeOption("Field2", true)
    ];

    const result = filterUnreleasedOptions(options, true);
    expect(result).toHaveLength(0);
  });

  it("handles empty options array", () => {
    expect(filterUnreleasedOptions([], false)).toHaveLength(0);
    expect(filterUnreleasedOptions([], true)).toHaveLength(0);
  });
});

describe("PipelineView – option writes from the form", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  const booleanOption = (reference: string, value: boolean): PIPELINE_OPTION => ({
    value,
    name: reference,
    type: "boolean",
    guiType: "checkbox",
    reference
  });

  it("writes every option change into the YAML, even two in the same tick", async () => {
    const store = useMainStore();
    const wrapper = shallowMount(PipelineView);
    // Load a recipe so the view tracks the store's YAML content.
    store.setYamlEditorContent({ meta: { guiEnv: { GUI_A: false, GUI_B: false } } });
    await wrapper.vm.$nextTick();

    // The form debounces per field, so two fields can land in the same tick.
    store.setPipelineOptionField(booleanOption("meta.guiEnv.GUI_A", true));
    store.setPipelineOptionField(booleanOption("meta.guiEnv.GUI_B", true));
    await wrapper.vm.$nextTick();

    expect(store.yamlEditorContent.meta.guiEnv).toEqual({ GUI_A: true, GUI_B: true });
    wrapper.unmount();
  });
});

describe("PipelineView + pipelinesOptions – a field landing never resets one still being edited", () => {
  const SOURCE_REF = "meta.guiEnv.GUI_SOURCE";
  const TARGET_REF = "meta.guiEnv.GUI_TARGET";
  const TEXT_REF = "meta.guiEnv.GUI_TEXT";

  // Render the real pipelinesOptions inside PipelineView; everything else is stubbed.
  const PipelinesListStub = defineComponent({
    components: { PipelinesOptions: pipelinesOptions },
    props: ["isInValid", "isShowYamlInPage", "pipelineGroups"],
    template: '<pipelines-options :is-in-valid="isInValid" :is-show-yaml-in-page="isShowYamlInPage" :pipeline-groups="pipelineGroups" />'
  });
  const stubs = {
    pipelinesList: PipelinesListStub,
    awsAccount: true,
    awsRegion: true,
    yamlView: true,
    Drawer: true,
    MarkdownView: true,
    RunConfirmChanges: true,
    Dialog: true,
    Button: { template: "<button><slot /></button>" },
    InputText: {
      props: ["modelValue"],
      emits: ["update:modelValue"],
      template: '<input class="stub-input-text" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />'
    },
    ToggleSwitch: {
      props: ["modelValue"],
      emits: ["update:modelValue"],
      template: '<input type="checkbox" class="stub-toggle" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />'
    },
    Stepper: { template: "<div><slot /></div>" },
    StepList: { template: "<div><slot /></div>" },
    StepPanels: { template: "<div><slot /></div>" },
    Step: { template: "<div><slot /></div>" },
    StepPanel: { template: "<div><slot /></div>" }
  };

  const options: PIPELINE_OPTION[] = [
    { value: false, name: "Source", type: "boolean", guiType: "checkbox", reference: SOURCE_REF, followOtherFieldsWhenChanged: [TARGET_REF] },
    { value: false, name: "Target", type: "boolean", guiType: "checkbox", reference: TARGET_REF },
    { value: "", name: "Text", type: "string", guiType: "input", reference: TEXT_REF }
  ];

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.mocked(menuContentService.getMenuContent).mockResolvedValue({ menuConfig: [] } as never);
    vi.mocked(menuContentService.findConfigFileFromMenuConfig).mockReturnValue("pipeline.yaml");
    vi.mocked(menuContentService.getPageContent).mockResolvedValue({
      data: { options: _.cloneDeep(options), groups: [] },
      headers: { etag: "1" }
    } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Load the page the way the app does: select a pipeline, PipelineView fetches its options.
  const mountLoaded = async () => {
    const store = useMainStore();
    const wrapper = mount(PipelineView, { global: { stubs } });
    store.setSelectedPipeline({
      id: "p1",
      name: "P1",
      defaultValue: "meta:\n  guiEnv:\n    GUI_SOURCE: false\n    GUI_TARGET: false\n    GUI_TEXT: ''\n"
    } as never);
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('fieldset[data-reference="' + TEXT_REF + '"]').exists()).toBe(true);
    vi.useFakeTimers();
    return { wrapper, store };
  };

  const textInput = (wrapper: ReturnType<typeof mount>) => wrapper.find('fieldset[data-reference="' + TEXT_REF + '"] .stub-input-text');
  const settle = async (wrapper: ReturnType<typeof mount>) => {
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();
  };

  it("keeps the text being typed when a followed checkbox lands mid-typing, then writes it", async () => {
    const { wrapper, store } = await mountLoaded();

    // t=0: the user checks the source; the source and its follow target are queued.
    await wrapper.find('fieldset[data-reference="' + SOURCE_REF + '"] .stub-toggle').setValue(true);
    await settle(wrapper);
    // t=150: the user types "ab" in the text field.
    vi.advanceTimersByTime(150);
    await textInput(wrapper).setValue("ab");
    await settle(wrapper);
    // t=210: the source and the target land in the YAML while "ab" is still pending.
    vi.advanceTimersByTime(60);
    await settle(wrapper);
    expect(store.yamlEditorContent.meta.guiEnv.GUI_TARGET).toBe(true);
    expect((textInput(wrapper).element as HTMLInputElement).value).toBe("ab");

    // The user keeps typing where the box is.
    await textInput(wrapper).setValue((textInput(wrapper).element as HTMLInputElement).value + "c");
    await settle(wrapper);
    vi.advanceTimersByTime(2000);
    await settle(wrapper);

    expect(store.yamlEditorContent.meta.guiEnv).toEqual({ GUI_SOURCE: true, GUI_TARGET: true, GUI_TEXT: "abc" });
    expect((textInput(wrapper).element as HTMLInputElement).value).toBe("abc");
    expect(store.isEditingYaml).toBe(false);

    // An edit made in the YAML editor still updates the form once nothing is pending.
    store.setYamlEditorContent({ meta: { guiEnv: { GUI_SOURCE: true, GUI_TARGET: true, GUI_TEXT: "from-yaml" } } });
    await settle(wrapper);
    expect((textInput(wrapper).element as HTMLInputElement).value).toBe("from-yaml");
    wrapper.unmount();
  });
});
