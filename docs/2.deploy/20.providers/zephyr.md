# Zephyr Cloud

> Deploy Nitro apps to [Zephyr Cloud](https://zephyr-cloud.io).

**Preset:** `zephyr`

:read-more{title="Zephyr Cloud Docs" to="https://docs.zephyr-cloud.io"}

For most Zephyr-specific topics such as BYOC, cloud integrations, environments, and CI/CD authentication, refer to the [Zephyr Cloud docs](https://docs.zephyr-cloud.io).

::note
Zephyr is a little different from most Nitro deployment providers. Instead of targeting a single hosting vendor directly, Zephyr acts as a deployment control plane on top of either Zephyr-managed infrastructure or your own cloud integrations.
::

## BYOC model

Zephyr supports a BYOC (Bring Your Own Cloud) model. In Zephyr's architecture, the control plane stays managed by Zephyr, while the data plane (workers and storage) runs in your cloud accounts.

See the [Zephyr BYOC docs](https://docs.zephyr-cloud.io/features/byoc) for the current list of supported providers.

::important
Nitro server deployments currently work only on Zephyr's default (managed) Cloudflare integration. See the [Zephyr Nitro docs](https://docs.zephyr-cloud.io/meta-frameworks/nitro) for the current availability.
::

## Deploy with Nitro CLI

Use Nitro's deploy command to build and upload your app to Zephyr in one step:

```bash
npx nitro deploy --preset zephyr
```

Nitro will upload the generated output using `zephyr-agent`. If `zephyr-agent` is missing, Nitro will prompt to install it locally. In CI, add it to your dependencies (or enable [`deps.install`](/config/build#deps)).

## Deploy during build

For Zephyr, the recommended workflow is to deploy during `nitro build` and treat the build as the primary deployment step.

If your CI pipeline already runs `nitro build`, enable deployment during the build step:

```ts [nitro.config.ts]
import { defineConfig } from "nitro";

export default defineConfig({
  preset: "zephyr",
  zephyr: {
    deployOnBuild: true,
  },
});
```

Then your normal build command is enough:

:pm-run{script="build"}

After the build finishes, Nitro uploads the generated output to Zephyr, deploys it to the edge, and prints the deployment URL:

```txt
◐ Building [Nitro] (preset: zephyr, compatibility: YYYY-MM-DD)
...
ZEPHYR   Uploaded local snapshot in 110ms
ZEPHYR   Deployed to Zephyr's edge in 700ms.
ZEPHYR
ZEPHYR   https://my-app.zephyrcloud.app
```

## CI authentication

Zephyr requires a token for non-interactive deployments. Create an organization-scoped [CI token](https://docs.zephyr-cloud.io/features/ci-tokens) in Zephyr Cloud (**Settings → Tokens → CI Tokens**), store it as a secret named `ZEPHYR_CI_TOKEN` in your CI provider and expose it as the `ZE_CI_TOKEN` environment variable. The example below uses it together with `zephyr.deployOnBuild`.

```yaml [.github/workflows/deploy.yml]
name: Deploy with Zephyr

on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    env:
      ZE_CI_TOKEN: ${{ secrets.ZEPHYR_CI_TOKEN }}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: "24"
      - run: npm ci
      - run: npm run build
```

CI tokens are supported on GitHub Actions, GitLab CI/CD and EAS Build. On GitHub and GitLab, deployments are attributed to the person who triggered the pipeline, who needs a [linked Git provider account](https://docs.zephyr-cloud.io/features/git-providers). Bot runs (such as Renovate) are authorized by the person who created the CI token, who must be an active member of your Zephyr organization. On EAS Build, deployments are attributed to the author or committer email of the commit, which must also belong to an active member.

::note
Personal tokens (`ZE_SECRET_TOKEN`) and server tokens (`ZE_SERVER_TOKEN`) still work, but Zephyr plans to deprecate them for deployments. `ZE_SECRET_TOKEN` takes precedence over `ZE_CI_TOKEN`, so remove it when [migrating to CI tokens](https://docs.zephyr-cloud.io/migrations/ci-token-migration).
::

## Options

### `zephyr.deployOnBuild`

Deploy to Zephyr during `nitro build` when using the `zephyr` preset.

- Default: `false`
