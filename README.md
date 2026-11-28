# Amp Guard

Amp Guard is an experimental [Amp](https://ampcode.com) plugin for coordinated, multi-thread development. It combines persistent effort checkpoints, independent review records, and bounded corrective feedback to help agents stay grounded in the work the owner agreed to.

It is intended for efforts with a coordinator, an implementer, and separate architecture and security reviewers—not small standalone tasks.

## What it does

- **Keeps an effort grounded.** Records the selected contract, approach, source identity and commit series alongside reported progress and evidence.
- **Tracks independent reviews.** Associates review dispositions with their assigned reviewers and the version they reviewed. Source or series changes invalidate applicable readiness evidence.
- **Checks delivery boundaries.** Explicit checks reject missing design review before implementation and missing current reviews or acceptance evidence before readiness, independently of model feedback and its budget.
- **Looks for drift.** Uses bounded native model triage to flag possible repeated work without new evidence, unsupported requirements or completion claims, coordinator duplication, and unjustified stops. Feedback can return to the worker or route to the coordinator.
- **Preserves authority boundaries.** Readiness and feedback do not authorize publication, activation, or other external actions. Holds and cancellation remain separate from local progress.

Amp Guard does not prove code correctness, replace reviewers, or enforce every action an agent can take. Its checkpoints contain reported facts, and its semantic feedback can be wrong.

## How it fits together

The directory plugin in [`amp-guard/`](amp-guard/) provides the `guard_checkpoint` tool, native lifecycle hooks, and local SQLite bookkeeping. Three bundled skills guide the participants:

| Skill | Purpose |
| --- | --- |
| [`starting-efforts`](amp-guard/skills/starting-efforts/SKILL.md) | Establish or reuse the effort spec and bind its coordinator. |
| [`coordinating-efforts`](amp-guard/skills/coordinating-efforts/SKILL.md) | Assign roles, manage dependencies, and consolidate delivery checkpoints. |
| [`implementing-efforts`](amp-guard/skills/implementing-efforts/SKILL.md) | Keep implementation, verification, and direct reviewer exchanges with their owners. |

When loaded, these skills are named `amp-guard:starting-efforts`, `amp-guard:coordinating-efforts`, and `amp-guard:implementing-efforts`.

A typical effort starts with an owner-controlled spec and a separate progress record. The coordinator binds the effort and assigns participants; reviewers record their own dispositions. The implementer checks the design boundary, develops and verifies the change, resolves findings directly with reviewers, then reports the completed readiness gate to the coordinator. A changed source or commit series requires applicable review to be current again.

Automatic feedback is deliberately limited: at most two corrective or routing messages per effort in a rolling 30-minute window, with a separate triage cap and an initial observation-only cooldown. Missing readiness alone does not automatically wake an agent that is waiting. See the [operations reference](docs/operations.md) for exact limits, persistence, and uncertain-delivery handling.

## Explore the project

This repository is an **inactive development package**, not an installed plugin. Cloning it or installing development dependencies does not expose its tool or skills to Amp. No personal guidance is applied; [`personal-guidance-proposal.md`](personal-guidance-proposal.md) is only a draft. Activation is a separate, explicit step and is not part of this development quick start.

With [Bun](https://bun.sh) 1.3.13 available:

```sh
bun install --frozen-lockfile
bun test
```

These deterministic tests use temporary SQLite stores and a fake native API. They do not run model inference, start workers, or activate the plugin. The plugin has no third-party runtime dependencies.

For installed-Amp API typechecking and an inactive CLI smoke check, follow [CONTRIBUTING.md](CONTRIBUTING.md). The [operations reference](docs/operations.md) describes the checkpoint workflow after an approved activation; the [Amp plugin documentation](https://ampcode.com/docs/plugin-api) describes the host extension system.

## Status and limitations

**Experimental; product qualification is incomplete.** The implementation has deterministic test coverage and exact-source architecture/security review. A bounded native qualification run exercised fixture repair, role-owned reviews, readiness checks, cancellation, completed reruns, and reload continuity. Its temporary activation has been removed.

Useful native semantic correction, continuation after an unjustified stop, persistent-worker routing, actual crash/outage recovery, and accepted-send/lost-ack recovery remain unproven. A false-positive completion nudge was observed. These results do not establish reliability or savings.

Hooks provide partial coverage; checks can be skipped, classification and secret filtering are best-effort, transcript reads are bounded, and no intervention runs while the host is down. Uncertain sends are not blindly replayed. See [bookkeeping and limits](docs/operations.md#bookkeeping-and-limits) before evaluating the plugin.

## License

[MIT](LICENSE).
