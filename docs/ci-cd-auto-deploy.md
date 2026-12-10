# CI/CD: Staging auto-deploy & Production promotion

This document describes how `platform-provisioner-ui` is deployed to the cic2
**staging** and **production** environments, and how the GitOps auto-deploy works.

## TL;DR

- **Staging**: merge to `main` → CI builds an immutable image tag (`master-<sha>`)
  and force-pushes the gitops `staging` branch as (master chart + that tag) →
  ArgoCD auto-syncs. No review.
- **Production**: a controlled manual release — build the floating `:production`
  (and `:latest`) image with `docker-image-ghcr-build-push.yml`, then **Restart**
  `cic2-provisioner-webui` in the production ArgoCD. Not automated on purpose: who may
  update production is to be tightened first (see
  [Production promotion — TODO](#production-promotion--todo)).

| Do this | How |
|---|---|
| Update staging | merge to `main` (automatic), or `make deploy-staging [DEPLOY_BRANCH=<branch>]` → `auto-deploy-staging.yml` |
| Roll staging back | `make rollback-staging RELEASE_TAG=master-<sha>` → `rollback-staging.yml` |
| Update production | manual: `docker-image-ghcr-build-push.yml` with `tagName=production,latest`, then ArgoCD Restart (see the `deploy-argocd` skill) |

## How the environments are wired (3 repos)

```
platform-provisioner-ui (this repo: source + CI)
   │  build → push image  ghcr.io/tibco/platform-provisioner-ui/platform-provisioner-ui:<tag>
   ▼
cicinfra-integration  setup/recipes/{staging,production}/4.provisioner-webgui-*.yaml
   │  (kind: helm-install, run via the helm-install pipeline — README "step 5")
   │  → setup/charts/provisioner-webui/templates/app-webui.yaml generates the
   │    ArgoCD Application `provisioner-{branchName}-webui`
   ▼
cicinfra-cic2-provisioner-webui (gitops repo)   ← ArgoCD continuously watches this
   │  charts/cic2-provisioner-webui
   │  branch master  = chart source of truth (LOCKED, see below)
   │  branch staging = staging deploy branch (CI force-pushes: master + image tag)
   │  TAG production = approved production chart, moved by the gitops repo's
   │                   promote-production-tag.yml (there is NO production branch)
   ▼
ArgoCD provisioner-master-webui (staging) / provisioner-production-webui (prod) → cluster
```

Key point: ArgoCD watches the **gitops repo**, not `cicinfra-integration`. The
image tag is the value `release` in the chart. Historically the Application
hard-coded `release = branchName` (a floating `:master` / `:production` tag), so a
new build with the same tag never produced a Git diff and never auto-deployed —
images went live only by a manual ArgoCD restart.

### Why staging uses a dedicated `staging` branch

The gitops repo's **default branch (`master`) is locked by a repository ruleset**:
`Changes must be made through a pull request` + **2 approvals**, with **no bypass
actors** (verified by a live token test — direct push is rejected with `GH013`,
even for repo admins). The ruleset targets only `~DEFAULT_BRANCH`, so **any other
branch is freely pushable**.

So CI cannot write the image tag to `master`. Instead, staging's ArgoCD app watches
a dedicated unprotected `staging` branch. On each deploy, CI force-pushes `staging`
as **(latest `master` chart + the new image tag)** — staging's chart therefore stays
in sync with `master` automatically, and CI only ever owns the image tag.

## The mechanism: `gitopsManagedTag` + `gitopsBranch`

Two flags were added to the `provisioner-webui` chart (`cicinfra-integration`):

- `webui.gitopsManagedTag` (default `false`): when `true`, the generated Application
  omits `release`, so the gitops repo `values.yaml` owns the image tag.
- `webui.gitopsBranch` (default = `branchName`): which gitops branch ArgoCD watches.
  Staging sets it to `staging`.

The **staging recipe** sets both (`gitopsManagedTag: true`, `gitopsBranch: staging`).
**Production and all other envs are unaffected**: they keep the defaults, so the
production Application pins `release: "production"` (the floating image tag) and
`targetRevision: production`, which resolves to the gitops **tag** `production`.

## Staging — automatic (no review)

Workflow: [`.github/workflows/auto-deploy-staging.yml`](../.github/workflows/auto-deploy-staging.yml)

1. Merge a PR to `main` (path `provisioner-webui/**`) → workflow triggers.
2. Build & push `:master` (compat) + `:master-<sha>` (immutable).
3. Checkout the gitops `master` chart, set `release: master-<sha>`, **force-push** it
   as the `staging` branch.
4. ArgoCD `provisioner-master-webui` (targetRevision=`staging`) auto-syncs → staging
   runs `master-<sha>`.

### Preview a feature branch on staging (before merge)

Run **Auto deploy to staging** manually (`workflow_dispatch`) and set `branchName`
to your branch. It builds `:<branch>-<sha>` and points staging at it.

⚠️ Staging is a **single shared environment** — a branch preview overwrites whatever
`main` last deployed, and two people previewing at once means last-one-wins. When
done, deploy `main` again (or merge your branch).

### Rollback staging

Run [`.github/workflows/rollback-staging.yml`](../.github/workflows/rollback-staging.yml)
with a known-good `targetTag` (e.g. `master-abc1234`). It force-pushes `staging` back
to (master chart + that tag); ArgoCD syncs back. The old image still exists because
tags are immutable.

Find prior tags in the **Auto deploy to staging** run history or the GHCR tag list.

Notes:
- Image rollback = the rollback workflow (above). Chart rollback is a `master`
  concern (revert on master via PR) and flows to staging on the next deploy.
- Don't use the ArgoCD UI "Rollback" button — auto-sync re-applies Git and undoes it.

## One-time setup (prerequisites)

1. **cicinfra-integration** (PR): `gitopsManagedTag` + `gitopsBranch` flags and the
   staging recipe opt-in. Branch `feature/webui-staging-auto-deploy`.
2. **gitops repo**: create the `staging` branch from `master` with `release: "master"`
   (done; unprotected branch, no PR needed).
3. **Re-run the staging recipe once** via the helm-install pipeline
   (`provisioner-staging.cic2.tibcocloud.com/pipelines/helm-install`, README "step 5",
   `setup/recipes/staging/4.provisioner-webgui-staging.yaml`) so the staging
   Application is regenerated with `targetRevision=staging` and no inline `release`.
4. **Create repo secret `GITOPS_PUSH_TOKEN`** in this repo: a token with
   `contents:write` on `tibco/cicinfra-cic2-provisioner-webui`. (Verified it can push
   non-default branches; it does **not** need to push the locked default branch.)

After 1–4, every merge to `main` auto-deploys to staging.

---

## Production promotion — TODO

> Status: **not automated, on purpose.** Production stays a controlled manual release
> until who may update it is tightened (owner decision, PCP-28978).

How production is updated today:

1. Build the floating tags with **Build and push docker image to GHCR**
   (`docker-image-ghcr-build-push.yml`, `tagName=production,latest`, branch `main`,
   `dockerfileName=Dockerfile`).
2. **Restart** `cic2-provisioner-webui` in the production ArgoCD
   (`provisioner-argocd.cic2.tibcocloud.com`) so the pods pull the new `:production`.

The production Application pins `release: "production"` inline and watches the gitops
**tag** `production` (moved by the gitops repo's `promote-production-tag.yml` for chart
changes). There is no gitops `production` branch.

A future gated promotion (re-tag the exact `master-<sha>` staging runs, by digest, no
rebuild) must first settle the permission model. A design reviewed in PCP-28978 found
that a workflow-side gate alone is not enough:

- `GITOPS_PUSH_TOKEN` is a repo secret that any workflow on any branch can read, and it
  can push every gitops branch except `master`; a production deploy branch would need
  a gitops ruleset that only a separate production identity (GitHub App or deploy
  key, kept as a `production` Environment secret) can bypass.
- Any workflow with `packages: write` can write any GHCR tag, including `:production`;
  restricting who can publish production images belongs with that permission work.
- The `production` Environment must exist with required reviewers and deployments
  limited to `main` before any job references it (GitHub otherwise auto-creates it
  without protection).

Out of scope (heavier, only if needed later): per-PR ephemeral preview environments
(dynamic ArgoCD ApplicationSet per PR) instead of a single shared staging.
