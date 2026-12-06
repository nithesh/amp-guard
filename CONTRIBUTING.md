# Contributing to Amp Guard

Start with the [README](README.md) for the product overview and [operations reference](docs/operations.md) for checkpoint and recovery behavior. The source directory is intentionally outside Amp's discovery paths. Development does not authorize personal installation, activation, publication, or model-driven qualification.

## Development setup

Requires Bun 1.3.13. There is no Node/npm or system-install requirement. On the original Workbook development machine, Bun is available at `/nix/store/dkb7p5s3riiz0fhji49hir4n629cnzk8-bun-1.3.13/bin/bun`; use that absolute executable if Bun is not on PATH.

- `bun install --frozen-lockfile` installs pinned development-only TypeScript/Bun types; the plugin has no third-party runtime dependencies.
- `bun test` runs deterministic public checkpoint/hook tests with temporary real SQLite and a fake native API. No inference, worker launch, activation or external message is performed.
- Before saving local evidence, ensure `/.amp/in/` is in the repository-local exclude file reported by `git rev-parse --git-path info/exclude`, preserving existing rules. Create `.amp/in/` if needed. Save the installed contract with `amp plugins show-docs > .amp/in/plugin-api.d.ts`, then run `bun run typecheck`. The checker handles the Markdown preamble and prints the contract digest; it does not substitute current web documentation for the installed contract.
- The inactive registration/unbound-event smoke check below runs without a model. Use a disposable native cache even for an unbound thread: `amp plugins exec` otherwise uses the regular plugin cache and can migrate retained state. It is not installed-thread lifecycle/Jev qualification.

```sh
(
  set -eu
  cache="$(mktemp -d)"
  trap 'rm -rf "$cache"' EXIT
  XDG_CACHE_HOME="$cache" amp plugins exec ./amp-guard session.start \
    --data '{"thread":{"id":"T-00000000-0000-0000-0000-000000000099"}}'
  test -f "$cache/amp/plugin-cache/amp-guard/amp-guard.sqlite"
)
```

This cache location and override are verified on the pinned Workbook Linux CLI. Keep the override on every smoke invocation; a changed client/platform needs isolation checked before using retained state. Temporary state is removed after the check; the ordinary retained cache is not reset, downgraded or used as a test fixture.

Local tests, inactive CLI checks, installed-host/model qualification, activation and publication are distinct delivery states. Do not infer behavioral qualification from passing deterministic tests.

## Coordinating changes to this repository

The original development effort's [canonical spec](https://ampcode.com/artifacts/amp-guard-effort-spec-642f79ec-8fe9-472f-afe1-43d7a54bf43b) and [progress record](https://ampcode.com/artifacts/amp-guard-progress-c32b7661-2733-46d7-b2fa-99fa250e20fd) provide its contract and implementation history. These Amp artifacts may require access; they are development records, not prerequisites for understanding the public package.

The canonical effort spec is the contract; only the user/owner changes its normative requirements after effort start. Agents may add clearly labeled deviation records in that same spec (observed/proposed departure, evidence/impact, owner disposition), without amending requirements, granting authority, waiving delivery conditions or self-approving departures. Ongoing status, findings and evidence belong in the separate progress artifact, maintained by the coordinator. A spec's initial starting snapshot is not ongoing progress.

Implementation and persistent architecture/security reviewers resolve findings, fixes and exact-source re-review directly. The coordinator receives checkpoints, dispositions and genuine scope/authority decisions, not their debugging exchanges or duplicate verification work.

The bundled skills own the product's role workflow. Keep contributor documentation about developing this repository separate from those skills, and preserve the distinction between implementation evidence and qualification results when reporting changes.
