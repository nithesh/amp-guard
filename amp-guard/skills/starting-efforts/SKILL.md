---
name: starting-efforts
description: Establishes an Amp Guard effort spec and role binding. Use when starting or resuming a coordinated multi-thread delivery effort, not for a small standalone task.
builtin-tools: [guard_checkpoint]
---

# Starting efforts

Establish one concise grounding artifact, then hand delivery to its coordinator. Reuse a suitable existing effort artifact rather than copying it into the repository. Its URL owns the requirements; local files may point to it.

Before binding, distinguish the product goal from the bounded deliverable this effort owns. An experiment may inform a product decision without delivering the product. Research and option comparison alone do not require a new delivery team. Record the product goal, current deliverable, its purpose and exclusions, and the owner-facing coordination thread in the progress artifact; link completed experiments as evidence rather than presenting them as parallel active projects.

Use the owner's request and available evidence to fill these sections without a questionnaire: outcome; scope/exclusions; settled decisions with provenance; authority; observable delivery conditions; and an optional starting snapshot. Label recommendations as recommendations. Ask only for a decision that changes scope, authority or the user journey. Once established, the spec is the contract threads follow; only the user/owner changes its normative requirements.

Agents may edit that same spec only to add clearly labeled deviation records for departures identified by implementation analysis or native/live testing. Each record distinguishes an observed from a proposed departure, gives evidence and impact, and records the owner's disposition (pending until the owner decides). A deviation record does not amend requirements, grant authority, waive delivery conditions or self-approve a departure. Propose requirement changes to the owner rather than rewriting the contract.

Create or reuse a separate progress artifact for subsequent status, findings, evidence and remaining responsibility, respecting its existing maintainer. Pass both artifact URLs in the coordinator handoff. Replace current progress there rather than appending a diary or updating the spec for routine progress.

Load `amp-guard:coordinating-efforts` in the coordinator. Use `guard_checkpoint` operation `bind` there with the canonical artifact URL, observed `artifactRevision`, concise non-secret `contract` (`outcome`, `scope`, `decisions`, `authority`, `delivery` array), `approach`, `source` and `series` identities. Before code exists, identify the reviewed proposal as source and use an explicit uncommitted-series identifier. Bind enrolls only the invoking coordinator; it neither launches workers nor grants execution authority. Rerunning bind preserves existing progress; read `status` before changing it.

The tool returns a reported grounding fingerprint. Source and review identities are reports tied to evidence, not proof that the plugin inspected the artifact or filesystem. Source should be a tree/manifest digest; series should distinguish restacks even when their tree is unchanged. Record `grounding` only after reading an approved contract update. Existing status-only spec revisions remain compatible and retain the reviewer's original provenance when the selected contract is unchanged; this compatibility is not an instruction to keep status in the spec. Changed contract/approach or source/series requires applicable re-review.

Binding/start normally enables bounded automatic feedback once accounting is eligible; status exposes cooldown/budget rather than asking the owner to refill it. Do not install or activate Amp Guard to complete an ordinary effort. Activation and model-driven qualification have their own existing approval boundaries.
