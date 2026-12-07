import { type Contract, type Effort, type Hold, type Identity, type Role, Store, digest, missing, sameIdentity } from './state'
import { sensitive } from './evidence'
import { randomUUID } from 'node:crypto'

const roles: Role[] = ['implementation', 'architecture', 'security', 'recovery']
const threadPattern = /^T-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function text(value: unknown, field: string, max = 2000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${field} must be nonempty text of at most ${max} characters`)
  if (sensitive(value)) throw new Error(`${field} appears to contain credentials; supply a non-secret identity or evidence reference`)
  return value
}
function list(value: unknown, field: string, max = 30): string[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${field} must be an array of at most ${max} strings`)
  return value.map(v => text(v, field, 500))
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object')
  return value as Record<string, unknown>
}
function exact(input: Record<string, unknown>, keys: string[]): void {
  for (const key of Object.keys(input)) if (!keys.includes(key)) throw new Error(`Unknown field: ${key}`)
}
function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error('artifactRevision must be a positive integer')
  return value as number
}
function contract(value: unknown): Contract {
  const c = object(value)
  exact(c, ['outcome', 'scope', 'decisions', 'authority', 'delivery'])
  const delivery = list(c.delivery, 'delivery')
  if (!delivery.length || new Set(delivery).size !== delivery.length) throw new Error('delivery must contain unique acceptance conditions')
  return { outcome: text(c.outcome, 'outcome'), scope: text(c.scope, 'scope'), decisions: text(c.decisions, 'decisions'), authority: text(c.authority, 'authority'), delivery }
}
function identity(value: unknown): Identity {
  const i = object(value)
  exact(i, ['grounding', 'approach', 'source', 'series'])
  return { grounding: text(i.grounding, 'grounding', 200), approach: text(i.approach, 'approach', 200), source: text(i.source, 'source', 200), series: text(i.series, 'series', 200) }
}

export function status(e: Effort, role: Role) {
  return { provenance: 'Grounding, source, evidence and reviewer dispositions are reported; observed hook facts do not certify correctness.', role, ...e, missing: missing(e), ready: e.phase === 'readiness' && missing(e).length === 0, authorization: 'Readiness grants no publication, activation or live-change authority.' }
}

function handoffReceipt(e: Effort, from: string, to: string) {
  return { operation: 'handoff', disposition: 'completed', from, successor: to, currentCoordinator: e.coordinator, authority: 'Read-only receipt; the former owner has no restored role or mutation authority.' }
}

/** Synchronous, role-scoped checks and reports. Async effects belong to the plugin adapter. */
export function checkpoint(store: Store, caller: string, raw: Record<string, unknown>): unknown {
  return store.transaction(() => {
    const op = text(raw.operation, 'operation', 40)
    const membership = store.member(caller)
    if (op === 'bind') {
      exact(raw, ['operation', 'spec', 'artifactRevision', 'contract', 'approach', 'source', 'series'])
      const url = new URL(text(raw.spec, 'spec', 500))
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.pathname.startsWith('/artifacts/')) throw new Error('spec must be an HTTPS canonical artifact URL without credentials/query/fragment')
      const spec = url.href
      const existing = store.get(spec)
      if (membership || existing) {
        if (membership?.spec === spec && existing?.coordinator === caller) return status(existing, 'coordinator')
        throw new Error('Thread or effort already bound; use its existing coordinator')
      }
      const c = contract(raw.contract)
      const e: Effort = { spec, artifactRevision: revision(raw.artifactRevision), contract: c, identity: { grounding: digest(c), approach: text(raw.approach, 'approach', 200), source: text(raw.source, 'source', 200), series: text(raw.series, 'series', 200) }, coordinator: caller, phase: 'planning', reviews: [], holds: [], evidence: [], acceptance: [] }
      store.save(e)
      store.db.query('INSERT INTO members VALUES (?,?,?)').run(caller, spec, 'coordinator')
      return status(e, 'coordinator')
    }
    if (!membership && op === 'handoff' && raw.from === caller) {
      exact(raw, ['operation', 'from', 'to', 'evidence'])
      const to = text(raw.to, 'to', 50), evidence = text(raw.evidence, 'evidence', 500)
      const completed = store.db.query("SELECT body FROM efforts WHERE EXISTS (SELECT 1 FROM json_each(efforts.body,'$.handoffs') h WHERE json_extract(h.value,'$.from')=? AND json_extract(h.value,'$.to')=? AND json_extract(h.value,'$.evidence')=? AND json_extract(h.value,'$.role')='coordinator')").get(caller, to, evidence) as { body: string } | null
      if (completed) return handoffReceipt(JSON.parse(completed.body), caller, to)
    }
    if (!membership) throw new Error('Unbound thread: load amp-guard:starting-efforts or ask the bound coordinator to assign this thread')
    const e = store.get(membership.spec)!
    const role = membership.role
    if (role === 'recovery' && op !== 'status') throw new Error('Recovery role may only observe and use recovery checkpoints; no project mutation authority')
    const coordinator = () => { if (caller !== e.coordinator) throw new Error('Only the bound coordinator may perform this operation') }
    const worker = () => { if (role !== 'implementation' && role !== 'coordinator') throw new Error('Only implementation or coordinator may report progress') }
    switch (op) {
      case 'status': exact(raw, ['operation']); return status(e, role)
      case 'check': {
        if (role !== 'implementation' && role !== 'coordinator') throw new Error('Only implementation or coordinator may check an effort boundary')
        exact(raw, ['operation', 'boundary'])
        if (raw.boundary !== 'implementing' && raw.boundary !== 'readiness') throw new Error('Invalid boundary: use implementing or readiness')
        const needed = missing({ ...e, phase: raw.boundary }).filter(c => raw.boundary === 'readiness' || c === 'architecture-design')
        if (needed.length) throw new Error(`Blocked ${raw.boundary} checkpoint: ${needed.join(', ')}. Obtain the missing independent dispositions/evidence before crossing this boundary; continue unrelated authorized work. A classifier result cannot waive this gate.`)
        return { ...status(e, role), checked: raw.boundary }
      }
      case 'assign': {
        coordinator(); exact(raw, ['operation', 'thread', 'role'])
        const thread = text(raw.thread, 'thread', 50)
        if (!threadPattern.test(thread) || !roles.includes(raw.role as Role)) throw new Error('Assign a valid thread ID and implementation/architecture/security/recovery role')
        const old = store.member(thread)
        if (old && (old.spec !== e.spec || old.role !== raw.role)) throw new Error('Thread already has a different assignment; preserve active ownership and use a successor thread')
        const sameRole = store.db.query('SELECT thread FROM members WHERE spec=? AND role=?').get(e.spec, raw.role as string) as { thread: string } | null
        if (sameRole && sameRole.thread !== thread) throw new Error('Role already assigned; explicit successor handoff is required')
        store.db.query('INSERT OR IGNORE INTO members VALUES (?,?,?)').run(thread, e.spec, raw.role as string)
        break
      }
      case 'recovery_config': {
        coordinator(); exact(raw, ['operation', 'mode'])
        if (!['direct', 'recovery', 'disabled'].includes(raw.mode as string)) throw new Error('Invalid recovery mode')
        const thread = raw.mode === 'recovery' ? (store.db.query("SELECT thread FROM members WHERE spec=? AND role='recovery'").get(e.spec) as { thread: string } | null)?.thread : undefined
        if (raw.mode === 'recovery' && !thread) throw new Error('Assign one recovery thread before selecting recovery mode')
        if ((e.recovery?.mode ?? 'direct') !== raw.mode || e.recovery?.thread !== thread) e.recovery = { mode: raw.mode as 'direct' | 'recovery' | 'disabled', epoch: randomUUID(), ...(thread ? { thread } : {}) }
        break
      }
      case 'handoff': {
        coordinator(); exact(raw, ['operation', 'from', 'to', 'evidence'])
        const from = text(raw.from, 'from', 50), to = text(raw.to, 'to', 50)
        const evidence = text(raw.evidence, 'evidence', 500)
        const previous = e.handoffs?.find(h => h.from === from && h.to === to && h.evidence === evidence)
        if (previous) break
        const owner = store.member(from)
        if (owner?.spec !== e.spec || !threadPattern.test(to) || store.member(to)) throw new Error('Handoff needs a current owner and an unbound successor thread')
        store.db.query('DELETE FROM members WHERE thread=?').run(from)
        store.db.query('INSERT INTO members VALUES (?,?,?)').run(to, e.spec, owner.role)
        if (owner.role === 'coordinator') e.coordinator = to
        if (owner.role === 'recovery' && e.recovery?.mode === 'recovery') e.recovery = { mode: 'recovery', thread: to, epoch: randomUUID() }
        e.handoffs = [...(e.handoffs ?? []), { from, to, role: owner.role, evidence }].slice(-100)
        break
      }
      case 'grounding': {
        coordinator(); exact(raw, ['operation', 'artifactRevision', 'contract', 'evidence'])
        const next = revision(raw.artifactRevision)
        if (next < e.artifactRevision) throw new Error('Cannot regress artifact revision')
        e.revisionEvidence = text(raw.evidence, 'evidence', 500)
        e.contract = contract(raw.contract); e.identity.grounding = digest(e.contract); e.artifactRevision = next
        break
      }
      case 'source': {
        worker(); exact(raw, ['operation', 'source', 'series', 'approach'])
        if (raw.approach !== undefined) { coordinator(); e.identity.approach = text(raw.approach, 'approach', 200) }
        const series = text(raw.series, 'series', 200)
        if (series !== e.identity.series) e.securityReviewDue = true
        e.identity.source = text(raw.source, 'source', 200); e.identity.series = series
        break
      }
      case 'progress': {
        worker(); exact(raw, ['operation', 'phase', 'evidence', 'acceptance'])
        if (!['planning', 'implementing', 'readiness'].includes(raw.phase as string)) throw new Error('Invalid phase')
        e.phase = raw.phase as Effort['phase']; e.evidence = list(raw.evidence, 'evidence'); e.acceptance = list(raw.acceptance, 'acceptance')
        e.progressIdentity = { ...e.identity }
        if (e.acceptance.some(c => !e.contract.delivery.includes(c))) throw new Error('Acceptance must name current delivery conditions exactly')
        break
      }
      case 'review': {
        exact(raw, ['operation', 'kind', 'stage', 'identity', 'disposition', 'evidence', 'findings'])
        if ((role !== 'architecture' && role !== 'security') || raw.kind !== role) throw new Error('Only the assigned independent reviewer records its own disposition')
        if (!['design', 'source'].includes(raw.stage as string) || (role === 'security' && raw.stage !== 'source')) throw new Error('Invalid review stage')
        if (!['accepted', 'changes_requested'].includes(raw.disposition as string)) throw new Error('Invalid disposition')
        const i = identity(raw.identity)
        if (!sameIdentity(i, e.identity)) throw new Error('Stale review identity; reconcile current grounding/source/series before review')
        const review = { ...i, reviewer: caller, kind: role, stage: raw.stage as 'design' | 'source', disposition: raw.disposition as 'accepted' | 'changes_requested', evidence: text(raw.evidence, 'evidence', 500), findings: list(raw.findings, 'findings'), artifactRevision: e.artifactRevision }
        if (review.disposition === 'accepted' && review.findings.length) throw new Error('Resolve findings before recording accepted')
        const previous = e.reviews.at(-1)
        if (JSON.stringify(previous) !== JSON.stringify(review)) e.reviews.push(review)
        e.reviews = e.reviews.slice(-100)
        if (role === 'security') e.securityReviewDue = review.disposition === 'changes_requested'
        break
      }
      case 'hold': {
        exact(raw, ['operation', 'id', 'action', 'reason', 'evidence'])
        const h: Hold = { ...e.identity, id: text(raw.id, 'id', 100), reporter: caller, action: text(raw.action, 'action', 200), reason: text(raw.reason, 'reason', 500), evidence: text(raw.evidence, 'evidence', 500) }
        const old = e.holds.find(v => v.id === h.id)
        if (old && old.reporter !== caller) throw new Error('Only the original reporter updates a hold')
        if (old && sameIdentity(old, h) && old.action === h.action && old.reason === h.reason && old.evidence === h.evidence) break
        if (old) e.holds[e.holds.indexOf(old)] = h
        else { if (e.holds.length >= 50) throw new Error('Hold capacity reached; reconcile existing holds'); e.holds.push(h) }
        break
      }
      case 'resolve_hold': {
        exact(raw, ['operation', 'id', 'result', 'evidence', 'identity'])
        const h = e.holds.find(v => v.id === raw.id)
        if (!h) throw new Error('Unknown hold')
        if (caller === h.reporter || (caller !== e.coordinator && role !== 'architecture' && role !== 'security')) throw new Error('Coordinator or assigned independent reviewer must resolve another thread’s hold')
        if (!sameIdentity(identity(raw.identity), e.identity)) throw new Error('Stale hold resolution identity')
        if (!['already_authorized', 'awaiting_authority', 'unresolved'].includes(raw.result as string)) throw new Error('Invalid hold result')
        h.resolution = { by: caller, result: raw.result as 'already_authorized' | 'awaiting_authority' | 'unresolved', evidence: text(raw.evidence, 'evidence', 500), identity: { ...e.identity } }
        break
      }
      default: throw new Error(`Unknown operation: ${op}`)
    }
    store.save(e)
    if (op === 'handoff' && raw.from === caller) return handoffReceipt(e, caller, raw.to as string)
    return status(e, role)
  })
}
