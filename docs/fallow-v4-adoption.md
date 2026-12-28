# Fallow v4 advisory migration

MatMetrics uses two pinned Fallow versions for separate checks. `npm run fallow:audit` and `npm run fallow:staged` invoke Fallow 4.0.1 with `.fallowrc.v4.json`. `npm run health:coverage` invokes the `fallow-legacy` alias at 3.59.1 with the existing `.fallowrc.json` and the existing `coverage/coverage-final.json` input. The health command, threshold, coverage generation, exclusions, and configured health policy stay on that v3 path because v4 parity has not been established.

The v4 config was generated from the existing config with `fallow migrate v4 --preserve-v3-defaults` and reviewed before use. It keeps the existing `maxCognitive: 15` policy and the prior dead-code and duplication file sets. The locked 4.0.1 migration preview leaves `deprecated-export-in-use` unset under `--preserve-v3-defaults`; it explains that `off` is optional when the rule is never selected. The config leaves it unset so the v4 warning remains visible.

The advisory accepts only Fallow 4.0.1 protocol 1/schema 1 reports. It checks exact full base and head commits, uniquely resolves Fallow's abbreviated report head, verifies all summary and analysis counts, and requires the complexity, vital-signs, and CSS sections. Malformed reports, skipped gates, a skipped base snapshot, or degraded diagnostics make the audit unverified. Reports disclose architecture boundaries, rule-pack policy, and type-aware analysis when those checks are not configured or enabled.

The workflow audits pull requests and pushes to `main`. Pull requests use the event's base and source SHAs; main pushes use the event's before and after SHAs. Both require one unique merge base and a checkout that matches the event head. The artifact retains the raw Fallow JSON, diagnostics, comparison context, and bounded validated summary for seven days.

## Reviewed migration references

- [Budokon #313](https://github.com/CyanAutomation/budokon/pull/313) informed strict v4 report validation, exact commit identity checks, skipped-base handling, and unique merge-base resolution.
- [Somaris #187](https://github.com/CyanAutomation/somaris/pull/187) and [Soyuz #199](https://github.com/CyanAutomation/soyuz/pull/199) informed schema-aware reporting, null-safe diagnostics checks, and explicit PR context validation.
- [Rusty Fossil #113](https://github.com/CyanAutomation/rusty-fossil/pull/113) informed retaining real v3 health evidence while the changed-code advisory moves to v4.

MatPort and MatMetrics pilot defaults and live aliases are outside this workflow and remain untouched.
