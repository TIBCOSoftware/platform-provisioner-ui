## YAML format description

The Platform Provisioner local menu configuration is defined in https://github.com/TIBCOSoftware/platform-provisioner/tree/main/charts/provisioner-config-local.
Please clone the `platform-provisioner` repo and navigate to the `charts/provisioner-config-local` directory.

### Config top menu items: menuContent.yaml
#### 1. Define the menu items in the top navigation bar.

* Real data: `charts/provisioner-config-local/config/menuContent.yaml`

-  [X]  Support for unlimited level menus. `items:`
-  [X]  Support for menu label. `label: "Prepare"`
-  [X]  Support for internal link menu. `url: "/status"`
-  [X]  Support for external link menu. `url: "https://www.cloud.com"`
-  [X]  Support for Opens the link in a new tab. `target: "_blank"`
-  [X]  Support for a menu config file. `config: pp-prepare.yaml`
-  [X]  Support for an icon menu from `Primevue Icons` and `Bootstrap Icons`.
    - `icon: 'pi pi-cog'`, see the list in https://primevue.org/icons/#list
    - `icon: 'bi bi-airplane'`, see the list in https://icons.getbootstrap.com/ (from `3.1.0`)
-  [X]  Support for disabled menu. `disabled: true`
-  [X]  Support for separator menu. `separator: true`
-  [X]  Support for menu item with same `url` path but different config file. `/pipelines/helm-install?title=customTitle` (`title` will be the title of pipeline page)

The format is as follows:

```yaml
menuConfig:
  - label: "Prepare"  # menu label
    to: "/prepare"    # menu link
    config: pp-prepare.yaml    # page config file
  - label: "Level 1"
    items:  # if you need submenu, add items
      - label: "Level 2 link"       # level 2 label
        to: "/pipelines/cic2-multi-cluster-deletion"
        config: pp-cic2-multi-cluster-deletion.yaml
      - label: "Level 2 sub menu"   # level 2 sub menu label
        items:
          - label: "Status"         # level 3 sub menu label
            to: "/status"
            icon: 'pi pi-cog'       # see the primevue icon list in https://primevue.org/icons/#list
            disabled: true          # disable the menu item
          - label: "Scale Up"
            to: "/pipelines/cic2-scaleup"
            icon: 'bi bi-airplane'       # see the bootstrap icon list in https://icons.getbootstrap.com/
            config: pp-cic2-scaleup.yaml
          - label: "Standard EKS"
            to: "/pipelines/helm-install?title=customTitle1" # same to a path but different config file, title1 will be the pipeline page title (Low priority)
            config: pp-deploy-dp-eks.yaml          # if defined pipelineName, it will override the above-defined title (High priority)
          - label: "Standard AKS"
            to: "/pipelines/helm-install?title=customTitle2" # same to a path but different config file, title2 will be the pipeline page title (Low priority)
            config: pp-deploy-dp-aks.yaml          # if defined pipelineName, it will override the above-defined title (High priority)
          - separator: true         # Defines the item as a separator.
          - label: "www.cloud.com"
            url: "https://www.cloud.com"  # External link to navigate when item is clicked.
            target: "_blank"        # Opens the link in a new tab.
```

#### 2. Define the helm chart config urls.

-  [X]  Support for config helm chart urls. `chartConfig:`
     -  Helm repo index.yaml `url` support for: GitHub url, or GitHub raw content url.

The format is as follows:

```yaml
chartConfig:
  chartUrls:
    # Helm repo index.yaml file url format support for:
    # GitHub url, or GitHub raw content url.
    - url: "https://github.com/TIBCOSoftware/tp-helm-charts/blob/gh-pages/index.yaml"
      description: "TIBCO Helm Charts"
    - url: "https://github.com/tibco/tp-helm-charts/blob/gh-pages/index.yaml"
      description: "TIBCO Internal Helm Charts"
```

![top-menus.png](images/top-menus.png)

### Config pipeline input options: pp-*.yaml

This file is used to define the additional input options of the pipeline.

* Real data: `charts/provisioner-config-local/config/pp-*.yaml`
* Mock data: `provisioner-webui/server/data/pp-*.yaml`

-  [X]  Support for `unreleasedFeature` option property from `3.3.0`.
      ```yaml
      - name: "GCP Region"
        type: string
        guiType: input
        reference: "meta.guiEnv.GUI_GCP_REGION"
        unreleasedFeature: true
      ```
   * Note: When `unreleasedFeature: true` is set on an option, the field is hidden only when the pod environment variable `ENABLE_UNRELEASED_FEATURE=true` is configured. Without the environment variable, the UI behaves normally and all fields are visible.
   * Use case: Mark fields that are still under development so they can be hidden in production while remaining visible in development/staging environments.

-  [X]  Support for `autocomplete` guiType from `3.1.6`.
      ```yaml
      - name: "AutoComplete platform-base version"
        dataSourceUrl: "/cic2-ws/v1/helm-chart-version?chartName=platform-base"
        type: string
        guiType: autocomplete
        required: true
        reference: "meta.autoComplete.platformBase"
        description: "The AutoComplete platform-base version dropdown list"
        enableOtherFieldsWhenSet: ["meta.autoComplete.platform-bootstrap"]
      ```
   ![option-autocomplete.png](images/option-autocomplete.png)
* Note: `dataSourceUrl` is required for `autocomplete` guiType.
* Note: `dataSourceUrl` API must return an array of string, example:
  ```json
  [
    "1.0.0",
    "1.1.0",
    "1.2.0",
    "2.0.0"
  ]
  ```
-  [X]  Support for a checkbox that sets other checkboxes (`followOtherFieldsWhenChanged`).
      ```yaml
      - name: "Install tibco-cp-mcp-hub"
        type: boolean
        guiType: checkbox
        reference: "meta.guiEnv.GUI_CP_INSTALL_PLATFORM_MCP_HUB"
        followOtherFieldsWhenChanged: ["meta.guiEnv.GUI_TP_AGENT_ORCHESTRATOR_INSTALL"]
      ```
  * Note: `followOtherFieldsWhenChanged` is an array of other field references. When the user changes this field, each listed field is set to this field's new value: checked sets it to `true`, unchecked sets it to `false`. The user can still change a listed field afterwards.
  * Note: it only runs on user input. Loading a recipe, switching steps, editing the YAML or pasting a saved config do not change the listed fields.
  * Note: only `boolean` target fields are set; a listed field of any other type is ignored. A listed field that is currently disabled by another field's `enableOtherFieldsWhenSet` / `disableOtherFieldsWhenSet` is not changed either.
  * Note: when `enableOtherFieldsWhenSet` re-enables a field that is listed in some field's `followOtherFieldsWhenChanged`, the field is restored from that source field's current value instead of the recipe default.
  * Note: list a field in the `followOtherFieldsWhenChanged` of one source only. With several sources, each user change of a source still sets it, but the restore above uses the first source in menu order.
  * Note: the listed fields may be in another group (step). They are not indented, because they are not enabled or disabled by this field. Do not list a field here that this field also enables or disables.

-  [X]  Support for field mutual exclusion(will enable other fields if current field is set) from `3.1.5`.
  * Note: `enableOtherFieldsWhenSet` is support for any field type, it means when current filed is set, will enable other defined disabled fields.
  * Note: `enableOtherFieldsWhenSet` is an array, the value is other filed reference, example: `["installation.tibco.bw5ce", "installation.tibco.others"]`.

-  [X]  Support for field mutual exclusion(will disable other fields if current field is set) from `3.1.2`.
  * Note: `disableOtherFieldsWhenSet` is support for any field type, it means when current filed is set, will disable other defined fields.
  * Note: `disableOtherFieldsWhenSet` is an array, the value is other filed reference, example: `["meta.fileContent", "networking.vpcs[1].cidrs"]`.
-  [X]  Support for file upload and base64 encode file content from `3.1.1`.
  * Note: default `accept` is empty, allow any file. accept value see the [HTML attribute: accept](https://developer.mozilla.org/en-US/docs/Web/HTML/Attributes/accept)
  * Note: default `fileSize` is 100, the unit is KB.
  * ![<input type="file">](images/option-file.png)
-  [X]  Support for group option fields from `3.1.0`.
      ```yaml
      groups:
        - title: "Step 1: Deploy Control Plane"
          index: 1
          description: |
            Step 1 description
        - title: "Step 2: Deploy Data Plane"
          index: 2
          description: "Step 2 description"
        - title: "Step 3: Deploy Data Plane"
          index: 3
          description: "Step 3 description"
      options:
        - name: "pipeline field 1"
          groupIndex: 1
        - name: "pipeline field 2"
          groupIndex: 2
        - name: "pipeline field 3"
          groupIndex: 3
        - name: "pipeline field others"
          # If an item does not have a groupIndex, it will appear in a group named others.
      ```
   ![Group options](images/group-options.png)
-  [X]  Support for define the title of the field. `name: "Field name"`
-  [X]  Support for different types of input fields. `guiType: input | checkbox | multiselect | radio | dropdown | textarea`
-  [X]  Support for different types of value. `type: string | number | boolean | array`
-  [X]  Support for input to be password. `guiType:input, type: password`
-  [X]  Support for string/array default value.
-  [X]  Support for reference to the JSON path. `reference: "networking.vpcs[1].identifier"`
-  [X]  Support for a test reference path. See the `Test reference path` button in the pipeline page.
-  [X]  Support for using a custom recipe to override the default value.
     ```yaml
     recipe: |
       version: 2.0.0
     ```
-  [X]  Support for required attribute. `required: true`
-  [X]  Support for rich text editor for textarea field. `lang: "yaml"`
    * Note: default `lang` is `yaml`, see the [lang list](https://github.com/ajaxorg/ace/blob/v1.32.6/src/ext/modelist.js#L55)
    * Note: the value of the `lang` is the lowercase key of the `supportedModes` in the above link.
    * Example: `SH: ["sh|bash|^.bashrc"],`, the value of the `lang` is `sh`.

-  [X]  Support for field description, and description support for standard HTML tag only, for security reason, the HTML will be formatted by [DOMPurify](https://www.npmjs.com/package/dompurify).

    ```
    description: "This is a description of the field. <a href='https://www.cloud.com' target='_blank'>Cloud</a>"
    ```
-  [X]  Support for pipeline description, and description support for [markdown-it](https://github.com/markdown-it/markdown-it) only, see [example](images/description-markdown.png).

    ```
    description: |
      ### Markdown

      * Markdown is a lightweight markup language with plain-text-formatting syntax, created in 2004 by John Gruber with Aaron Swartz.
      * Markdown is often used to format readme files, for writing messages in online discussion forums, and to create rich text using a plain text editor.
      ```

| guiType                             | Code                                                                                                                                                                                                                                                                                                                                                                        | Example                                                           |
|:------------------------------------|:----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|:------------------------------------------------------------------|
| input(required)                     | <pre>- name: "Installation Owner"<br/>  type: string<br>  guiType: input<br/>  required: true<br/>  reference: "meta.installationOwner"</pre>                                                                                                                                                                                                                               | ![input-string-required](images/option-input-string-required.png) |
| input(password)                     | <pre>- name: "Installation Owner"<br/>  type: password<br>  guiType: input<br/>  required: false<br/>  reference: "meta.installationOwner"</pre>                                                                                                                                                                                                                            | ![input-string-password](images/option-input-string-password.png) |
| input(description)                  | <pre style="width: 400px;width: 400px; white-space: pre-wrap; word-wrap: break-word; overflow-wrap: break-word;">- name: "Installation Owner"<br/>  type: string<br>  guiType: input<br/>  description: "This is a description. &lt;a href='#'&gt;Cloud&lt;/a&gt;"<br/>  reference: "meta.installationOwner"</pre>                                                          | ![input-string](images/option-input-string.png)                   |
| checkbox                            | <pre>- name: "Is connect cic1"<br/>  type: boolean<br>  guiType: checkbox<br/>  reference: "installation.tibco.connectCic1"</pre>                                                                                                                                                                                                                                           | ![checkbox](images/option-checkbox.png)                           |
| checkbox<br/>(disable other fields) | <pre>- name: "Is connect cic1"<br/>  type: boolean<br>  guiType: checkbox<br/>  reference: "installation.tibco.connectCic1"<br/>  disableOtherFieldsWhenSet: ["meta.fileContent", "networking.vpcs[1].cidrs"]</pre>                                                                                                                                                         | ![checkbox](images/option-disable-other-fields-when-set.png)      |
| checkbox<br/>(enable other fields)  | <pre>- name: "Deploy and Provision BWCE"<br/>  type: boolean<br/>  guiType: checkbox<br/>  reference: "installation.tibco.bwce"<br/>  enableOtherFieldsWhenSet: ["installation.tibco.bw5ce", "installation.tibco.others"]</pre>                                                                                                                                             | ![checkbox](images/option-enable-other-fields-when-set.png)       |
| checkbox<br/>(set other checkboxes) | <pre>- name: "Install tibco-cp-mcp-hub"<br/>  type: boolean<br/>  guiType: checkbox<br/>  reference: "meta.guiEnv.GUI_CP_INSTALL_PLATFORM_MCP_HUB"<br/>  followOtherFieldsWhenChanged: ["meta.guiEnv.GUI_TP_AGENT_ORCHESTRATOR_INSTALL"]</pre>                                                                                                                             | (no screenshot)                                                   |
| textarea                            | <pre>- name: "Description<br/>  cic-gatekeeper:\n    enabled: false"<br/>  type: string<br>  guiType: textarea<br/>  lang: yaml<br/>  reference: "helmCharts[0].values.content"</pre>                                                                                                                                                                                       | ![textarea](images/option-textarea.png)                           |
| multiselect                         | <pre>- name: "Multiselect<br/>  labels:<br/>    - "10.195.0.0/16"<br/>    - "10.195.0.0/17"<br/>  values:<br/>    - "10.195.0.0/16"<br/>    - "10.195.0.0/17"<br/>  type: array<br/>  guiType: multiselect<br/>  reference: "networking.vpcs[1].cidrs"</pre>                                                                                                                | ![multiselect](images/option-multiselect.png)                     |
| radio                               | <pre>- name: "Radio<br/>  labels:<br/>    - "Install"<br/>    - "Upgrade"<br/>  values:<br/>    - "install"<br/>    - "upgrade"<br/>  type: string<br/>  guiType: radio<br/>  reference: "networking.vpcs[1].cidrs"</pre>                                                                                                                                                   | ![radio](images/option-radio.png)                                 |
| dropdown                            | <pre>- name: "Flag timeout"<br/>  type: string<br/>  guiType: dropdown<br/>  required: true<br/>  labels:<br/>    - "30 minutes"<br/>    - "1 hours"<br/>    - "2 hours"<br/>    - "4 hours"<br/>  values:<br/>    - "30m"<br/>    - "1h"<br/>    - "2h"<br/>    - "4h"<br/>  reference: "helmCharts[0].flags.timeout"<br/>  description: "flags timeout description"</pre> | ![radio](images/option-dropdown.png)                              |
| autocomplete                        | <pre>- name: "AutoComplete"<br/>  dataSourceUrl: "/cic2-ws/v1/helm-chart-version?chartName=platform-base"<br/>  type: string<br/>  guiType: autocomplete<br/>  reference: "meta.autoComplete.platformBase"<br/>  description: "autocomplete description"</pre>                                                                                                              | ![radio](images/option-autocomplete.png)                          |
| file                                | <pre>- name: "File upload"<br/>  type: string<br/>  guiType: file<br/>  required: true<br/>  description: "Select file to upload"<br/>  accept: ".zip,.tar,.gz"<br/>  fileSize: 100<br/>  reference: "meta.fileContent"</pre>                                                                                                                                               | ![file](images/option-file.png)                                   |

The format is as follows:

```yaml
pipelineName: "Title of the pipeline"   # The title of the pipeline
description: |                          # The description of the pipeline, support for Markdown
  This pipeline will be used for TIBCO Control Plane SaaS deployment. (None CIC2)
  This pipeline will deploy latest version of Control Plane. The recipe is located at [link](https://github.com/tibco/cicinfra-devops/blob/main/recipes/cp-platform-dev/ControlPlane/environments/cp-recipes/pp-deploy-cp-core-all-charts.yaml)
  The pipeline will deploy the following components:
  * platform-bootstrap
  * platform-base
options:
  - name: "Field name"              # The name of the field
    type: string                    # The type of the field value. Support for: string | number | boolean
    guiType: input                  # The type of the input field. Support for: input | checkbox
    reference: "meta.installationOwner"  # reference to the JSON path, the value will be the default value
  - name: "clusters[0].nodeGroups[0].initialCount"
    type: number
    guiType: input
    reference: "clusters[0].nodeGroups[0].initialCount"
  - name: "Is connect cic1"
    type: boolean
    guiType: checkbox
    reference: "installation.tibco.connectCic1"
    disableOtherFieldsWhenSet: ["meta.fileContent", "networking.vpcs[1].cidrs"]
  - name: "Networking vpcs identifier"
    type: string
    guiType: input
    reference: "networking.vpcs[1].identifier"
  - name: "networking.vpcs[1].cidrs"
    labels:
      - "10.195.0.0/16"
      - "10.195.0.0/17"
      - "10.195.0.0/18"
      - "10.195.0.0/19"
      - "10.195.0.0/20"
      - "10.195.0.0/21"
    values:
      - "10.195.0.0/16"
      - "10.195.0.0/17"
      - "10.195.0.0/18"
      - "10.195.0.0/19"
      - "10.195.0.0/20"
      - "10.195.0.0/21"
    type: array
    guiType: multiselect
    reference: "networking.vpcs[1].cidrs"
  - name: "Deployment Action"
    type: string
    guiType: radio
    labels:
      - "Install"
      - "Upgrade"
      - "Uninstall"
      - "Delete"
      - "Add"
      - "Update"
    values:
      - "install"
      - "upgrade"
      - "uninstall"
      - "delete"
      - "add"
      - "update"
    reference: "meta.deploymentAction"
  - name: "Flag timeout"
    type: string
    guiType: dropdown
    required: true
    labels:
      - "30 minutes"
      - "1 hours"
      - "2 hours"
      - "4 hours"
    values:
      - "30m"
      - "1h"
      - "2h"
      - "4h"
    reference: "helmCharts[0].flags.timeout"
    description: "flags timeout description"
  - name: "File upload"
    type: string
    required: true
    description: "Select file to upload"
    accept: ".zip,.tar,.gz"
    fileSize: 100
    guiType: file
    reference: "meta.fileContent"
  - name: "helmCharts[0].values.content"
    type: string
    guiType: textarea
    reference: "helmCharts[0].values.content"
  - name: "Deploy and Provision BWCE"
    type: boolean
    required: true
    description: "Deploy and Provision BWCE"
    guiType: checkbox
    reference: "installation.tibco.bwce"
    enableOtherFieldsWhenSet: ["installation.tibco.bw5ce", "installation.tibco.others"]
  - name: "Deploy and Provision BW5CE"
    type: boolean
    description: "Deploy and Provision BW5CE"
    guiType: checkbox
    reference: "installation.tibco.bw5ce"
  - name: "Deploy and Provision others"
    type: boolean
    description: "Deploy and Provision others"
    guiType: checkbox
    reference: "installation.tibco.others"
  - name: "AutoComplete platform-base version"
    dataSourceUrl: "/cic2-ws/v1/helm-chart-version?chartName=platform-base"
    type: string
    guiType: autocomplete
    required: true
    reference: "meta.autoComplete.platformBase"
    description: "The AutoComplete platform-base version dropdown list"
    enableOtherFieldsWhenSet: ["meta.autoComplete.platform-bootstrap"]
```
