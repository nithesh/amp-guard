import type { AgentEndEvent, AgentStartEvent, PluginAPI, PluginThread, PluginToolContext, ThreadID, ThreadMessage, ThreadUserMessage } from '@ampcode/plugin'
import { randomUUID } from 'node:crypto'
import { Store, digest, sameIdentity, WINDOW, type Effort, type Identity, type Role, type Outbound } from './state'
import { text } from './checkpoint'
import { boundedTurnProse, isNotice, RECOVERY, COORDINATION_ADVICE } from './evidence'
import { waitForNative } from './assessment'

type Turn = { message: string; token: string; status: string; feedback: number }
type Candidate = {
  key: string; spec: string; origin: string; token: string; message: string; role: Role; identity: Identity; epoch: string
  category: string; created: number; deadline: number | null; inspected: number
  state: 'pending' | 'deferred' | 'dismissed' | 'retired' | 'issued'; evidence: string[]
  inspection?: { run: string; snapshot: string; native: string; target: string; targetTurn: string; observation: string; eligible: boolean; verdict?: string; rechecked?: boolean }
  receipt?: { key: string; expires: number; contentHash: string; outcome: 'uncertain' | 'native_call_returned' }
}
const categories = ['unsupported_requirement', 'repeated_work', 'coordinator_duplication', 'unjustified_stop', 'unsupported_completion', 'hold_adjudication']
const turn = (s: Store, thread: string) => s.db.query('SELECT * FROM turns WHERE thread=?').get(thread) as Turn | null
const save = (s: Store, c: Candidate) => s.db.query('INSERT INTO recovery_candidates VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET body=excluded.body').run(c.key, c.spec, JSON.stringify(c))
export function candidates(s: Store, spec: string): Candidate[] {
  const rows = s.db.query(`SELECT c.key,c.body,o.content,o.state,o.origin,o.target,o.category FROM recovery_candidates c
    LEFT JOIN outbox o ON o.key=json_extract(c.body,'$.receipt.key') AND o.spec=c.spec WHERE c.spec=? ORDER BY c.rowid`).all(spec) as (Pick<Outbound, 'key' | 'content' | 'state' | 'origin' | 'target' | 'category'> & { body: string })[]
  return rows.map(row => {
    const c = JSON.parse(row.body) as Candidate
    if (!c || c.key !== row.key || c.spec !== spec || !categories.includes(c.category) || !['pending', 'deferred', 'dismissed', 'retired', 'issued'].includes(c.state) ||
      !Number.isSafeInteger(c.inspected) || c.inspected < 0 || !Array.isArray(c.evidence) || typeof c.token !== 'string' || typeof c.epoch !== 'string' || !c.identity ||
      !Number.isSafeInteger(c.created) || (c.deadline !== null && !Number.isSafeInteger(c.deadline)) ||
      (c.state === 'issued' && (!c.receipt || !['uncertain', 'native_call_returned'].includes(c.receipt.outcome) || !Number.isSafeInteger(c.receipt.expires)))) throw new Error('Invalid recovery bookkeeping; preserve cache diagnostics')
    if (c.state === 'issued') {
      if (!row.content?.startsWith(RECOVERY) || row.state !== c.receipt!.outcome || row.origin !== c.origin || row.target !== c.inspection?.target || row.category !== c.category || digest(row.content) !== c.receipt!.contentHash) throw new Error('Invalid recovery charge linkage; preserve cache diagnostics')
    }
    return c
  })
}
function current(s: Store, e: Effort, c: Candidate) {
  const t = turn(s, c.origin), member = s.member(c.origin)
  return e.recovery?.mode === 'recovery' && e.recovery.epoch === c.epoch && sameIdentity(c.identity, e.identity) && member?.spec === e.spec && member.role === c.role &&
    c.role !== 'recovery' && t?.token === c.token && t.status === 'finished' && (c.deadline === null || s.now() < c.deadline) &&
    (c.category !== 'hold_adjudication' || e.holds.some(h => !h.resolution || !sameIdentity(h.resolution.identity, e.identity) || h.resolution.result === 'unresolved'))
}
export function recordCandidate(s: Store, e: Effort, origin: string, category: string, deadline: number | null, evidence: string[] = []) {
  const t = turn(s, origin), member = s.member(origin)
  if (t?.status !== 'finished' || member?.spec !== e.spec || member.role === 'recovery' || !categories.includes(category) || e.recovery?.mode !== 'recovery') return null
  // A differently labeled observation of the same turn cannot grant a second permission.
  const key = digest([origin, t.message])
  const all = candidates(s, e.spec), old = all.find(c => c.key === key)
  if (old) return old
  for (const c of all.filter(c => ['pending', 'deferred'].includes(c.state) && !current(s, e, c))) { c.state = 'retired'; save(s, c) }
  if (all.filter(c => c.state === 'pending' || c.state === 'deferred').length >= 100) return null
  // Keep current-turn tombstones and every uncertain/live charge; bound only obsolete terminal history.
  const pinned = new Set(s.outbound(e.spec).filter(o => o.state === 'uncertain' || o.dispatched > s.now() - WINDOW || o.feedback_until > s.now()).map(o => o.key))
  const obsolete = all.filter(c => !['pending', 'deferred'].includes(c.state) && turn(s, c.origin)?.token !== c.token &&
    (!c.receipt || !pinned.has(c.receipt.key)))
  for (const c of obsolete.slice(0, Math.max(0, obsolete.length - 100))) {
    // The marker still suppresses a delayed notice after its expired lineage is pruned.
    if (c.receipt) s.db.query("DELETE FROM outbox WHERE key=? AND state='native_call_returned' AND feedback_until<=?").run(c.receipt.key, s.now())
    s.db.query('DELETE FROM recovery_candidates WHERE key=?').run(c.key)
  }
  const c: Candidate = { key, spec: e.spec, origin, token: t.token, message: t.message, role: member.role, identity: { ...e.identity }, epoch: e.recovery.epoch,
    category, created: s.now(), deadline, inspected: 0, state: 'pending', evidence }
  save(s, c)
  return c
}
function recoveryTarget(s: Store, e: Effort, origin: string, role: Role, category: string) {
  const recent = s.outbound(e.spec).some(o => o.origin === origin && o.dispatched > s.now() - WINDOW)
  return role !== 'coordinator' && (recent || category === 'hold_adjudication') ? e.coordinator : origin
}

const isPrompt = (m: ThreadMessage): m is ThreadUserMessage => m.role === 'user' && m.content.some(b => b.type === 'text' && b.text.trim())

// Offset pages have no snapshot cursor. Verify one overlapping entry per join and
// bracket the read with activity and the same head, including for a single page.
async function nativeSuffix(thread: PluginThread, enough: (messages: ThreadMessage[]) => boolean, signal?: AbortSignal) {
  const page = (offset: number) => {
    if (signal?.aborted) throw new Error('Cancelled recovery read')
    return waitForNative(thread.messages({ full: true, from: 'end', limit: 20, offset }))
  }
  const state = await waitForNative(thread.state.get())
  if (!['idle', 'running', 'awaiting-approval', 'error'].includes(state)) throw new Error('Unavailable activity')
  let messages = await page(0)
  const head = digest(messages)
  const ids = new Set(messages.map(m => m.id))
  if (messages.length > 20 || ids.size !== messages.length) throw new Error('Inconsistent native message page')
  for (let offset = 19; offset <= 57 && messages.length === offset + 1 && !enough(messages); offset += 19) {
    const older = await page(offset)
    if (!older.length || older.length > 20 || digest(older.at(-1)) !== digest(messages[0])) throw new Error('Inconsistent native message overlap')
    const prefix = older.slice(0, -1)
    for (const m of prefix) {
      if (ids.has(m.id)) throw new Error('Duplicate native message identity')
      ids.add(m.id)
    }
    messages = [...prefix, ...messages]
  }
  const verify = async () => {
    if (digest(await page(0)) !== head || await waitForNative(thread.state.get()) !== state || signal?.aborted) throw new Error('Native recovery view changed')
  }
  await verify()
  return { state, messages, verify }
}

const inactive = 'Inactive, cancelled or unassigned recovery caller'
const ended = (s: Store, thread: string, message: string) => s.db.query('SELECT 1 FROM recovery_ends WHERE thread=? AND message=?').get(thread, message)
function recoveryEffort(s: Store, thread: string) {
  const member = s.member(thread), e = member?.role === 'recovery' ? s.get(member.spec) : null
  if (e?.recovery?.mode !== 'recovery' || e.recovery.thread !== thread) throw new Error(inactive)
  return e
}

async function callerBoundary(thread: PluginThread, previous: string | undefined, invocation?: { operation: string; signal: AbortSignal }) {
  const { state, messages } = await nativeSuffix(thread, page => {
    const prompt = page.findLast(isPrompt)
    return !!prompt && (!previous || page.some(m => JSON.stringify(m.id) === previous))
  }, invocation?.signal)
  const boundary = messages.findLastIndex(isPrompt)
  const message = boundary >= 0 ? JSON.stringify(messages[boundary].id) : undefined
  if (!message || messages[boundary].content.some(b => b.type === 'tool_result') ||
    (previous && message !== previous && !messages.slice(0, boundary).some(m => JSON.stringify(m.id) === previous))) throw new Error(inactive)
  const tail = messages.slice(boundary + 1), latest = tail.findLastIndex(m => m.role === 'assistant')
  const assistant = tail[latest]
  if (!invocation) {
    if (!['idle', 'running'].includes(state) || (assistant && (assistant.role !== 'assistant' || assistant.stopReason !== 'tool_use'))) throw new Error(inactive)
    return message
  }
  if (state !== 'running' || assistant?.role !== 'assistant' || assistant.stopReason !== 'tool_use' ||
    tail.slice(0, latest).some(m => m.role === 'assistant' && (m.stopReason === 'cancelled' || m.stopReason === 'end_turn'))) throw new Error(inactive)
  const tools = assistant.content.filter(b => b.type === 'tool_use')
  const tool = tools[0]
  // The current tool context has no authenticated tool-use ID. A sole in-flight
  // code_exec wrapper corroborates activity, not linkage; never inspect its input.
  if (tools.length !== 1 || !tool.id || (tool.name !== 'code_exec' &&
    (tool.name !== 'guard_checkpoint' || tool.input.operation !== invocation.operation))) throw new Error(inactive)
  if (tail.slice(0, latest).some(m => m.content.some(b => (b.type === 'tool_use' && b.id === tool.id) || (b.type === 'tool_result' && b.toolUseID === tool.id)))) throw new Error(inactive)
  const results = tail.slice(latest + 1).flatMap(m => m.content.filter(b => b.type === 'tool_result'))
  if (results.length > 1 || results.some(r => r.toolUseID !== tool.id || !['pending', 'running'].includes(r.status))) throw new Error(inactive)
  return message
}

function claimCaller(s: Store, thread: string, e: Effort, previous: Turn | null, message: string, signal?: AbortSignal) {
  const current = recoveryEffort(s, thread), t = turn(s, thread)
  if (signal?.aborted || current.spec !== e.spec || current.recovery?.epoch !== e.recovery?.epoch || ended(s, thread, message)) throw new Error(inactive)
  if (t?.message === message) {
    if (t.status !== 'running') throw new Error(inactive)
    return { e: current, run: t.token, message }
  }
  if (digest(t) !== digest(previous)) throw new Error(inactive)
  const run = randomUUID()
  s.db.query("INSERT INTO turns VALUES (?,?,?,'running',0) ON CONFLICT(thread) DO UPDATE SET message=excluded.message,token=excluded.token,status=excluded.status,feedback=excluded.feedback").run(thread, message, run)
  s.db.query('DELETE FROM observations WHERE thread=?').run(thread)
  return { e: current, run, message }
}

export async function recoveryStart(s: Store, thread: PluginThread, event: AgentStartEvent) {
  const id = event.thread.id, message = JSON.stringify(event.id)
  try {
    const { e, previous } = s.transaction(() => ({ e: recoveryEffort(s, id), previous: turn(s, id) }))
    if (previous?.message === message) return
    if (await callerBoundary(thread, previous?.message) === message) s.transaction(() => claimCaller(s, id, e, previous, message))
  } catch { /* An unavailable start projection cannot replace the current turn. */ }
}

export function recoveryEnd(s: Store, event: AgentEndEvent) {
  const thread = event.thread.id, message = JSON.stringify(event.id)
  s.transaction(() => {
    // Even an end with no matching start row must fence the same ID after a reopen.
    s.db.query('INSERT OR IGNORE INTO recovery_ends VALUES (?,?)').run(thread, message)
    s.db.query("UPDATE turns SET status=? WHERE thread=? AND message=? AND (status='running' OR ?<>'done')").run(event.status === 'done' ? 'finished' : event.status, thread, message, event.status)
  })
}

/** Only native activity/prose is returned in memory. Persisted inspections contain hashes and locators. */
async function observe(amp: PluginAPI, c: Candidate, target: string, targetTurn: Turn | null, verifyCaller?: () => Promise<void>) {
  const reads = await Promise.all([...new Set([c.origin, target])].map(async id => {
    const thread = amp.threads.get(id as ThreadID)
    const { state, messages, verify } = await nativeSuffix(thread, page => page.some(isPrompt))
    const boundary = messages.findLastIndex(isPrompt)
    const expected = id === c.origin ? c.message : targetTurn?.message
    const initiatingBoundary = boundary < 0 || !expected ? 'unavailable' : JSON.stringify(messages[boundary].id) === expected ? 'current' : 'changed_or_unavailable'
    const initiating = initiatingBoundary === 'current' ? messages[boundary] : undefined
    const tail = initiating ? messages.slice(boundary + 1) : []
    const latest = tail.findLastIndex(m => m.role === 'assistant'), assistant = tail[latest]
    const prompt = initiating?.role === 'user' && !initiating.content.some(b => b.type === 'tool_result') ? initiating : undefined
    const final = prompt && assistant?.role === 'assistant' && assistant.stopReason === 'end_turn' &&
      !tail.slice(0, latest).some(m => m.role === 'assistant' && (m.stopReason === 'cancelled' || m.stopReason === 'end_turn')) ? assistant : undefined
    const { evidence, context } = boundedTurnProse(prompt, final, final ? tail : [], ['thread.messages', 'thread.messages'])
    const inheritedNotice = id === c.origin && c.deadline !== null && prompt?.content.some(b => b.type === 'text' && isNotice(b.text)) === true
    const promptAvailable = inheritedNotice || ['available', 'truncated'].includes(context.initiatingPrompt.state)
    const eligible = state === 'idle' && (id === c.origin || targetTurn?.status === 'finished') && promptAvailable &&
      ['available', 'truncated'].includes(context.finalAssistant.state)
    return { verify, view: { id, state, hash: digest(initiating ? [initiating, ...tail] : messages), evidence, context, initiatingBoundary, eligible, inheritedNotice } }
  }))
  if (verifyCaller && reads.every(r => r.view.eligible)) {
    await verifyCaller()
    // The caller read can yield long enough for a new recipient prompt or activity.
    // Confirm the same heads again before reservation; Amp has no joint snapshot.
    await Promise.all(reads.map(r => r.verify()))
  }
  const views = reads.map(r => r.view)
  return { views, hash: digest(views.map(({ id, state, hash }) => ({ id, state, hash }))), eligible: views.every(v => v.eligible) }
}

export async function recoveryCheckpoint(s: Store, amp: PluginAPI, ctx: PluginToolContext, raw: Record<string, unknown>) {
  const op = raw.operation
  if (op !== 'recovery_scan' && op !== 'recovery_observe' && op !== 'recovery_report' && op !== 'recovery_dispatch') throw new Error('Unknown recovery operation')
  const keys = op === 'recovery_scan' ? ['operation'] : op === 'recovery_observe' ? ['operation', 'origin', 'category', 'evidence'] : op === 'recovery_report' ? ['operation', 'id', 'observation', 'verdict', 'evidence'] : ['operation', 'id', 'observation']
  if (Object.keys(raw).some(k => !keys.includes(k))) throw new Error('Unknown recovery field')
  const caller = ctx.thread.id
  const { e, previous } = s.transaction(() => ({ e: recoveryEffort(s, caller), previous: turn(s, caller) }))
  const invocation = { operation: op, signal: ctx.signal }
  const message = await callerBoundary(ctx.thread, previous?.message, invocation)
  const initial = s.transaction(() => claimCaller(s, caller, e, previous, message, ctx.signal))
  const admission = () => {
    const e = recoveryEffort(s, caller), t = turn(s, caller)
    if (e.spec !== initial.e.spec || e.recovery?.epoch !== initial.e.recovery?.epoch || t?.token !== initial.run || t.status !== 'running' || ctx.signal.aborted || ended(s, caller, message)) throw new Error(inactive)
    return { e, run: t.token }
  }
  const refs = () => {
    if (!Array.isArray(raw.evidence) || !raw.evidence.length || raw.evidence.length > 8) throw new Error('Supply one to eight non-secret evidence references')
    return raw.evidence.map(v => text(v, 'evidence', 500))
  }
  if (op === 'recovery_observe') {
    const evidence = refs(), origin = text(raw.origin, 'origin', 50), category = text(raw.category, 'category', 40)
    return s.transaction(() => {
      const { e } = admission(), t = turn(s, origin), m = s.member(origin)
      if (t?.status !== 'finished' || m?.spec !== e.spec || m.role === 'recovery' || t.feedback) throw new Error('No current eligible worker turn')
      // Independent observations cannot launder a rejected/insufficient completion into a new effect.
      // Completion always uses the existing Jev + configured confirmation policy on a fresh turn.
      if (category === 'unsupported_completion') throw new Error('Completion candidates require the existing confirmed assessment path')
      if (s.audits(e.spec).some(a => a.thread === origin && a.details?.token === t.token && a.category === 'unsupported_completion' && a.state !== 'confirmed')) throw new Error('Unchanged completion assessment cannot be repackaged as an independent finding; fresh relevant turn evidence is required')
      return recordCandidate(s, e, origin, category, null, evidence)
    })
  }
  if (op === 'recovery_scan') {
    const chosen = s.transaction(() => {
      const { e, run } = admission()
      const old = s.db.query('SELECT body FROM recovery_runs WHERE spec=? AND token=?').get(e.spec, run) as { body: string } | null
      if (old) return { repeated: true, ids: JSON.parse(old.body) as string[] }
      s.tick()
      const all = candidates(s, e.spec)
      for (const c of all.filter(c => ['pending', 'deferred'].includes(c.state) && !current(s, e, c))) { c.state = 'retired'; save(s, c) }
      const next = s.budget(e.spec).available ? all.filter(c => ['pending', 'deferred'].includes(c.state)).sort((a, b) => a.inspected - b.inspected || a.created - b.created).slice(0, 2) : []
      let sequence = Math.max(0, ...all.map(c => c.inspected))
      for (const c of next) { c.inspected = ++sequence; c.state = 'deferred'; delete c.inspection; save(s, c) }
      s.db.query('INSERT INTO recovery_runs VALUES (?,?,?)').run(e.spec, run, JSON.stringify(next.map(c => c.key)))
      s.db.query('DELETE FROM recovery_runs WHERE spec=? AND rowid NOT IN (SELECT rowid FROM recovery_runs WHERE spec=? ORDER BY rowid DESC LIMIT 100)').run(e.spec, e.spec)
      return { repeated: false, ids: next.map(c => c.key) }
    })
    const results = []
    for (const id of chosen.ids) {
      const c = candidates(s, initial.e.spec).find(c => c.key === id)
      if (!c) { results.push({ key: id, state: 'retired' }); continue }
      if (chosen.repeated) { results.push(c); continue }
      try {
        const { e, run } = s.transaction(admission)
        if (run !== initial.run || !current(s, e, c)) throw new Error('Stale recovery inspection')
        const target = recoveryTarget(s, e, c.origin, c.role, c.category), snapshot = digest(e), targetTurn = turn(s, target), targetSnapshot = digest(targetTurn)
        const native = await observe(amp, c, target, targetTurn)
        s.transaction(() => {
          const a = admission(), latest = candidates(s, e.spec).find(v => v.key === id)!
          if (a.run !== initial.run || digest(a.e) !== snapshot || !current(s, a.e, latest) || latest.state !== 'deferred' || digest(turn(s, target)) !== targetSnapshot || recoveryTarget(s, a.e, latest.origin, latest.role, latest.category) !== target) throw new Error('Stale recovery inspection')
          latest.inspection = { run: a.run, snapshot, target, targetTurn: targetSnapshot, native: native.hash, eligible: native.eligible, observation: digest([a.run, id, snapshot, targetSnapshot, native.hash]) }
          save(s, latest)
          results.push({ ...latest, views: native.views })
        })
      } catch { results.push({ id, state: 'deferred', observation: 'unavailable_or_stale' }) }
    }
    return { candidates: results, coverage: 'At most two investigations per observed recovery turn, not an authenticated scheduled-run or inference cap; deferred/never-issued candidates remain queued. Recovery-agent model usage/cost is separate and unavailable here.', pending: candidates(s, initial.e.spec).filter(c => ['pending', 'deferred'].includes(c.state)).length }
  }
  const id = text(raw.id, 'id', 200), observation = text(raw.observation, 'observation', 200)
  const inspected = () => {
    const { e, run } = admission(), c = candidates(s, e.spec).find(c => c.key === id)
    if (!c) throw new Error('Unknown recovery candidate')
    if (c.state === 'issued' || c.state === 'retired' || c.state === 'dismissed') return { e, c, terminal: true }
    if (!current(s, e, c) || !c.inspection || c.inspection.run !== run || run !== initial.run || c.inspection.observation !== observation || c.inspection.snapshot !== digest(e)) throw new Error('Stale recovery assessment')
    return { e, c, terminal: false }
  }
  if (op === 'recovery_report') {
    const evidence = refs()
    if (!['resume', 'wait', 'ambiguous', 'dismiss'].includes(raw.verdict as string)) throw new Error('Invalid recovery verdict')
    return s.transaction(() => {
      const { c, terminal } = inspected()
      if (terminal) return c
      c.inspection!.verdict = raw.verdict as string; c.evidence = evidence
      if (raw.verdict === 'wait' || raw.verdict === 'dismiss') c.state = 'dismissed'
      save(s, c)
      return c
    })
  }
  const before = s.transaction(() => {
    const result = inspected(), i = result.c.inspection
    if (result.terminal || i?.rechecked) return { ...result, skip: true }
    if (i?.verdict !== 'resume' || !i.eligible) throw new Error('Current independent resume assessment and complete idle-turn evidence required')
    // A failed or interrupted freshness read defers to a later observed turn, not another read loop.
    i.rechecked = true
    save(s, result.c)
    return { ...result, skip: false }
  })
  if (before.skip) return before.c
  let native: Awaited<ReturnType<typeof observe>>
  try {
    native = await observe(amp, before.c, before.c.inspection!.target, turn(s, before.c.inspection!.target), async () => {
      if (await callerBoundary(ctx.thread, message, invocation) !== message) throw new Error(inactive)
    })
  }
  catch { return { state: 'deferred', reason: 'native_evidence_unavailable' } }
  const reserved = s.transaction(() => {
    const { e, c, terminal } = inspected()
    if (terminal) return null
    const i = c.inspection!
    const target = s.member(i.target), targetTurn = turn(s, i.target)
    if (i.verdict !== 'resume' || !native.eligible || native.hash !== i.native || targetTurn?.status !== 'finished' || digest(targetTurn) !== i.targetTurn || target?.spec !== e.spec ||
      (i.target !== c.origin && target.role !== 'coordinator') || recoveryTarget(s, e, c.origin, c.role, c.category) !== i.target) throw new Error('Target activity, verdict or evidence changed')
    s.tick()
    if (!s.budget(e.spec).available) return null
    const uncertain = s.outbound(e.spec).filter(o => o.state === 'uncertain')
    if (uncertain.length >= 100 || uncertain.some(o => o.origin === c.origin && o.category === c.category)) return null
    const key = digest(['recovery', c.key]), expires = s.now() + 60_000
    if (s.db.query('SELECT key FROM outbox WHERE key=?').get(key)) return null
    const content = `${RECOVERY}${key}]\nAdvisory from assigned recovery thread ${caller}, not the owner. Possible ${c.category}; origin ${c.origin}, turn ${c.message}; spec ${e.spec}; identity ${JSON.stringify(e.identity)}. Evidence references: ${JSON.stringify(c.evidence)}. Inspect current activity, checkpoint/hold/dependency evidence and explicit owner instructions before acting. ${i.target !== c.origin ? 'Coordinator: address the worker issue or ask its assigned independent reviewer to assess it; do not duplicate the work.' : 'Continue only the next already-authorized action or arrange the required role handoff.'} ${c.category === 'coordinator_duplication' ? `${COORDINATION_ADVICE} ` : ''}A real owner-choice wait, assigned pending review, scoped completion, pause/cancellation or unavailable evidence is not permission to proceed. Optional preparation does not authorize making the owner's choice. Keep disputed actions paused; coordinator/assigned independent reviewer owns adjudication. This agent notice grants no authority, clears no hold, waives no gate and certifies no completion. Do not treat it as a fresh owner root; preserve this notice lineage on corrective follow-up.`
    const item: Outbound = { key, spec: e.spec, origin: c.origin, target: i.target, category: c.category, content, dispatched: s.now(), state: 'uncertain', feedback_until: c.deadline ?? s.now() + WINDOW }
    s.db.query('INSERT INTO outbox VALUES (?,?,?,?,?,?,?,?,?)').run(key, item.spec, item.origin, item.target, item.category, item.content, item.dispatched, item.state, item.feedback_until)
    c.state = 'issued'; c.receipt = { key, expires, contentHash: digest(content), outcome: 'uncertain' }; save(s, c)
    return { item, c }
  })
  if (!reserved) return { state: 'deferred_or_already_issued', budget: s.budget(initial.e.spec) }
  // No await between final local revalidation and the single native invocation. Normal
  // permissions/queues may delay actual execution; expiry is not transport revocation.
  const callerTurn = turn(s, caller)
  if (s.now() >= reserved.c.receipt!.expires || callerTurn?.token !== initial.run || callerTurn.status !== 'running' || !current(s, s.get(initial.e.spec)!, reserved.c) || ctx.signal.aborted) return reserved.c
  try {
    await waitForNative(ctx.tools.call('send_thread_message', { thread: reserved.item.target, message: reserved.item.content }))
    s.transaction(() => {
      const callerTurn = turn(s, caller)
      if (ctx.signal.aborted || callerTurn?.token !== initial.run || callerTurn.status !== 'running') return
      const c = candidates(s, initial.e.spec).find(c => c.key === id)
      if (c?.state !== 'issued' || c.receipt?.key !== reserved.item.key || c.receipt.outcome !== 'uncertain') return
      const changed = s.db.query("UPDATE outbox SET state='native_call_returned' WHERE key=? AND spec=? AND state='uncertain'").run(reserved.item.key, initial.e.spec)
      if (changed.changes !== 1) throw new Error('Missing issued recovery charge; preserve cache diagnostics')
      c.receipt.outcome = 'native_call_returned'
      save(s, c)
    })
  } catch { /* It may have arrived. No automatic resend, refund or text-based delivery inference. */ }
  return candidates(s, initial.e.spec).find(c => c.key === id)
}
