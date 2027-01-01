# Dependabot Lockfile Recovery

## Why this check exists

The root lockfile contains Tailwind's optional `@tailwindcss/oxide-wasm32-wasi` package. Its tarball bundles nested packages, including `@emnapi/core` and `@emnapi/wasi-threads`. The lockfile records each bundled package under the WASI package with `inBundle: true`.

Several weekly root npm update PRs produced lockfiles that `npm ci` rejected with `EUSAGE` because those nested records were absent. The CI runs used Node `26.13.1`; `package.json` pins npm `11.6.2`. PRs [#1026](https://github.com/CyanAutomation/matmetrics/pull/1026), [#1047](https://github.com/CyanAutomation/matmetrics/pull/1047), [#1049](https://github.com/CyanAutomation/matmetrics/pull/1049), and [#1051](https://github.com/CyanAutomation/matmetrics/pull/1051) show the repeated lockfile churn. In particular, the Dependabot-generated diffs in #1047 and #1049 removed nested `inBundle` records.

This matches known npm lockfile failures involving bundled dependencies. See [npm/cli #9321](https://github.com/npm/cli/issues/9321) and [npm/cli #9358](https://github.com/npm/cli/issues/9358). The precise Dependabot internals that produced each MatMetrics lockfile were not observable in the PR logs, so this repository guards the lockfile shape and provides a reproducible recovery command.

## Safe recovery on a reviewed Dependabot branch

Use the exact npm version declared by `package.json`. On the branch containing the dependency update, run:

```sh
npm run repair:dependabot-lockfile
```

The command regenerates only `package-lock.json` with `npm install --package-lock-only --ignore-scripts`, checks every `bundleDependencies` entry for a nested `inBundle` record, and runs `npm ci --ignore-scripts`. It refuses a different npm version, refuses changes to `package.json`, and restores the original manifest and lockfile if regeneration or validation fails. Review the resulting lockfile diff and commit it on the same Dependabot branch.

This command is a local recovery path. CI does not run `npm install` and no workflow writes to the repository. A read-only lockfile check runs before each root `npm ci`; the normal CI install and all other gates remain active.

If a future weekly batch has a complete lockfile, the precheck and `npm ci` pass without repair. If the precheck finds missing bundle records, run the recovery command, inspect the diff, and let the ordinary PR checks verify the resulting update.
