# Amp Guard

The [canonical effort spec](https://ampcode.com/artifacts/amp-guard-effort-spec-642f79ec-8fe9-472f-afe1-43d7a54bf43b) is the contract; only the user/owner changes its normative requirements after effort start. Agents may add clearly labeled deviation records in that same spec (observed/proposed departure, evidence/impact, owner disposition), without amending requirements, granting authority, waiving delivery conditions or self-approving departures. Ongoing status, findings and evidence belong in the separate [progress artifact](https://ampcode.com/artifacts/amp-guard-progress-c32b7661-2733-46d7-b2fa-99fa250e20fd), maintained by the coordinator. A spec's initial starting snapshot is not ongoing progress.

Implementation and persistent architecture/security reviewers resolve findings, fixes and exact-source re-review directly. The coordinator receives checkpoints, dispositions and genuine scope/authority decisions, not their debugging exchanges or duplicate verification work.

This is the inactive development checkout on Workbook. Personal installation, activation, publication, and model-driven qualification require separate approval.

## Development

Requires Bun 1.3.13. On Workbook it is available at `/nix/store/dkb7p5s3riiz0fhji49hir4n629cnzk8-bun-1.3.13/bin/bun`; use that absolute executable if Bun is not on PATH. There is no Node/npm or system-install requirement.

- `bun install --frozen-lockfile` installs pinned development-only TypeScript/Bun types; the plugin has no third-party runtime dependencies.
- `bun test` runs deterministic public checkpoint/hook tests with temporary real SQLite and a fake native API. No inference, worker launch, activation or external message is performed.
- Save the installed contract with `amp plugins show-docs > .amp/in/plugin-api.d.ts` before `bun run typecheck`. The checker handles its Markdown preamble and prints its digest; it does not substitute current web documentation for the installed contract. Ensure `/.amp/in/` is locally excluded before writing there.
- `amp plugins exec ./amp-guard session.start --data '{"thread":{"id":"T-00000000-0000-0000-0000-000000000099"}}'` checks inactive registration/unbound event handling without a model. It is not an installed-thread lifecycle/Jev qualification.

## Inactive package

`amp-guard/index.ts` is the directory-plugin entry. It registers the `guard_checkpoint` tool through three bundled skills: `amp-guard:starting-efforts`, `amp-guard:coordinating-efforts`, and `amp-guard:implementing-efforts`. `personal-guidance-proposal.md` is a draft only. Neither location is automatically discovered in this checkout; do not copy them into discovery paths or load them into a working thread without activation approval.

The checkpoint tool's discriminated schema documents operations. Begin with `status`, then bind in the coordinator, assign separate implementation/architecture/security threads, record design/source review dispositions from the reviewer threads, and update reported progress/source identities. A changed series persists a security-review-due checkpoint even during implementation; only the assigned security reviewer's accepted current-identity disposition clears it, and a later current changes-requested verdict reopens it regardless of phase. Successors use coordinator `handoff` with a continuity-evidence reference; it does not create/archive threads or transfer files. An exact completed coordinator-transfer retry returns a read-only successor receipt without restoring the former owner's role. The skills describe the role workflow without replacing the canonical effort spec.

## Bookkeeping and limits

State is SQLite `amp-guard.sqlite` under the native plugin cache directory, with transactions and schema-version checks (current development schema 2). Existing supported stores are validated before initialization/mutation; incomplete schemas or missing accounting are preserved/unavailable, never repaired into fresh credit. Unsupported earlier development schemas are also preserved/unavailable; no activated installation or production migration exists. Reports and reviewer dispositions remain reported facts; hook observations do not prove code correctness or certify acceptance. Status-only artifact changes retain unchanged grounding and original review provenance. Material grounding/approach/source/series changes invalidate applicable reviews and delivery evidence. An identical hold report preserves completed independent adjudication; changed content/identity requires reconciliation.

Automatic corrective/routing messages share an effort-wide rolling limit of two per 30 minutes; uncertain dispatches count. Triage attempts are independently capped at four per effort/window. A missing store cannot distinguish first use from loss, so initialization atomically persists a one-time 30-minute observation-only cooldown; bind/restart never slides it. Status shows available budget/next eligibility. A backward clock grants no early credit. No timers audit or wake threads; a decision-call wait timeout does not cancel the underlying native request.

Safeguard notices, exact echoes and simple acknowledgments are excluded from recursive audits, including after budget expiry. Substantive new worker evidence during a corrective turn can use remaining shared capacity to route a persistent issue. Routed feedback inherits the original feedback deadline, so staggered charge expiry cannot restart that corrective cycle. Cancellation and disputed-action holds remain in force.

Triage reads at most 20 recent native transcript messages for bounded prior/current method comparison; a missing current-message boundary is explicitly unavailable, not proof of no repetition. Selected prior/current prose is capped at 6,000 characters each. Recognized credentials cause entire selected prose blocks to be omitted; selected prose is only in-memory classifier input, never persistent evidence or cross-thread correction text. Detection and acknowledgment recognition are best-effort, not promises of complete secret removal or perfect semantic classification. Keep selected grounding and evidence references non-secret.

Uncertain sends are never replayed. `reconcile` reads at most 20 recent messages per pending target and confirms only an exact outbound user-message envelope. Bounded absence/quoted markers do not prove non-delivery. Unresolved effects remain visible and suppress recreation of the same origin/category; unrelated work continues. Confirmed old outbox/audit history is bounded; unresolved effects are retained (at 100 unresolved effects, automatic dispatch pauses rather than deleting them).

Corrupt/incompatible state is preserved and reported unavailable, with automatic effects disabled rather than silently overwriting diagnostics. Routine work remains governed by its existing authority. Restore intact accounting where possible; if the cache must be recreated after preserving diagnostics, use the ordinary bind/assign/checkpoint workflow to restore associations/review reports, with the same conservative cooldown. Review and uncertain-delivery evidence must not be fabricated from cache loss.

Local tests, inactive CLI checks, installed-host/Jev qualification, activation and publication are distinct delivery states. Readiness reports never grant authority for external actions. Later qualification requires the separate approved plan; none is implied by this README.
