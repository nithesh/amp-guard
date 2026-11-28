import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createHash } from 'node:crypto'

export type Role = 'coordinator' | 'implementation' | 'architecture' | 'security'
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
}

export const WINDOW = 30 * 60 * 1000
export type Outbound = { key: string; spec: string; origin: string; target: string; category: string; content: string; dispatched: number; state: 'uncertain' | 'delivered'; feedback_until: number }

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
        if (version === 2) {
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
          return
        }
        if (version !== 0 || this.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()) throw new Error('Unsupported Amp Guard state schema; preserve cache diagnostics.')
        this.db.exec(`CREATE TABLE efforts (spec TEXT PRIMARY KEY, body TEXT NOT NULL);
          CREATE TABLE members (thread TEXT PRIMARY KEY, spec TEXT NOT NULL, role TEXT NOT NULL);
          CREATE TABLE accounting (singleton INTEGER PRIMARY KEY CHECK(singleton=1), not_before INTEGER NOT NULL, high_water INTEGER NOT NULL);
          CREATE TABLE turns (thread TEXT PRIMARY KEY, message TEXT NOT NULL, token TEXT NOT NULL, status TEXT NOT NULL, feedback INTEGER NOT NULL);
          CREATE TABLE observations (thread TEXT NOT NULL, tool_id TEXT NOT NULL, tool TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY(thread,tool_id));
          CREATE TABLE audits (key TEXT PRIMARY KEY, spec TEXT NOT NULL, thread TEXT NOT NULL, message TEXT NOT NULL, started INTEGER NOT NULL, state TEXT NOT NULL, model TEXT, input_chars INTEGER NOT NULL DEFAULT 0, elapsed_ms INTEGER NOT NULL DEFAULT 0, category TEXT);
          CREATE TABLE outbox (key TEXT PRIMARY KEY, spec TEXT NOT NULL, origin TEXT NOT NULL, target TEXT NOT NULL, category TEXT NOT NULL, content TEXT NOT NULL, dispatched INTEGER NOT NULL, state TEXT NOT NULL, feedback_until INTEGER NOT NULL);
          PRAGMA user_version=2;`)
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
