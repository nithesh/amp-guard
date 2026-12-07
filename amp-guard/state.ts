import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { completionResult, jevResult, validateManifest, type Confirmation, type ConfirmationSettings, type ReferenceManifest } from './assessment'

export type Role = 'coordinator' | 'implementation' | 'architecture' | 'security' | 'recovery'
export type Identity = { grounding: string; approach: string; source: string; series: string }
export type Contract = { outcome: string; scope: string; decisions: string; authority: string; delivery: string[] }
export type Review = Identity & { reviewer: string; kind: 'architecture' | 'security'; stage: 'design' | 'source'; disposition: 'accepted' | 'changes_requested'; evidence: string; findings: string[]; artifactRevision: number }
export type Hold = Identity & { id: string; reporter: string; action: string; reason: string; evidence: string; resolution?: { by: string; result: 'already_authorized' | 'awaiting_authority' | 'unresolved'; evidence: string; identity: Identity } }
export type Effort = {
  spec: string; artifactRevision: number; contract: Contract; identity: Identity
  coordinator: string; phase: 'planning' | 'implementing' | 'readiness'
  reviews: Review[]; holds: Hold[]; evidence: string[]; acceptance: string[]
  progressIdentity?: Identity
  securityReviewDue?: boolean
  revisionEvidence?: string
  handoffs?: { from: string; to: string; role: Role; evidence: string }[]
  recovery?: { mode: 'direct' | 'recovery' | 'disabled'; epoch: string; thread?: string }
}

export const WINDOW = 30 * 60 * 1000
export type Outbound = { key: string; spec: string; origin: string; target: string; category: string; content: string; dispatched: number; state: 'uncertain' | 'delivered' | 'native_call_returned'; feedback_until: number }
export type AuditDetails = {
  group: string; stage: 'triage' | 'confirmation' | 'deterministic'; expires: number; token: string; snapshot: string
  candidate?: string; effective?: string; reason?: string; settings?: ConfirmationSettings; manifest?: ReferenceManifest
  answers?: ReturnType<typeof jevResult>['answers']; result?: Confirmation
  request?: { inputHash: string; instructionsHash: string; schemaHash: string; chars: number }
  timing?: { historyMs: number; jevMs: number; confirmationMs: number; totalMs: number }
  late?: { received: number; state: string; hash?: string }
}
export type Audit = { key: string; spec: string; thread: string; message: string; started: number; state: string; model: string | null; input_chars: number; elapsed_ms: number; category: string | null; details: AuditDetails | null }

export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function sameIdentity(a: Identity, b: Identity): boolean {
  return a.grounding === b.grounding && a.approach === b.approach && a.source === b.source && a.series === b.series
}

export function missing(e: Effort): string[] {
  const design = e.reviews.filter(r => r.kind === 'architecture' && r.stage === 'design' && r.grounding === e.identity.grounding && r.approach === e.identity.approach).at(-1)
  const result = design?.disposition === 'accepted' ? [] : ['architecture-design']
  if (e.securityReviewDue && e.phase !== 'readiness') result.push('security-post-restack')
  if (e.phase !== 'readiness') return result
  for (const kind of ['architecture', 'security'] as const) {
    const latest = e.reviews.filter(r => r.kind === kind && r.stage === 'source' && sameIdentity(r, e.identity)).at(-1)
    if (latest?.disposition !== 'accepted' || (kind === 'security' && e.securityReviewDue)) result.push(`${kind}-source`)
  }
  const currentEvidence = e.progressIdentity && sameIdentity(e.progressIdentity, e.identity)
  if (!currentEvidence || !e.evidence.length) result.push('delivery-evidence')
  for (const condition of e.contract.delivery) if (!currentEvidence || !e.acceptance.includes(condition)) result.push(`acceptance:${condition}`)
  return result
}

/** Native transactions serialize all read/modify/write work; callers never await inside them. */
export class Store {
  readonly db: Database
  constructor(path: string, readonly now: () => number = Date.now) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    this.db = new Database(path, { create: true })
    try {
      this.db.exec('PRAGMA busy_timeout=5000;')
      this.transaction(() => {
        const version = (this.db.query('PRAGMA user_version').get() as { user_version: number }).user_version
        if (version === 2 || version === 3 || version === 4 || version === 5) {
          // Existing accounting is authoritative only with its charge-bearing schema intact.
          const columns = {
            efforts: ['spec', 'body'], members: ['thread', 'spec', 'role'], accounting: ['singleton', 'not_before', 'high_water'],
            turns: ['thread', 'message', 'token', 'status', 'feedback'], observations: ['thread', 'tool_id', 'tool', 'status'],
            audits: ['key', 'spec', 'thread', 'message', 'started', 'state', 'model', 'input_chars', 'elapsed_ms', 'category'],
            outbox: ['key', 'spec', 'origin', 'target', 'category', 'content', 'dispatched', 'state', 'feedback_until'],
          }
          for (const [table, expected] of Object.entries(columns)) {
            const actual = this.db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]
            if (expected.some(name => !actual.some(c => c.name === name))) throw new Error('Incomplete Amp Guard schema; preserve cache diagnostics.')
          }
          const accounting = this.db.query('SELECT not_before,high_water FROM accounting WHERE singleton=1').get() as { not_before: number; high_water: number } | null
          if (!accounting || !Number.isSafeInteger(accounting.not_before) || !Number.isSafeInteger(accounting.high_water)) throw new Error('Missing/incompatible Amp Guard accounting; preserve cache diagnostics.')
          if (version === 2) this.db.exec('ALTER TABLE audits ADD COLUMN details TEXT; PRAGMA user_version=3;')
          else {
            const actual = this.db.query('PRAGMA table_info(audits)').all() as { name: string }[]
            if (!actual.some(c => c.name === 'details')) throw new Error('Incomplete Amp Guard audit schema; preserve cache diagnostics.')
            for (const { spec } of this.db.query('SELECT DISTINCT spec FROM audits').all() as { spec: string }[]) this.audits(spec)
          }
          if (version < 4) this.db.exec(`CREATE TABLE recovery_candidates (key TEXT PRIMARY KEY, spec TEXT NOT NULL, body TEXT NOT NULL);
            CREATE TABLE recovery_runs (spec TEXT NOT NULL, token TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(spec,token)); PRAGMA user_version=4;`)
          else for (const table of ['recovery_candidates', 'recovery_runs']) {
            const actual = this.db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]
            const expected = table === 'recovery_candidates' ? ['key', 'spec', 'body'] : ['spec', 'token', 'body']
            if (expected.some(name => !actual.some(c => c.name === name))) throw new Error('Incomplete recovery schema; preserve cache diagnostics.')
          }
          if (version < 5) this.db.exec(`CREATE TABLE recovery_ends (thread TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY(thread,message)); PRAGMA user_version=5;`)
          else {
            const actual = this.db.query('PRAGMA table_info(recovery_ends)').all() as { name: string; pk: number }[]
            if (actual.length !== 2 || actual[0].name !== 'thread' || actual[0].pk !== 1 || actual[1].name !== 'message' || actual[1].pk !== 2) throw new Error('Incomplete recovery end schema; preserve cache diagnostics.')
          }
          return
        }
        if (version !== 0 || this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()) throw new Error('Unsupported Amp Guard state schema; preserve cache diagnostics.')
        this.db.exec(`CREATE TABLE efforts (spec TEXT PRIMARY KEY, body TEXT NOT NULL);
          CREATE TABLE members (thread TEXT PRIMARY KEY, spec TEXT NOT NULL, role TEXT NOT NULL);
          CREATE TABLE accounting (singleton INTEGER PRIMARY KEY CHECK(singleton=1), not_before INTEGER NOT NULL, high_water INTEGER NOT NULL);
          CREATE TABLE turns (thread TEXT PRIMARY KEY, message TEXT NOT NULL, token TEXT NOT NULL, status TEXT NOT NULL, feedback INTEGER NOT NULL);
          CREATE TABLE observations (thread TEXT NOT NULL, tool_id TEXT NOT NULL, tool TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY(thread,tool_id));
          CREATE TABLE audits (key TEXT PRIMARY KEY, spec TEXT NOT NULL, thread TEXT NOT NULL, message TEXT NOT NULL, started INTEGER NOT NULL, state TEXT NOT NULL, model TEXT, input_chars INTEGER NOT NULL DEFAULT 0, elapsed_ms INTEGER NOT NULL DEFAULT 0, category TEXT, details TEXT);
          CREATE TABLE outbox (key TEXT PRIMARY KEY, spec TEXT NOT NULL, origin TEXT NOT NULL, target TEXT NOT NULL, category TEXT NOT NULL, content TEXT NOT NULL, dispatched INTEGER NOT NULL, state TEXT NOT NULL, feedback_until INTEGER NOT NULL);
          CREATE TABLE recovery_candidates (key TEXT PRIMARY KEY, spec TEXT NOT NULL, body TEXT NOT NULL);
          CREATE TABLE recovery_runs (spec TEXT NOT NULL, token TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(spec,token));
          CREATE TABLE recovery_ends (thread TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY(thread,message));
          PRAGMA user_version=5;`)
        const time = this.now()
        this.db.query('INSERT INTO accounting VALUES (1,?,?)').run(time + WINDOW, time)
      })
      this.db.exec('PRAGMA journal_mode=WAL;')
    } catch (error) { this.db.close(); throw error }
  }
  transaction<T>(fn: () => T): T { return this.db.transaction(fn).immediate() }
  member(thread: string): { spec: string; role: Role } | null {
    return this.db.query('SELECT spec, role FROM members WHERE thread=?').get(thread) as { spec: string; role: Role } | null
  }
  get(spec: string): Effort | null {
    const row = this.db.query('SELECT body FROM efforts WHERE spec=?').get(spec) as { body: string } | null
    return row ? JSON.parse(row.body) : null
  }
  save(e: Effort): void {
    this.db.query('INSERT INTO efforts VALUES (?,?) ON CONFLICT(spec) DO UPDATE SET body=excluded.body').run(e.spec, JSON.stringify(e))
  }
  audits(spec: string): Audit[] {
    const rows = this.db.query('SELECT * FROM audits WHERE spec=? ORDER BY started DESC,rowid DESC').all(spec) as (Omit<Audit, 'details'> & { details: string | null })[]
    const audits: Audit[] = rows.map(a => {
      const d = a.details === null ? null : JSON.parse(a.details)
      // These fields control charging, retention and reservation ownership. Valid JSON alone
      // must not turn corrupt metadata into fresh credit or unlink a protected stage.
      const states = ['inflight', 'deterministic', 'awaiting_confirmation', 'possible_finding', 'no_signal', 'confirmed', 'rejected', 'insufficient', 'unavailable', 'stale_or_cancelled']
      if (!states.includes(a.state) || !Number.isSafeInteger(a.started) || a.started < 0 || !Number.isSafeInteger(a.input_chars) || a.input_chars < 0 ||
        !Number.isSafeInteger(a.elapsed_ms) || a.elapsed_ms < 0) throw new Error('Invalid audit state; preserve cache diagnostics.')
      if (a.details !== null && (!d || typeof d !== 'object' || Array.isArray(d) || !['triage', 'confirmation', 'deterministic'].includes(d.stage) ||
        !Number.isSafeInteger(d.expires) || d.expires < 0 || typeof d.token !== 'string' || !d.token.length ||
        typeof d.snapshot !== 'string' || !/^[a-f0-9]{64}$/.test(d.snapshot) || typeof d.group !== 'string' ||
        (d.stage === 'confirmation' ? a.key !== digest([d.group, 'completion-confirmation']) : d.group !== a.key))) throw new Error('Invalid audit metadata; preserve cache diagnostics.')
      if (d?.stage === 'deterministic') {
        if (!['inflight', 'deterministic', 'unavailable', 'stale_or_cancelled'].includes(a.state) || a.model !== null || a.input_chars !== 0 ||
          (a.category !== null && a.category !== 'hold_adjudication') || ['answers', 'candidate', 'settings', 'manifest', 'result', 'request', 'late'].some(k => Object.hasOwn(d, k))) throw new Error('Contradictory deterministic audit; preserve cache diagnostics.')
      } else if (d?.stage === 'triage') {
        if (a.state === 'deterministic' || Object.hasOwn(d, 'result')) throw new Error('Contradictory triage audit; preserve cache diagnostics.')
        if (Object.hasOwn(d, 'answers')) {
          const answer = jevResult({ model: a.model, answers: d.answers })
          if (d.candidate !== answer.category || a.category !== (answer.category || null) || a.state === 'no_signal' && answer.category || a.state === 'possible_finding' && !answer.category) throw new Error('Contradictory Jev result; preserve cache diagnostics.')
        } else if (a.model !== null || a.category !== null || Object.hasOwn(d, 'candidate') || ['no_signal', 'possible_finding', 'awaiting_confirmation', 'confirmed', 'rejected', 'insufficient'].includes(a.state)) throw new Error('Missing Jev result; preserve cache diagnostics.')
        if (d.manifest !== undefined) {
          validateManifest(d.manifest)
          if (a.category !== 'unsupported_completion' || d.manifest.thread !== a.thread || d.manifest.snapshot !== d.snapshot || d.manifest.inputHash !== d.request?.inputHash) throw new Error('Invalid manifest binding; preserve cache diagnostics.')
        }
      } else if (d?.stage === 'confirmation' && (!['inflight', 'confirmed', 'rejected', 'insufficient', 'unavailable', 'stale_or_cancelled'].includes(a.state) ||
        typeof a.model !== 'string' || !a.model.length || a.category !== null || !d.settings || a.model !== d.settings.model || Object.hasOwn(d, 'answers'))) throw new Error('Contradictory confirmation audit; preserve cache diagnostics.')
      return { ...a, details: d }
    })
    for (const a of audits.filter(a => a.details?.stage === 'confirmation')) {
      const parent = audits.find(p => p.key === a.details!.group)
      if (!parent || parent.details?.stage !== 'triage' || parent.category !== 'unsupported_completion' || !parent.details.manifest || parent.thread !== a.thread || parent.message !== a.message ||
        parent.details.token !== a.details!.token || parent.details.snapshot !== a.details!.snapshot) throw new Error('Invalid audit linkage; preserve cache diagnostics.')
      if (a.details!.result !== undefined) {
        const result = completionResult(a.details!.result, { manifest: parent.details.manifest })
        if (a.state !== result.verdict && a.state !== 'stale_or_cancelled') throw new Error('Contradictory confirmation result; preserve cache diagnostics.')
      } else if (['confirmed', 'rejected', 'insufficient'].includes(a.state)) throw new Error('Missing confirmation result; preserve cache diagnostics.')
    }
    for (const a of audits.filter(a => a.details?.stage === 'triage' && ['awaiting_confirmation', 'confirmed', 'rejected', 'insufficient'].includes(a.state))) {
      if (!audits.some(child => child.details?.stage === 'confirmation' && child.details.group === a.key)) throw new Error('Missing confirmation stage; preserve cache diagnostics.')
    }
    return audits
  }
  updateAudit(key: string, patch: Partial<Pick<Audit, 'state' | 'model' | 'input_chars' | 'elapsed_ms' | 'category'>> & { details?: Partial<AuditDetails> }): void {
    const row = this.db.query('SELECT * FROM audits WHERE key=?').get(key) as (Omit<Audit, 'details'> & { details: string | null }) | null
    if (!row) return
    const details = patch.details ? { ...(row.details ? JSON.parse(row.details) : {}), ...patch.details } : row.details ? JSON.parse(row.details) : null
    const a = { ...row, ...patch }
    this.db.query('UPDATE audits SET state=?,model=?,input_chars=?,elapsed_ms=?,category=?,details=? WHERE key=?').run(a.state, a.model, a.input_chars, a.elapsed_ms, a.category, details ? JSON.stringify(details) : null, key)
  }
  /** Called inside the owning transaction. Expiry closes an attempt; it never retries/refunds it. */
  reconcileAudits(spec: string): void {
    for (const a of this.audits(spec)) {
      if (a.details && ['inflight', 'awaiting_confirmation'].includes(a.state) && a.details.expires <= this.now()) {
        this.updateAudit(a.key, { state: 'unavailable', details: { effective: 'unavailable', reason: 'interrupted_or_timeout' } })
      }
    }
  }
  inferenceCount(spec: string): number {
    return this.audits(spec).filter(a => a.started > this.now() - WINDOW && (a.details ? a.details.stage !== 'deterministic' : a.state !== 'deterministic')).length
  }
  /** Protected stage charges outrank cosmetic history limits, even after terminal completion. */
  pruneAudits(spec: string): void {
    this.reconcileAudits(spec)
    const groups = new Map<string, Audit[]>()
    for (const a of this.audits(spec)) {
      const key = a.details?.group ?? a.key
      groups.set(key, [...(groups.get(key) ?? []), a])
    }
    let history = 0
    for (const group of groups.values()) {
      if (group.some(a => ['inflight', 'awaiting_confirmation'].includes(a.state) || ((a.details ? a.details.stage !== 'deterministic' : a.state !== 'deterministic') && a.started > this.now() - WINDOW))) continue
      // A still-current unconfirmed completion must not become an independent recovery finding after audit churn.
      if (group.some(a => a.category === 'unsupported_completion' && a.state !== 'confirmed' && a.details?.token &&
        this.db.query('SELECT 1 FROM turns WHERE thread=? AND token=?').get(a.thread, a.details.token))) continue
      if (++history <= 100) continue
      for (const a of group) this.db.query('DELETE FROM audits WHERE key=?').run(a.key)
    }
  }
  recentSignals(spec: string, thread: string, excluding: string) {
    return this.audits(spec).filter(a => a.thread === thread && a.key !== excluding && a.details?.stage !== 'confirmation').slice(0, 4)
      .map(a => ({ message: a.message, category: a.category, state: a.state, effective: a.details?.effective ?? a.state }))
  }
  budget(spec: string) {
    const time = this.now()
    const accounting = this.db.query('SELECT not_before, high_water FROM accounting WHERE singleton=1').get() as { not_before: number; high_water: number }
    const charges = this.db.query('SELECT dispatched FROM outbox WHERE spec=? AND dispatched>? ORDER BY dispatched').all(spec, time - WINDOW) as { dispatched: number }[]
    const blockedUntil = Math.max(accounting.not_before, accounting.high_water)
    const nextEligible = Math.max(blockedUntil, charges.length >= 2 ? charges[charges.length - 2].dispatched + WINDOW : time)
    return { available: time < blockedUntil ? 0 : Math.max(0, 2 - charges.length), nextEligible, cooldownUntil: accounting.not_before, highWater: accounting.high_water, windowMs: WINDOW, limit: 2 }
  }
  tick(): void { this.db.query('UPDATE accounting SET high_water=max(high_water,?) WHERE singleton=1').run(this.now()) }
  outbound(spec: string): Outbound[] { return this.db.query('SELECT * FROM outbox WHERE spec=? ORDER BY dispatched').all(spec) as Outbound[] }
  close(): void { this.db.close() }
}
