---
name: fallow
description: Analyze JavaScript and TypeScript code health, dead code, duplication, complexity, architecture, or cleanup with Fallow.
license: MIT
metadata:
  author: Bart Waardenburg
  version: 1.0.0
  homepage: https://docs.fallow.tools
---

# Fallow

Use Fallow when asked to inspect JavaScript or TypeScript code health, dead code, duplication, complexity, architecture boundaries, or cleanup opportunities. It is a static analysis tool, not a type checker or proof that a security candidate is exploitable.

## Use the repository version

MatMetrics pins Fallow 4.0.1 for changed-code advisory audits and keeps a `fallow-legacy` alias pinned to 3.59.1 for its coverage health policy. Use `npm run fallow:audit` or `npm run fallow:staged` for changed-code work; those scripts invoke the explicit root package path and `.fallowrc.v4.json`. Use `npm run health:coverage` for the existing coverage health check; it invokes `node node_modules/fallow-legacy/bin/fallow --coverage coverage/coverage-final.json` with `.fallowrc.json`.

For CI changed-code reports, use the actual comparison commits and request JSON output. The reporter accepts only Fallow 4.0.1 protocol 1/schema 1, verifies the complete report and count relationships, and fails closed on invalid SHAs, malformed or degraded data, skipped gates, or a skipped base snapshot. It discloses analyses that are not configured rather than presenting them as measured. Read [docs/fallow-v4-adoption.md](../../../docs/fallow-v4-adoption.md) before changing either config or the legacy coverage path.

## Handle results and exit codes

- Exit 0 means no error-severity findings; exit 1 means findings were reported; exit 2 means a runtime, invocation, or configuration error.
- Preserve the exit status. Do not append || true to every command: that hides configuration and runtime failures. If a script needs to continue after exit 1, capture and branch on the status explicitly while still failing on exit 2.
- --changed-since scopes analysis; it does not report the entire project. Use a full audit when the user asks for a repository-wide view.
- Fallow’s security output is a set of candidates for verification, not a validated security finding.

## Fixes

When cleanup is requested, inspect a preview with fallow fix --dry-run. Review its actions and skips, then apply with fallow fix --yes in a non-interactive environment. Report any skipped low-confidence changes and verify the resulting diff. Do not apply fixes as an unrequested side effect of an audit.

## MatMetrics context

- Fallow analyzes JavaScript and TypeScript; it does not analyze Go. Use npm run go:test for the Go test suite and inspect Go packages directly for Go-specific quality work.
- CI runs repository checks in [ci.yml](../../workflows/ci.yml). Use the commands and configuration in this checkout rather than copied CI snippets from external examples.
- The project depends on Fallow in [package.json](../../../package.json).

## References

Read only the reference needed for the task:

- [CLI reference](references/cli-reference.md) for historical flag and output examples; verify them against the installed version.
- [Gotchas](references/gotchas.md) for false positives, fix behavior, and analysis limits.
- [Workflow patterns](references/patterns.md) for CI, migration, and audit recipes.

These references can be version-specific. Check the installed Fallow help and version when details disagree with the repository dependency.
