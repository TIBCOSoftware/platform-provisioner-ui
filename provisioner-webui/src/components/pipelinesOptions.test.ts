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
import { mount } from "@vue/test-utils";
import { setActivePinia, createPinia } from "pinia";
import _ from "lodash";
import pipelinesOptions from "./pipelinesOptions.vue";
import { useMainStore } from "@/stores/store";
import type { PIPELINE_OPTION } from "@/types/pipeline";

vi.mock("../utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils")>();
  return {
    ...actual,
    default: {
      buildPublicApiUrl: vi.fn().mockReturnValue("https://example.com/api"),
      getUiProperties: vi.fn().mockResolvedValue({ NODE_ENV: "production" }),
      deployPipeline: vi.fn(),
      openNewTab: vi.fn(),
      httpGet: vi.fn().mockResolvedValue([])
    },
    // Delegate to the real implementation so restore-default behavior can be asserted.
    formatDataType: vi.fn((type: string, value: any) => actual.formatDataType(type, value)),
    toHashKey: vi.fn((v: string) => v)
  };
});

vi.mock("vue3-toastify", () => ({
  toast: { success: vi.fn(), error: vi.fn() }
}));

vi.mock("vue-router", () => ({
  useRoute: vi.fn(() => ({ hash: "", params: {}, query: {} }))
}));

vi.mock("@/router", () => ({
  default: { push: vi.fn() }
}));

describe("pipelinesOptions – change tracking", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  const mountComponent = (props = {}) => {
    return mount(pipelinesOptions, {
      props: {
        isInValid: false,
        isShowYamlInPage: false,
        pipelineGroups: [
          {
            index: 1,
            title: "Step 1",
            description: "",
            isValid: true,
            options: [
              {
                value: "test-value",
                name: "Test Field",
                type: "string",
                guiType: "input",
                reference: "meta.guiEnv.GUI_TEST"
              }
            ]
          }
        ],
        ...props
      },
      global: {
        stubs: {
          Button: { template: '<button :disabled="$attrs.disabled" @click="$emit(\'click\')"><slot /></button>', inheritAttrs: true },
          Dialog: { template: '<div v-if="$attrs.visible" class="dialog"><slot /><slot name="footer" /></div>', inheritAttrs: true },
          InputText: { template: '<input />', inheritAttrs: true },
          InputNumber: { template: '<input />', inheritAttrs: true },
          Password: { template: '<input />', inheritAttrs: true },
          ToggleSwitch: { template: '<input />', inheritAttrs: true },
          Checkbox: { template: '<input />', inheritAttrs: true },
          RadioButton: { template: '<input />', inheritAttrs: true },
          Select: { template: '<select />', inheritAttrs: true },
          AutoComplete: { template: '<input />', inheritAttrs: true },
          Stepper: { template: '<div><slot /></div>' },
          StepList: { template: '<div><slot /></div>' },
          StepPanels: { template: '<div><slot /></div>' },
          Step: { template: '<div><slot /></div>' },
          StepPanel: { template: '<div><slot /></div>' },
          MarkdownView: { template: '<div />' },
          RunConfirmChanges: { template: '<div class="run-confirm-changes-stub" />' }
        }
      }
    });
  };

  it("should render pipeline options", () => {
    const wrapper = mountComponent();
    expect(wrapper.find(".pipeline-options").exists()).toBe(true);
  });

  it("should render Run button", () => {
    const wrapper = mountComponent();
    const buttons = wrapper.findAll("button");
    const runBtn = buttons.find((b) => b.text().includes("Run"));
    expect(runBtn).toBeDefined();
  });

  it("should show confirmation dialog when Run is clicked", async () => {
    const wrapper = mountComponent();
    const buttons = wrapper.findAll("button");
    const runBtn = buttons.find((b) => b.text() === "Run");
    await runBtn?.trigger("click");
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".dialog").exists()).toBe(true);
    expect(wrapper.text()).toContain("Are you sure you want to run this pipeline");
  });

  it("should render RunConfirmChanges component in confirmation dialog", async () => {
    const wrapper = mountComponent();
    const buttons = wrapper.findAll("button");
    const runBtn = buttons.find((b) => b.text() === "Run");
    await runBtn?.trigger("click");
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".run-confirm-changes-stub").exists()).toBe(true);
  });

  it("should close dialog and call deployPipeline when confirm Run is clicked", async () => {
    const utils = (await import("../utils")).default;
    const wrapper = mountComponent();

    // Open dialog
    const buttons = wrapper.findAll("button");
    const runBtn = buttons.find((b) => b.text() === "Run");
    await runBtn?.trigger("click");
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".dialog").exists()).toBe(true);

    // Click confirm Run in the dialog footer
    const dialogButtons = wrapper.find(".dialog").findAll("button");
    const confirmBtn = dialogButtons.find((b) => b.text().includes("Run"));
    await confirmBtn?.trigger("click");
    await wrapper.vm.$nextTick();

    expect(utils.deployPipeline).toHaveBeenCalled();
    expect(wrapper.find(".dialog").exists()).toBe(false);
  });

  it("should close dialog without deploying when Cancel is clicked", async () => {
    const utils = (await import("../utils")).default;
    const wrapper = mountComponent();

    // Open dialog
    const buttons = wrapper.findAll("button");
    const runBtn = buttons.find((b) => b.text() === "Run");
    await runBtn?.trigger("click");
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".dialog").exists()).toBe(true);

    // Click Cancel
    const dialogButtons = wrapper.find(".dialog").findAll("button");
    const cancelBtn = dialogButtons.find((b) => b.text() === "Cancel");
    await cancelBtn?.trigger("click");
    await wrapper.vm.$nextTick();

    expect(utils.deployPipeline).not.toHaveBeenCalled();
    expect(wrapper.find(".dialog").exists()).toBe(false);
  });

  it("should compute yaml changes with store data when Run is clicked", async () => {
    const store = useMainStore();
    store.setOriginalRecipeContent({ meta: { guiEnv: { GUI_TEST: "old" } } } as any);
    store.setYamlEditorContent({ meta: { guiEnv: { GUI_TEST: "new" } } } as any);

    const wrapper = mountComponent();
    const buttons = wrapper.findAll("button");
    const runBtn = buttons.find((b) => b.text() === "Run");
    await runBtn?.trigger("click");
    await wrapper.vm.$nextTick();

    // Dialog should be open with changes computed
    expect(wrapper.find(".dialog").exists()).toBe(true);
    expect(wrapper.find(".run-confirm-changes-stub").exists()).toBe(true);
  });

  // Covers Finding 1: isDependentField / render must not throw when
  // originalOptionsContent is the store default ({}), i.e. no recipe loaded yet.
  it("should render without throwing when originalOptionsContent is the default {} object", () => {
    const store = useMainStore();
    // The store default is an empty plain object, NOT an array. isDependentField must
    // tolerate this shape (Object.values({}) -> []) without throwing.
    expect(store.originalOptionsContent).toEqual({});
    expect(() => mountComponent()).not.toThrow();
  });
});

describe("pipelinesOptions – dependent field toggle/reset", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // A ToggleSwitch stub that actually emits update:modelValue so the component's
  // onInputChange handler (which drives the dependent-field toggling) is invoked.
  const emittingStubs = {
    Button: { template: '<button :disabled="$attrs.disabled" @click="$emit(\'click\')"><slot /></button>', inheritAttrs: true },
    Dialog: { template: '<div v-if="$attrs.visible" class="dialog"><slot /><slot name="footer" /></div>', inheritAttrs: true },
    InputText: {
      props: ["modelValue"],
      emits: ["update:modelValue"],
      template: '<input class="stub-input-text" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />'
    },
    InputNumber: { template: "<input />", inheritAttrs: true },
    Password: { template: "<input />", inheritAttrs: true },
    ToggleSwitch: {
      props: ["modelValue"],
      emits: ["update:modelValue"],
      template: '<input type="checkbox" class="stub-toggle" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />'
    },
    Checkbox: { template: "<input />", inheritAttrs: true },
    RadioButton: { template: "<input />", inheritAttrs: true },
    Select: { template: "<select />", inheritAttrs: true },
    AutoComplete: { template: "<input />", inheritAttrs: true },
    Stepper: { template: "<div><slot /></div>" },
    StepList: { template: "<div><slot /></div>" },
    StepPanels: { template: "<div><slot /></div>" },
    Step: { template: "<div><slot /></div>" },
    StepPanel: { template: "<div><slot /></div>" },
    MarkdownView: { template: "<div />" },
    RunConfirmChanges: { template: '<div class="run-confirm-changes-stub" />' }
  };

  // Source field is a boolean checkbox that controls a dependent string field.
  const buildOptions = (controlKey: "disableOtherFieldsWhenSet" | "enableOtherFieldsWhenSet") => [
    {
      value: false,
      name: "Source Toggle",
      type: "boolean",
      guiType: "checkbox",
      reference: "meta.guiEnv.GUI_SOURCE",
      [controlKey]: ["meta.guiEnv.GUI_DEPENDENT"]
    },
    {
      value: "default-from-recipe",
      name: "Dependent Field",
      type: "string",
      guiType: "input",
      reference: "meta.guiEnv.GUI_DEPENDENT"
    }
  ];

  const DEPENDENT_REF = "meta.guiEnv.GUI_DEPENDENT";

  const mountWithOptions = (options: any[]) => {
    const store = useMainStore();
    // Populate the store via the SAME path production uses (PipelineView.vue calls
    // store.setOriginalOptionsContent(pipelineOptions)). That goes through
    // resetObjectAndAssign(), which Object.assign()s the array onto the initial {}.
    // The result is an array-LIKE plain object with numeric keys ({ "0": opt, "1": opt }),
    // NOT a true Array — Array.isArray(store.originalOptionsContent) is false at runtime.
    // toggleFields() mutates the dependent option held by the STORE (resolved via _.find),
    // which is a deep clone, separate from the option objects passed to pipelineGroups.
    store.setOriginalOptionsContent(options as any);
    store.setOriginalRecipeContent({
      meta: { guiEnv: { GUI_SOURCE: false, GUI_DEPENDENT: "default-from-recipe" } }
    } as any);

    const wrapper = mount(pipelinesOptions, {
      props: {
        isInValid: false,
        isShowYamlInPage: false,
        pipelineGroups: [
          {
            index: 1,
            title: "Step 1",
            description: "",
            isValid: true,
            options
          }
        ]
      },
      global: { stubs: emittingStubs }
    });
    return { wrapper, store, options };
  };

  // Resolve the dependent option as the component does: from the store's array-like object.
  const storeDependent = (store: ReturnType<typeof useMainStore>) =>
    _.find(store.originalOptionsContent, { reference: DEPENDENT_REF }) as any;

  it("treats the store value as an array-like object (not a true Array) after a recipe loads", () => {
    const { store } = mountWithOptions(buildOptions("disableOtherFieldsWhenSet"));
    // Document the real runtime shape: array-like object, Array.isArray === false.
    expect(Array.isArray(store.originalOptionsContent)).toBe(false);
    expect(typeof store.originalOptionsContent).toBe("object");
    expect(Object.keys(store.originalOptionsContent)).toEqual(["0", "1"]);
  });

  it("applies the indent-fieldset class to dependent fields after a recipe loads", () => {
    // This proves isDependentField() returns true for the real populated store shape,
    // i.e. the Array.isArray guard would have wrongly disabled this feature.
    const { wrapper } = mountWithOptions(buildOptions("disableOtherFieldsWhenSet"));
    const dependentFieldset = wrapper.find('fieldset[data-reference="' + DEPENDENT_REF + '"]');
    expect(dependentFieldset.exists()).toBe(true);
    expect(dependentFieldset.classes()).toContain("indent-fieldset");

    // The controlling source field itself is not a dependent field -> no indent.
    const sourceFieldset = wrapper.find('fieldset[data-reference="meta.guiEnv.GUI_SOURCE"]');
    expect(sourceFieldset.exists()).toBe(true);
    expect(sourceFieldset.classes()).not.toContain("indent-fieldset");
  });

  it("resets the dependent field to its type inactive value when the controlling field disables it", async () => {
    const { wrapper, store } = mountWithOptions(buildOptions("disableOtherFieldsWhenSet"));
    const dependent = storeDependent(store);
    expect(dependent.value).toBe("default-from-recipe");

    // Activate the source toggle -> isFieldActive(source) is true -> dependent gets disabled.
    const toggle = wrapper.find(".stub-toggle");
    await toggle.setValue(true);
    // onInputChange schedules the toggle work inside nextTick.
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    // For a string type, the inactive value is "".
    expect(dependent.value).toBe("");
  });

  it("restores the dependent field to its recipe default when the controlling field re-enables it", async () => {
    const { wrapper, store } = mountWithOptions(buildOptions("enableOtherFieldsWhenSet"));
    const dependent = storeDependent(store);
    // Start dependent at a non-default value to prove it is restored from the recipe.
    dependent.value = "edited-by-user";

    // Activate the source toggle -> isFieldActive(source) is true ->
    // enableOtherFieldsWhenSet calls toggleFields(..., disable = !active = false)
    // which restores the dependent value from originalRecipeContent via formatDataType.
    const toggle = wrapper.find(".stub-toggle");
    await toggle.setValue(true);
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    expect(dependent.value).toBe("default-from-recipe");
  });

  it("disables (resets) the dependent field when an enable-controlling field becomes inactive", async () => {
    const { wrapper, store } = mountWithOptions(buildOptions("enableOtherFieldsWhenSet"));
    const dependent = storeDependent(store);
    const toggle = wrapper.find(".stub-toggle");

    // First activate the source so the dependent is enabled and holds the recipe default.
    await toggle.setValue(true);
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();
    expect(dependent.value).toBe("default-from-recipe");

    // Now deactivate the source toggle -> isFieldActive(source) is false ->
    // enableOtherFieldsWhenSet calls toggleFields(..., disable = !active = true)
    // which resets the dependent to its type inactive value ("").
    await toggle.setValue(false);
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    expect(dependent.value).toBe("");
  });

  it("resets a non-lowercase typed dependent field ('Boolean') to false on disable", async () => {
    // getFieldInactiveValue() must match types case-insensitively, like formatDataType().
    // With a case-sensitive switch, type "Boolean" would fall through to "" instead of false.
    const store = useMainStore();
    const options = [
      {
        value: false,
        name: "Source Toggle",
        type: "boolean",
        guiType: "checkbox",
        reference: "meta.guiEnv.GUI_SOURCE",
        disableOtherFieldsWhenSet: [DEPENDENT_REF]
      },
      {
        value: true,
        name: "Dependent Boolean Field",
        type: "Boolean", // intentionally non-lowercase
        guiType: "checkbox",
        reference: DEPENDENT_REF
      }
    ];
    store.setOriginalOptionsContent(options as any);
    store.setOriginalRecipeContent({
      meta: { guiEnv: { GUI_SOURCE: false, GUI_DEPENDENT: true } }
    } as any);

    const wrapper = mount(pipelinesOptions, {
      props: {
        isInValid: false,
        isShowYamlInPage: false,
        pipelineGroups: [{ index: 1, title: "Step 1", description: "", isValid: true, options }]
      },
      global: { stubs: emittingStubs }
    });

    const dependent = storeDependent(store);
    expect(dependent.value).toBe(true);

    // Activate the source -> dependent gets disabled -> reset to its type inactive value.
    // The source is the first toggle; find it explicitly by its data-reference fieldset.
    const sourceToggle = wrapper.find('fieldset[data-reference="meta.guiEnv.GUI_SOURCE"] .stub-toggle');
    await sourceToggle.setValue(true);
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    // For a "Boolean" type, the inactive value must be false (not "").
    expect(dependent.value).toBe(false);
  });

  // Last value each reference handed to the store, i.e. what PipelineView writes into the YAML.
  const recordStoreWrites = (store: ReturnType<typeof useMainStore>) => {
    const written: Record<string, unknown> = {};
    store.$onAction(({ name, args }) => {
      if (name === "setPipelineOptionField") {
        const opt = args[0] as PIPELINE_OPTION;
        written[opt.reference] = opt.value;
      }
    });
    return written;
  };

  it("does not drop a manual edit of another field made while a toggle write is pending", async () => {
    const OTHER_REF = "meta.guiEnv.GUI_OTHER";
    const options = [
      ...buildOptions("disableOtherFieldsWhenSet"),
      { value: "", name: "Other Field", type: "string", guiType: "input", reference: OTHER_REF }
    ];
    const { wrapper, store } = mountWithOptions(options);
    const written = recordStoreWrites(store);

    // The source disables (resets) the dependent; 250 ms later the user types in another field.
    await wrapper.find('fieldset[data-reference="meta.guiEnv.GUI_SOURCE"] .stub-toggle').setValue(true);
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();
    vi.advanceTimersByTime(250);
    await wrapper.find('fieldset[data-reference="' + OTHER_REF + '"] .stub-input-text').setValue("typed");
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();
    vi.advanceTimersByTime(2000);

    expect(written["meta.guiEnv.GUI_SOURCE"]).toBe(true);
    expect(written[DEPENDENT_REF]).toBe("");
    expect(written[OTHER_REF]).toBe("typed");
  });

  describe("followOtherFieldsWhenChanged", () => {
    const SOURCE_REF = "meta.guiEnv.GUI_FOLLOW_SOURCE";
    const TARGET_REF = "meta.guiEnv.GUI_FOLLOW_TARGET";
    const CONTROLLER_REF = "meta.guiEnv.GUI_FOLLOW_CONTROLLER";

    const sourceOption = (value: boolean, follow: string[] = [TARGET_REF]) => ({
      value,
      name: "Follow Source",
      type: "boolean",
      guiType: "checkbox",
      reference: SOURCE_REF,
      followOtherFieldsWhenChanged: follow
    });
    const targetOption = (value: boolean) => ({
      value,
      name: "Follow Target",
      type: "boolean",
      guiType: "checkbox",
      reference: TARGET_REF
    });
    const controllerOption = (value: boolean) => ({
      value,
      name: "Follow Controller",
      type: "boolean",
      guiType: "checkbox",
      reference: CONTROLLER_REF,
      enableOtherFieldsWhenSet: [TARGET_REF]
    });

    // Mount with one or more groups. The store holds a deep clone of every option, like
    // PipelineView.vue does (setOriginalOptionsContent of all options across all groups).
    const mountGroups = (groups: PIPELINE_OPTION[][], recipe: Record<string, unknown>) => {
      const store = useMainStore();
      store.setOriginalOptionsContent(_.cloneDeep(groups.flat()));
      store.setOriginalRecipeContent({ meta: { guiEnv: recipe } });
      const wrapper = mount(pipelinesOptions, {
        props: {
          isInValid: false,
          isShowYamlInPage: false,
          pipelineGroups: groups.map((options, i) => ({
            index: i + 1,
            title: "Step " + (i + 1),
            description: "",
            isValid: true,
            options
          }))
        },
        global: { stubs: emittingStubs }
      });
      return { wrapper, store };
    };

    const storeOption = (store: ReturnType<typeof useMainStore>, reference: string) =>
      _.find(store.originalOptionsContent, { reference }) as PIPELINE_OPTION;

    const toggleOf = (wrapper: ReturnType<typeof mount>, reference: string) =>
      wrapper.find('fieldset[data-reference="' + reference + '"] .stub-toggle');

    const userSets = async (wrapper: ReturnType<typeof mount>, reference: string, value: boolean) => {
      await toggleOf(wrapper, reference).setValue(value);
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();
    };

    it("sets the target to true when the user checks the source", async () => {
      const { wrapper, store } = mountGroups([[sourceOption(false), targetOption(false)]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_TARGET: false
      });

      await userSets(wrapper, SOURCE_REF, true);

      expect(storeOption(store, TARGET_REF).value).toBe(true);
      // The target change goes through the same debounced emit as the enable/disable toggles.
      vi.advanceTimersByTime(1000);
      expect(store.changedPipelineOptionField.reference).toBe(TARGET_REF);
      expect(store.changedPipelineOptionField.value).toBe(true);
    });

    it("sets the target to false when the user unchecks the source", async () => {
      const { wrapper, store } = mountGroups([[sourceOption(true), targetOption(true)]], {
        GUI_FOLLOW_SOURCE: true,
        GUI_FOLLOW_TARGET: true
      });

      await userSets(wrapper, SOURCE_REF, false);

      expect(storeOption(store, TARGET_REF).value).toBe(false);
    });

    it("keeps a value the user then sets on the target", async () => {
      const { wrapper, store } = mountGroups([[sourceOption(false), targetOption(false)]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_TARGET: false
      });

      await userSets(wrapper, SOURCE_REF, true);
      vi.advanceTimersByTime(1000);
      expect(store.changedPipelineOptionField.value).toBe(true);
      // In the app PipelineView writes the emitted value to the YAML and the target renders
      // checked; mirror that on the stub checkbox so the user's uncheck is a real change.
      (toggleOf(wrapper, TARGET_REF).element as HTMLInputElement).checked = true;

      // The user unchecks the target on its own: that is the last change, nothing re-follows.
      await userSets(wrapper, TARGET_REF, false);
      vi.advanceTimersByTime(2000);
      expect(store.changedPipelineOptionField.reference).toBe(TARGET_REF);
      expect(store.changedPipelineOptionField.value).toBe(false);
    });

    it("does not touch the target on initial load or a programmatic (YAML) change", async () => {
      const options = [sourceOption(true), targetOption(false)];
      const { wrapper, store } = mountGroups([options], { GUI_FOLLOW_SOURCE: true, GUI_FOLLOW_TARGET: false });
      await wrapper.vm.$nextTick();
      expect(storeOption(store, TARGET_REF).value).toBe(false);

      // A YAML edit / pasted config updates the option values in place (onYamlEditorChange);
      // the deep pipelineGroups watcher then re-runs the step init, which must not follow.
      options[0].value = false;
      await wrapper.vm.$nextTick();
      options[0].value = true;
      await wrapper.vm.$nextTick();
      vi.advanceTimersByTime(2000);

      expect(storeOption(store, TARGET_REF).value).toBe(false);
      expect(store.changedPipelineOptionField.reference).not.toBe(TARGET_REF);
    });

    it("ignores a non-boolean target", async () => {
      const stringTarget = { value: "keep-me", name: "String Target", type: "string", guiType: "input", reference: TARGET_REF };
      const { wrapper, store } = mountGroups([[sourceOption(false), stringTarget]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_TARGET: "keep-me"
      });

      await userSets(wrapper, SOURCE_REF, true);
      vi.advanceTimersByTime(2000);

      expect(storeOption(store, TARGET_REF).value).toBe("keep-me");
      expect(store.changedPipelineOptionField.reference).not.toBe(TARGET_REF);
    });

    it("follows into a target that lives in another group", async () => {
      const { wrapper, store } = mountGroups([[sourceOption(false)], [targetOption(false)]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_TARGET: false
      });

      await userSets(wrapper, SOURCE_REF, true);
      vi.advanceTimersByTime(1000);

      expect(storeOption(store, TARGET_REF).value).toBe(true);
      expect(store.changedPipelineOptionField.reference).toBe(TARGET_REF);
      expect(store.changedPipelineOptionField.value).toBe(true);
    });

    it("skips a target that a controlling field currently holds disabled", async () => {
      const { wrapper, store } = mountGroups([[sourceOption(false)], [controllerOption(false), targetOption(false)]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_CONTROLLER: false,
        GUI_FOLLOW_TARGET: false
      });
      store.setYamlEditorContent({
        meta: { guiEnv: { GUI_FOLLOW_SOURCE: false, GUI_FOLLOW_CONTROLLER: false, GUI_FOLLOW_TARGET: false } }
      });

      await userSets(wrapper, SOURCE_REF, true);
      vi.advanceTimersByTime(1000);

      expect(storeOption(store, TARGET_REF).value).toBe(false);
      expect(store.changedPipelineOptionField.reference).not.toBe(TARGET_REF);
    });

    it("restores a re-enabled target from its follow source instead of the recipe default", async () => {
      const { wrapper, store } = mountGroups([[sourceOption(true)], [controllerOption(false), targetOption(false)]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_CONTROLLER: false,
        GUI_FOLLOW_TARGET: false
      });
      // The source is checked in the live form; the recipe default of the target is false.
      store.setYamlEditorContent({
        meta: { guiEnv: { GUI_FOLLOW_SOURCE: true, GUI_FOLLOW_CONTROLLER: false, GUI_FOLLOW_TARGET: false } }
      });

      await userSets(wrapper, CONTROLLER_REF, true);

      expect(storeOption(store, TARGET_REF).value).toBe(true);
    });

    it("keeps the source's last value when the user unchecks it before the follow write lands", async () => {
      const { wrapper, store } = mountGroups([[sourceOption(false), targetOption(false)]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_TARGET: false
      });
      const written = recordStoreWrites(store);

      await userSets(wrapper, SOURCE_REF, true);
      vi.advanceTimersByTime(250);
      await userSets(wrapper, SOURCE_REF, false);
      vi.advanceTimersByTime(2000);

      // The form shows the source unchecked, so the YAML must say false for both fields.
      expect(written[SOURCE_REF]).toBe(false);
      expect(written[TARGET_REF]).toBe(false);
    });

    it("keeps a manual uncheck of the target made before the follow write lands", async () => {
      const { wrapper, store } = mountGroups([[sourceOption(false), targetOption(false)]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_TARGET: false
      });
      const written = recordStoreWrites(store);

      await userSets(wrapper, SOURCE_REF, true);
      vi.advanceTimersByTime(100);
      // The target already shows checked (it followed); the user unchecks it by hand.
      (toggleOf(wrapper, TARGET_REF).element as HTMLInputElement).checked = true;
      await userSets(wrapper, TARGET_REF, false);
      vi.advanceTimersByTime(2000);

      expect(written[SOURCE_REF]).toBe(true);
      expect(written[TARGET_REF]).toBe(false);
    });

    it("keeps isEditingYaml true while any field is pending and false once all have landed", async () => {
      const OTHER_REF = "meta.guiEnv.GUI_FOLLOW_OTHER";
      const other = { value: "", name: "Other Field", type: "string", guiType: "input", reference: OTHER_REF };
      const { wrapper, store } = mountGroups([[sourceOption(false), targetOption(false), other]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_TARGET: false,
        GUI_FOLLOW_OTHER: ""
      });
      const written = recordStoreWrites(store);

      await userSets(wrapper, SOURCE_REF, true);
      expect(store.isEditingYaml).toBe(true);
      vi.advanceTimersByTime(100);
      await wrapper.find('fieldset[data-reference="' + OTHER_REF + '"] .stub-input-text').setValue("typed");
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();

      // At 210 ms the source and the target have landed, the other field (typed at 100 ms) has not.
      vi.advanceTimersByTime(110);
      expect(written[SOURCE_REF]).toBe(true);
      expect(written[TARGET_REF]).toBe(true);
      expect(written[OTHER_REF]).toBeUndefined();
      expect(store.isEditingYaml).toBe(true);

      // At 310 ms everything has landed.
      vi.advanceTimersByTime(100);
      expect(written[OTHER_REF]).toBe("typed");
      expect(store.isEditingYaml).toBe(false);
    });

    // The YAML lags the form by the 200 ms debounce, so follow / disable must be judged by the
    // values the form holds right now. In these tests the YAML never catches up (no PipelineView).
    describe("judged by the form's current values, not the lagging YAML", () => {
      const recipe = { GUI_FOLLOW_SOURCE: false, GUI_FOLLOW_CONTROLLER: true, GUI_FOLLOW_TARGET: true };

      it("skips the target when the user unchecked its controller just before checking the source", async () => {
        const { wrapper, store } = mountGroups([[sourceOption(false)], [controllerOption(true), targetOption(true)]], recipe);
        store.setYamlEditorContent({ meta: { guiEnv: { ...recipe } } });
        const written = recordStoreWrites(store);

        await userSets(wrapper, CONTROLLER_REF, false);
        vi.advanceTimersByTime(100);
        await userSets(wrapper, SOURCE_REF, true);
        vi.advanceTimersByTime(2000);

        // The target's fieldset is disabled, so it must keep the inactive value.
        expect(written[CONTROLLER_REF]).toBe(false);
        expect(written[TARGET_REF]).toBe(false);
      });

      it("follows into the target when the user checked its controller just before the source", async () => {
        const start = { GUI_FOLLOW_SOURCE: false, GUI_FOLLOW_CONTROLLER: false, GUI_FOLLOW_TARGET: false };
        const { wrapper, store } = mountGroups([[sourceOption(false)], [controllerOption(false), targetOption(false)]], start);
        store.setYamlEditorContent({ meta: { guiEnv: { ...start } } });
        const written = recordStoreWrites(store);

        await userSets(wrapper, CONTROLLER_REF, true);
        vi.advanceTimersByTime(100);
        await userSets(wrapper, SOURCE_REF, true);
        vi.advanceTimersByTime(2000);

        expect(written[TARGET_REF]).toBe(true);
      });

      it("restores a re-enabled target from a source the user checked just before", async () => {
        const start = { GUI_FOLLOW_SOURCE: false, GUI_FOLLOW_CONTROLLER: false, GUI_FOLLOW_TARGET: false };
        const { wrapper, store } = mountGroups([[sourceOption(false)], [controllerOption(false), targetOption(false)]], start);
        store.setYamlEditorContent({ meta: { guiEnv: { ...start } } });
        const written = recordStoreWrites(store);

        // The source is checked while the controller holds the target disabled (no follow),
        // then the controller re-enables the target before the source reached the YAML.
        await userSets(wrapper, SOURCE_REF, true);
        vi.advanceTimersByTime(100);
        await userSets(wrapper, CONTROLLER_REF, true);
        vi.advanceTimersByTime(2000);

        expect(written[TARGET_REF]).toBe(true);
      });
    });

    it("treats a source declared with a non-lowercase type ('Boolean') as a boolean", async () => {
      const source = { ...sourceOption(false), type: "Boolean" };
      const { wrapper, store } = mountGroups([[source, targetOption(false)]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_TARGET: false
      });
      const written = recordStoreWrites(store);

      await userSets(wrapper, SOURCE_REF, true);
      vi.advanceTimersByTime(1000);

      expect(written[TARGET_REF]).toBe(true);
    });

    it("clears its pending writes and isEditingYaml when it unmounts mid-debounce", async () => {
      const { wrapper, store } = mountGroups([[sourceOption(false), targetOption(false)]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_TARGET: false
      });

      await userSets(wrapper, SOURCE_REF, true);
      expect(store.isEditingYaml).toBe(true);
      wrapper.unmount();

      // The cancelled writes never land, so nothing may keep Run / Copy disabled on the next page.
      expect(store.isEditingYaml).toBe(false);
      expect(store.pendingOptionValues).toEqual({});
    });

    it("leaves isEditingYaml alone on unmount when it set nothing pending", () => {
      const { wrapper, store } = mountGroups([[sourceOption(false), targetOption(false)]], {
        GUI_FOLLOW_SOURCE: false,
        GUI_FOLLOW_TARGET: false
      });
      // e.g. the YAML editor's own debounce is running.
      store.setIsEditingYaml(true);
      wrapper.unmount();

      expect(store.isEditingYaml).toBe(true);
    });
  });
});
