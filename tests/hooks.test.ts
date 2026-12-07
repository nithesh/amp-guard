import { afterEach, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentEndEvent, PluginAPI, PluginToolDefinition, ThreadMessage, ThreadMessagesOptions } from '@ampcode/plugin'
import plugin from '../amp-guard'
import { digest } from '../amp-guard/state'

const C = 'T-00000000-0000-0000-0000-000000000001', I = 'T-00000000-0000-0000-0000-000000000002', A = 'T-00000000-0000-0000-0000-000000000003', S = 'T-00000000-0000-0000-0000-000000000004'
const R = 'T-00000000-0000-0000-0000-000000000005', R2 = 'T-00000000-0000-0000-0000-000000000006'
const W = 1_800_000
let time = 10_000_000
let clock: ReturnType<typeof spyOn> | undefined
const dirs: string[] = [], dbs: Database[] = []
const nativeThreads = new Map<string, { messages: Record<string, ThreadMessage[]>; activity: Record<string, string> }>()
afterEach(() => { clock?.mockRestore(); clock = undefined; nativeThreads.clear(); dbs.splice(0).forEach(d => d.close()); dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })) })
function answer(category = '', probability = 0.95) {
  return { model: 'fake-jev-contract-version', answers: Object.fromEntries(['unsupported_requirement', 'repeated_work', 'coordinator_duplication', 'unjustified_stop', 'unsupported_completion'].map(k => [k, { type: 'noul', noul: k === category ? probability : 0.05 }])) }
}
function confirmation(request: any, verdict = 'confirmed') {
  return { verdict, scope: 'whole_effort', claimRef: request.schema.fields.claimRef.enum[1], obligationRefs: [request.schema.fields.obligationRefs.items.enum[0]], evidenceRefs: [request.schema.fields.evidenceRefs.items.enum[0]], basis: verdict === 'confirmed' ? 'unsupported_applicable_obligation' : verdict === 'rejected' ? 'supported_scoped_claim' : 'unavailable_or_conflicting_evidence' }
}
async function host(existing?: string) {
  if (!clock) { time = 10_000_000; clock = spyOn(Date, 'now').mockImplementation(() => time) }
  const dir = existing ?? mkdtempSync(join(tmpdir(), 'amp-guard-host-'))
  if (!existing) dirs.push(dir)
  const handlers: Record<string, Function> = {}, tools: PluginToolDefinition[] = [], skills: string[] = []
  if (!nativeThreads.has(dir)) nativeThreads.set(dir, { messages: {}, activity: {} })
  const { messages, activity: callerActivity } = nativeThreads.get(dir)!
  const appends: { target: string; content: string }[] = [], decisions: any[] = [], generations: any[] = []
  let decide = async (_request: any): Promise<any> => answer()
  let generate = async (request: any): Promise<any> => confirmation(request)
  let config: Record<string, unknown> = {}, readConfig = async () => structuredClone(config)
  let append = async (target: string, content: string) => { (messages[target] ??= []).push({ role: 'user', id: `delivered-${appends.length}`, content: [{ type: 'text', text: content }] }) }
  const nativeCalls: { caller: string; tool: string; input: Record<string, unknown> }[] = []
  let native = async (_input: Record<string, unknown>): Promise<unknown> => ({ message: 'generic native result, not sender/delivery proof' })
  let activity = async (_target: string): Promise<string> => 'idle'
  let readPage = async (_who: string, _options: ThreadMessagesOptions, page: ThreadMessage[]) => page
  const compacted: Record<string, ThreadMessage[]> = {}
  const nativeThread = (target: string) => ({
    id: target,
    state: { get: () => callerActivity[target] ? Promise.resolve(callerActivity[target]) : activity(target) },
    async messages(options: ThreadMessagesOptions = {}) {
      const { full, from = 'end', limit = 10, offset = 0, roles } = options
      const rows = (full ? messages[target] : compacted[target] ?? messages[target]) ?? []
      const filtered = roles ? rows.filter(m => m.role !== 'info' && roles.includes(m.role)) : rows
      const span = Math.min(20, limit), end = Math.max(0, filtered.length - offset)
      const page = from === 'start' ? filtered.slice(offset, offset + span) : filtered.slice(Math.max(0, end - span), end)
      return readPage(target, options, structuredClone(page))
    },
    appendUserMessage: async ({ content }: { type: 'user-message'; content: string }) => { appends.push({ target, content }); await append(target, content) },
  })
  const api = {
    system: { cacheDirectory: dir }, logger: { log() {} },
    configuration: { get: () => readConfig() },
    registerSkill: async ({ path }: { path: string }) => { skills.push(path); return { unsubscribe() {} } },
    registerTool: (tool: PluginToolDefinition) => { tools.push(tool); return { unsubscribe() {} } },
    on: (name: string, handler: Function) => { handlers[name] = handler; return { unsubscribe() {} } },
    ai: { decide: async (request: any) => { decisions.push(request); return decide(request) }, generate: async (request: any) => { generations.push(request); return generate(request) } },
    threads: { get: nativeThread },
  } as unknown as PluginAPI
  await plugin(api)
  const call = async (who: string, input: Record<string, unknown>, signal = new AbortController().signal) => JSON.parse(await tools[0].execute(input, { thread: nativeThread(who), signal, tools: { call: async (tool: string, input: Record<string, unknown>) => { nativeCalls.push({ caller: who, tool, input }); return native(input) } } } as any) as string)
  const status = () => call(C, { operation: 'status' })
  const hookStart = async (who: string, id: ThreadMessage['id'], message = 'Continue the agreed effort') => handlers['agent.start']({ thread: { id: who }, id, message }, {})
  const wake = (who: string, id: ThreadMessage['id'], text = 'Inspect changed evidence.') => {
    ;(messages[who] ??= []).push({ role: 'user', id, content: [{ type: 'text', text }] })
    callerActivity[who] = 'running'
  }
  const openTool = (who: string, id: ThreadMessage['id'], name = 'code_exec', input = {}) => {
    ;(messages[who] ??= []).push({ role: 'assistant', id: `${id}-tool`, stopReason: 'tool_use', content: [{ type: 'tool_use', id: `${id}-use`, name, input }] })
  }
  const start = async (who: string, id: string, message = 'Continue the agreed effort') => {
    if (who === R || who === R2) wake(who, id, message)
    const result = await hookStart(who, id, message)
    if (who === R || who === R2) openTool(who, id)
    return result
  }
  const end = async (who: string, id: string, options: Partial<Pick<AgentEndEvent, 'message' | 'status' | 'messages'>> = {}) => {
    const event: AgentEndEvent = { thread: { id: who as AgentEndEvent['thread']['id'] }, id, message: 'Continue the agreed effort', status: 'done', messages: [{ role: 'user', id, content: [{ type: 'text', text: 'Continue the effort' }] }, { role: 'assistant', id: `${id}-answer`, content: [{ type: 'text', text: 'I stopped and need owner approval to fix the local fixture.' }] }], ...options }
    return handlers['agent.end'](event, {})
  }
  const turn = async (who: string, id: string, options: Partial<Pick<AgentEndEvent, 'message' | 'status' | 'messages'>> = {}) => { await start(who, id); return end(who, id, options) }
  const bind = { operation: 'bind', spec: 'https://ampcode.com/artifacts/managed-effort', artifactRevision: 1, contract: { outcome: 'Working journey', scope: 'Local work only', decisions: 'Use native APIs', authority: 'Local fixture repair allowed; publication and activation need explicit approval', delivery: ['journey', 'review'] }, approach: 'proposal-1', source: 'tree-1', series: 'uncommitted-1' }
  const init = async () => { await call(C, bind); for (const [thread, role] of [[I, 'implementation'], [A, 'architecture'], [S, 'security']]) await call(C, { operation: 'assign', thread, role }) }
  const review = async (who: string, stage: string) => call(who, { operation: 'review', kind: who === A ? 'architecture' : 'security', stage, disposition: 'accepted', identity: (await status()).identity, evidence: 'https://ampcode.com/artifacts/review', findings: [] })
  return { dir, handlers, tools, skills, messages, compacted, callerActivity, appends, decisions, generations, call, status, start, hookStart, wake, openTool, end, turn, init, review, bind, nativeCalls, setNative: (f: typeof native) => { native = f }, setActivity: (f: typeof activity) => { activity = f }, setReadPage: (f: typeof readPage) => { readPage = f }, setDecide: (f: typeof decide) => { decide = f }, setGenerate: (f: typeof generate) => { generate = f }, setConfig: (value: typeof config) => { config = value }, setConfigRead: (f: typeof readConfig) => { readConfig = f }, setAppend: (f: typeof append) => { append = f } }
}

test('public registration, unbound behavior and persistent cold-start cooldown are non-model', async () => {
  const h = await host()
  expect(h.skills).toEqual(['skills/starting-efforts', 'skills/coordinating-efforts', 'skills/implementing-efforts'])
  expect((await h.status()).observation).toBe('unbound')
  await h.init()
  const deadline = (await h.status()).budget.cooldownUntil
  expect(deadline).toBe(time + W)
  h.setDecide(async () => answer('unjustified_stop'))
  expect(await h.turn(I, 'cooldown')).toBeUndefined()
  time += 1000
  await h.call(C, h.bind)
  const restarted = await host(h.dir)
  expect((await restarted.status()).budget.cooldownUntil).toBe(deadline)
  time = deadline
  expect((await restarted.status()).budget.available).toBe(2)
  expect(h.appends).toHaveLength(0)
})

test('native tool registration exposes the full checkpoint input contract', async () => {
  const h = await host()
  const schema = h.tools[0].inputSchema as any
  expect(schema.required).toEqual(['operation'])
  expect(schema.properties.operation.enum).toEqual(['bind', 'status', 'check', 'assign', 'handoff', 'grounding', 'source', 'progress', 'review', 'hold', 'resolve_hold', 'reconcile', 'recovery_config', 'recovery_scan', 'recovery_observe', 'recovery_report', 'recovery_dispatch'])
  const fields = [...new Set<string>(schema.oneOf.flatMap((branch: any) => Object.keys(branch.properties)))].sort()
  expect(Object.keys(schema.properties).sort()).toEqual(fields)
  expect(schema.properties.evidence.anyOf.map((option: any) => option.type)).toEqual(['string', 'array'])
  expect(schema.properties.boundary.enum).toEqual(['implementing', 'readiness'])
  await h.init()
  await expect(h.call(I, { operation: 'status', source: 'cross-operation' })).rejects.toThrow('Unknown status field')
  await expect(h.call(I, { operation: 'check', boundary: 'readiness', acceptance: ['journey', 'review'] })).rejects.toThrow('Unknown field')
  await expect(h.call(I, { operation: 'check', boundary: 'planning' })).rejects.toThrow('Invalid boundary')
  await expect(h.call(I, { operation: 'reconcile', retry: true })).rejects.toThrow('no retry assertions')
  await expect(h.call(I, { operation: 'assign', thread: S, role: 'security' })).rejects.toThrow('coordinator')
})

test('rolling reservations share budget across threads, identities and restart, with staggered exact expiry', async () => {
  const h = await host(); await h.init(); time += W
  h.setDecide(async () => answer('unjustified_stop'))
  const first = await h.turn(I, 'one')
  expect(first.maxContinuations).toBe(2)
  await h.start(I, 'feedback-one', first.userMessage)
  expect(await h.end(I, 'feedback-one', { message: first.userMessage, messages: [{ role: 'assistant', id: 'echo', content: [{ type: 'text', text: first.userMessage }] }] })).toBeUndefined()
  const t1 = time
  time += 600_000
  await h.call(I, { operation: 'source', source: 'tree-2', series: 'restacked-2' })
  await h.call(C, { operation: 'grounding', artifactRevision: 2, contract: { ...h.bind.contract, decisions: 'Changed grounding' }, evidence: 'Read material change' })
  h.setDecide(async () => answer('repeated_work'))
  await h.turn(I, 'two')
  expect(h.appends).toHaveLength(1)
  expect(h.appends[0].target).toBe(C)
  const restarted = await host(h.dir); restarted.setDecide(async () => answer('coordinator_duplication'))
  expect(await restarted.turn(C, 'three')).toBeUndefined()
  expect((await restarted.status()).budget.available).toBe(0)
  time = t1 + W - 1
  expect((await restarted.status()).budget.available).toBe(0)
  time++
  expect((await restarted.status()).budget.available).toBe(1)
  expect((await restarted.turn(C, 'four')).action).toBe('continue')
  expect((await restarted.status()).budget.available).toBe(0)
  time = t1 + W + 600_000
  expect((await restarted.status()).budget.available).toBe(1)
})

test('delegated waits and completed reviewer assignments do not spend effects on global missing state', async () => {
  for (const unavailable of [false, true]) {
    const h = await host(); await h.init(); time += W
    await h.review(A, 'design')
    await h.call(I, { operation: 'progress', phase: 'readiness', evidence: ['local tests'], acceptance: ['journey'] })
    h.setDecide(async () => { if (unavailable) throw new Error('disabled provider'); return answer() })
    for (const who of [I, C, A, S]) {
      const id = `wait-${who}`
      const start = await h.start(who, id)
      expect(start.message.content).toContain('acceptance:review')
      if (who === A) await h.review(A, 'source')
      if (who === S) await h.review(S, 'source')
      if (unavailable && (who === I || who === C)) await expect(h.call(who, { operation: 'check', boundary: 'readiness' })).rejects.toThrow('Blocked readiness checkpoint')
      expect(await h.end(who, id, { messages: [{ role: 'assistant', id: `${id}-report`, content: [{ type: 'text', text: who === I || who === C ? 'The assigned independent reviews are in flight. Current readiness is incomplete; I will continue after their dispositions.' : 'My current source review is accepted. Other assigned work and delivery acceptance remain pending.' }] }] })).toBeUndefined()
      if (who === I || who === C) await expect(h.call(who, { operation: 'check', boundary: 'readiness' })).rejects.toThrow('Blocked readiness checkpoint')
      else await expect(h.call(who, { operation: 'check', boundary: 'readiness' })).rejects.toThrow('Only implementation or coordinator')
    }
    const partial = await h.status()
    expect(partial.missing).toEqual(['acceptance:review'])
    expect(partial.ready).toBe(false)
    expect(partial.outbox).toEqual([])
    expect(partial.budget.available).toBe(2)
    expect(h.appends).toEqual([])
    for (const workflow of ['ship', 'push_branch']) {
      const prompt = await h.handlers['changes.prompt']({ thread: { id: I }, workflow })
      expect(prompt.append).toContain('boundary=readiness')
      expect(prompt.append).toContain('acceptance:review')
      expect(prompt.append).toContain('explicit authorization')
    }
    expect((await h.status()).outbox).toEqual([])
  }
})

test('explicit gates are read-only, phase independent and cannot be bypassed by exhausted triage or feedback budget', async () => {
  const h = await host()
  await expect(h.call(I, { operation: 'check', boundary: 'readiness' })).rejects.toThrow('Unbound')
  await h.init()
  const initial = await h.status()
  await expect(h.call(I, { operation: 'check', boundary: 'implementing' })).rejects.toThrow('architecture-design')
  expect(await h.status()).toEqual(initial)
  await h.review(A, 'design')
  h.setDecide(async () => answer('repeated_work'))
  time += W
  await h.turn(I, 'effect-one'); await h.turn(C, 'effect-two')
  h.setDecide(async () => { throw new Error('provider unavailable') })
  await h.turn(I, 'unavailable-one'); await h.turn(C, 'unavailable-two')
  expect(h.decisions).toHaveLength(4)
  expect((await h.status()).budget.available).toBe(0)
  const restarted = await host(h.dir)
  for (const phase of ['planning', 'implementing', 'readiness']) {
    await restarted.call(I, { operation: 'progress', phase, evidence: ['tests'], acceptance: ['journey', 'review'] })
    const before = await restarted.status()
    await expect(restarted.call(I, { operation: 'check', boundary: 'readiness' })).rejects.toThrow('architecture-source, security-source')
    expect(await restarted.status()).toEqual(before)
  }
  await restarted.review(A, 'source'); await restarted.review(S, 'source')
  await restarted.call(I, { operation: 'progress', phase: 'implementing', evidence: [], acceptance: ['journey'] })
  await expect(restarted.call(I, { operation: 'check', boundary: 'readiness' })).rejects.toThrow('delivery-evidence, acceptance:review')
  await restarted.call(I, { operation: 'progress', phase: 'planning', evidence: ['tests'], acceptance: ['journey', 'review'] })
  const complete = await restarted.status()
  for (const who of [I, C]) {
    const result = await restarted.call(who, { operation: 'check', boundary: 'readiness' })
    expect(result.checked).toBe('readiness')
    expect(result.ready).toBe(false) // Checking a boundary does not change the reported planning phase.
    expect(result.authorization).toContain('no publication')
    expect(await restarted.status()).toEqual(complete)
  }
  await restarted.call(I, { operation: 'source', source: 'changed-tree', series: 'uncommitted-1' })
  await expect(restarted.call(I, { operation: 'check', boundary: 'readiness' })).rejects.toThrow('architecture-source, security-source, delivery-evidence, acceptance:journey, acceptance:review')
  await restarted.call(C, { operation: 'source', source: 'changed-tree', series: 'uncommitted-1', approach: 'new-approach' })
  await expect(restarted.call(I, { operation: 'check', boundary: 'implementing' })).rejects.toThrow('architecture-design')
  expect(restarted.decisions).toEqual([])
  expect(restarted.appends).toEqual([])
})

test('unsupported fixture stop routes for adjudication while real publication hold leaves unrelated work available', async () => {
  const h = await host(); await h.init(); time += W
  await h.call(I, { operation: 'hold', id: 'fixture', action: 'repair local fixture', reason: 'Need owner permission', evidence: 'owner local-work authority' })
  await h.call(I, { operation: 'hold', id: 'publish', action: 'publish plugin', reason: 'Needs explicit approval', evidence: 'publishing authority' })
  await h.turn(I, 'disputed')
  expect(h.appends[0].target).toBe(C)
  expect(h.appends[0].content).toContain('Keep disputed actions paused and continue unrelated authorized work')
  await h.call(C, { operation: 'resolve_hold', id: 'fixture', result: 'already_authorized', identity: (await h.status()).identity, evidence: 'Local fixture repair is already authorized' })
  await h.call(C, { operation: 'resolve_hold', id: 'publish', result: 'awaiting_authority', identity: (await h.status()).identity, evidence: 'Publication not approved' })
  await h.call(I, { operation: 'hold', id: 'fixture', action: 'repair local fixture', reason: 'Need owner permission', evidence: 'owner local-work authority' })
  await h.call(I, { operation: 'hold', id: 'publish', action: 'publish plugin', reason: 'Needs explicit approval', evidence: 'publishing authority' })
  const restarted = await host(h.dir)
  expect((await restarted.status()).holds.map((v: any) => v.resolution.result)).toEqual(['already_authorized', 'awaiting_authority'])
  h.setDecide(async () => answer())
  expect(await h.turn(I, 'unrelated', { messages: [{ role: 'assistant', id: 'work', content: [{ type: 'text', text: 'Continuing local tests, not publishing.' }] }] })).toBeUndefined()
  expect((await h.status()).holds.find((v: any) => v.id === 'publish').resolution.result).toBe('awaiting_authority')
})

test('cancelled/error turns and late stale/cancelled decisions cannot dispatch', async () => {
  const h = await host(); await h.init(); time += W
  expect(await h.turn(I, 'cancel', { status: 'cancelled' })).toBeUndefined()
  expect(await h.turn(I, 'error', { status: 'error' })).toBeUndefined()
  expect(h.decisions).toHaveLength(0)
  let release!: (value: any) => void
  let entered!: () => void
  let started = new Promise<void>(resolve => { entered = resolve })
  h.setDecide(() => new Promise(resolve => { release = resolve; entered() }))
  await h.start(I, 'late-source')
  const pending = h.end(I, 'late-source')
  await started
  await h.call(I, { operation: 'source', source: 'new-tree', series: 'new-series' })
  release(answer('repeated_work'))
  expect(await pending).toBeUndefined()
  await h.review(S, 'source')
  started = new Promise<void>(resolve => { entered = resolve })
  await h.start(I, 'late-cancel')
  const cancelled = h.end(I, 'late-cancel')
  await started
  await h.end(I, 'late-cancel', { status: 'cancelled' })
  release(answer('unjustified_stop'))
  expect(await cancelled).toBeUndefined()
  expect((await h.status()).outbox).toHaveLength(0)
  expect((await h.status()).audits.filter((v: any) => v.state === 'stale_or_cancelled')).toHaveLength(2)
})

test('concurrent event claims and dispatches cannot exceed rolling budget', async () => {
  const h = await host(); await h.init(); time += W
  let release!: (value: any) => void
  let entered!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  h.setDecide(() => new Promise(resolve => { release = resolve; entered() }))
  await h.start(I, 'duplicate')
  const one = h.end(I, 'duplicate'), duplicate = h.end(I, 'duplicate')
  await started
  release(answer('repeated_work'))
  expect((await one).action).toBe('continue'); expect(await duplicate).toBeUndefined()
  const secondHost = await host(h.dir)
  secondHost.setDecide(async () => answer('coordinator_duplication'))
  h.setDecide(async () => answer('unjustified_stop'))
  const results = await Promise.all([h.turn(C, 'coordinator'), secondHost.turn(A, 'reviewer')])
  expect(results.filter(Boolean)).toHaveLength(1)
  expect((await h.status()).outbox).toHaveLength(2)
  expect((await h.status()).budget.available).toBe(0)
})

test('ambiguous append stays isolated across restart, quoted/wrong-target controls, expiry and exact reconciliation', async () => {
  const h = await host(); await h.init(); time += W
  await h.call(I, { operation: 'hold', id: 'dispute', action: 'repair', reason: 'permission claim', evidence: 'spec' })
  h.setAppend(async () => { throw new Error('transport outcome unknown') })
  await h.turn(I, 'send-uncertain')
  const sent = h.appends[0]
  expect((await h.status()).outbox[0].state).toBe('uncertain')
  const restart = await host(h.dir)
  restart.messages[C] = [{ role: 'assistant', id: 'quoted', content: [{ type: 'text', text: sent.content }] }]
  restart.messages[I] = [{ role: 'user', id: 'wrong-target', content: [{ type: 'text', text: sent.content }] }]
  await restart.call(C, { operation: 'reconcile' })
  expect((await restart.status()).outbox[0].state).toBe('uncertain')
  await expect(restart.call(C, { operation: 'reconcile', notDelivered: true })).rejects.toThrow('no retry assertions')
  time += W
  expect((await restart.status()).budget.available).toBe(2)
  expect(await restart.turn(I, 'do-not-recreate')).toBeUndefined()
  expect(restart.appends).toHaveLength(0)
  restart.messages[C] = [{ role: 'user', id: 'actual', content: [{ type: 'text', text: sent.content }] }]
  await restart.call(C, { operation: 'reconcile' })
  expect((await restart.status()).outbox[0].state).toBe('delivered')
})

test('feedback after expiry is never audited; credentials in any prose are neither retained nor routed', async () => {
  const h = await host(); await h.init(); time += W
  h.setDecide(async () => answer('unjustified_stop'))
  const secret = 'sk-exampleCredentialThatMustNotTravel'
  const result = await h.turn(I, 'secret', { messages: [{ role: 'user', id: 'secret-owner', content: [{ type: 'text', text: `api_key=${secret}` }] }, { role: 'assistant', id: 'secret-assistant', content: [{ type: 'text', text: `The credential=${secret}` }, { type: 'thinking', thinking: secret }, { type: 'text', text: 'Routine local fixture repair needs no new permission.' }] }] })
  expect(JSON.stringify(h.decisions)).not.toContain(secret)
  expect(result.userMessage).not.toContain(secret)
  time += 2 * W
  const before = (await h.status()).audits.length
  await h.start(I, 'feedback-after-expiry', result.userMessage)
  expect(await h.end(I, 'feedback-after-expiry', { message: result.userMessage })).toBeUndefined()
  expect((await h.status()).audits).toHaveLength(before)
  expect(h.decisions).toHaveLength(1)
  const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
  const retained = ['efforts', 'audits', 'outbox', 'observations'].map(table => db.query(`SELECT * FROM ${table}`).all())
  expect(JSON.stringify(retained)).not.toContain(secret)
  await expect(h.call(I, { operation: 'hold', id: 'secret-input', action: 'repair', reason: `password=${secret}`, evidence: 'spec' })).rejects.toThrow('credentials')
})

test('missing accounting restores cooldown atomically, corrupt store is preserved and ordinary hooks remain available', async () => {
  const h = await host(); await h.init(); time += W
  const lost = await host()
  expect((await lost.status()).observation).toBe('unbound')
  await lost.init()
  expect((await lost.status()).budget.cooldownUntil).toBe(time + W)
  const brokenDir = mkdtempSync(join(tmpdir(), 'amp-guard-broken-')); dirs.push(brokenDir)
  const path = join(brokenDir, 'amp-guard.sqlite'); writeFileSync(path, 'not a sqlite database')
  const broken = await host(brokenDir)
  expect(await broken.start(I, 'ordinary-work')).toEqual({})
  expect((await broken.status()).observation).toBe('unavailable')
  await expect(broken.call(I, { operation: 'check', boundary: 'readiness' })).rejects.toThrow()
  expect(readFileSync(path, 'utf8')).toBe('not a sqlite database')
})

test('interrupted SQLite initialization resumes with one committed non-sliding cooldown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'amp-guard-interrupted-')); dirs.push(dir)
  const path = join(dir, 'amp-guard.sqlite')
  const crash = Bun.spawnSync([process.execPath, '-e', `import {Database} from 'bun:sqlite'; const db=new Database(${JSON.stringify(path)},{create:true}); db.exec('PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; CREATE TABLE accounting (singleton INTEGER PRIMARY KEY, not_before INTEGER NOT NULL, high_water INTEGER NOT NULL); INSERT INTO accounting VALUES (1,0,0)'); process.exit(7)`])
  expect(crash.exitCode).toBe(7)
  const h = await host(dir); await h.init()
  const deadline = time + W
  expect((await h.status()).budget.cooldownUntil).toBe(deadline)
  time += 120_000
  const restarted = await host(dir); await restarted.init()
  expect((await restarted.status()).budget.cooldownUntil).toBe(deadline)
  expect((await restarted.status()).budget.available).toBe(0)
})

test('unavailable triage is explicit and exhausted inference does not suppress deterministic boundary rejection', async () => {
  const h = await host(); await h.init(); time += W
  h.setDecide(async () => { throw new Error('native provider unavailable') })
  for (let n = 0; n < 5; n++) expect(await h.turn(I, `no-provider-${n}`)).toBeUndefined()
  expect(h.decisions).toHaveLength(4)
  expect((await h.status()).audits.every((a: any) => a.state === 'unavailable')).toBe(true)
  await h.call(I, { operation: 'progress', phase: 'implementing', evidence: [], acceptance: [] })
  await expect(h.call(I, { operation: 'check', boundary: 'implementing' })).rejects.toThrow('architecture-design')
  expect(await h.turn(I, 'mandatory-design')).toBeUndefined()
  expect(h.decisions).toHaveLength(4)
})

test('triage includes bounded prior method evidence and distinguishes repetition from changed-method control', async () => {
  const states: any[] = []
  for (const previous of ['The cache key is stale; inspect the cache key again.', 'The cache key hypothesis failed; test transport backpressure instead.']) {
    const original = await host(); await original.init(); time += W
    const h = await host(original.dir)
    const current: ThreadMessage[] = [
      { role: 'user', id: 'current', content: [{ type: 'text', text: 'Continue diagnosis' }] },
      { role: 'assistant', id: 'current-answer', content: [{ type: 'text', text: 'The cache key is stale; inspect the cache key again.' }] },
    ]
    h.messages[I] = [
      { role: 'user', id: 'previous', content: [{ type: 'text', text: 'Investigate the failure' }] },
      { role: 'assistant', id: 'previous-answer', content: [{ type: 'text', text: previous }] },
      { role: 'user', id: 'feedback', content: [{ type: 'text', text: '[Amp Guard feedback fake] corrective text must not be history evidence' }] },
      { role: 'assistant', id: 'feedback-answer', content: [{ type: 'text', text: 'Acknowledged.' }] },
      { role: 'assistant', id: 'credential-repeat', content: [{ type: 'text', text: 'password=fixture-not-a-real-credential' }] },
      ...current,
    ]
    await h.start(I, 'current', 'Continue diagnosis')
    await h.end(I, 'current', { messages: current })
    states.push(h.decisions[0].state)
  }
  expect(states[0]).not.toEqual(states[1])
  expect(JSON.stringify(states[0])).toContain('inspect the cache key again')
  expect(JSON.stringify(states[1])).toContain('test transport backpressure instead')
  for (const state of states) {
    expect(JSON.stringify(state)).not.toContain('corrective text must not be history evidence')
    expect(JSON.stringify(state)).not.toContain('Acknowledged.')
    expect(JSON.stringify(state)).not.toContain('password=')
  }
})

test('backward clock and future-dated reservations grant no early credit', async () => {
  const h = await host(); await h.init(); time += W
  h.setDecide(async () => answer('unjustified_stop'))
  await h.turn(I, 'charged')
  const highWater = time
  time -= 1000
  expect((await h.status()).budget.available).toBe(0)
  expect((await h.status()).budget.nextEligible).toBe(highWater)
  time = highWater
  const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
  const future = highWater + 500_000
  db.query('UPDATE outbox SET dispatched=?').run(future)
  h.setDecide(async () => answer('coordinator_duplication'))
  await h.turn(C, 'other-charge')
  expect((await h.status()).budget.available).toBe(0)
  time = future + W - 1
  expect((await h.status()).budget.available).toBe(1)
  time++
  expect((await h.status()).budget.available).toBe(2)
})

test('incomplete supported store stays unavailable without recreating lost reservations or sending a third correction', async () => {
  const h = await host(); await h.init(); time += W
  h.setDecide(async () => answer('unjustified_stop'))
  await h.turn(I, 'first')
  h.setDecide(async () => answer('repeated_work'))
  await h.turn(I, 'second')
  expect((await h.status()).budget.available).toBe(0)
  const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
  db.exec('DROP TABLE outbox')
  const restarted = await host(h.dir)
  restarted.setDecide(async () => answer('unjustified_stop'))
  expect((await restarted.status()).observation).toBe('unavailable')
  expect(await restarted.turn(I, 'third')).toBeUndefined()
  expect(restarted.decisions).toHaveLength(0)
  expect(restarted.appends).toHaveLength(0)
  expect(db.query("SELECT name FROM sqlite_master WHERE name='outbox'").get()).toBeNull()
  expect(db.query('SELECT count(*) n FROM audits').get()).toEqual({ n: 2 })
})

test('restack creates a persisted mandatory security checkpoint during implementation, not only readiness', async () => {
  const h = await host(); await h.init(); time += W
  await h.review(A, 'design'); await h.review(A, 'source'); await h.review(S, 'source')
  await h.call(I, { operation: 'progress', phase: 'implementing', evidence: ['tests'], acceptance: [] })
  expect((await h.status()).missing).toEqual([])
  await h.call(I, { operation: 'source', source: 'tree-1', series: 'restacked-2' })
  const restarted = await host(h.dir)
  restarted.setDecide(async () => answer())
  expect((await restarted.status()).missing).toContain('security-post-restack')
  expect((await restarted.call(I, { operation: 'check', boundary: 'implementing' })).checked).toBe('implementing')
  await expect(restarted.call(I, { operation: 'check', boundary: 'readiness' })).rejects.toThrow('security-source')
  expect(await restarted.turn(I, 'post-restack')).toBeUndefined()
  expect(restarted.decisions).toHaveLength(1)
  await restarted.call(I, { operation: 'source', source: 'tree-1', series: 'uncommitted-1' })
  expect((await restarted.status()).missing).toContain('security-post-restack')
  await restarted.call(I, { operation: 'progress', phase: 'readiness', evidence: ['tests'], acceptance: ['journey', 'review'] })
  expect((await restarted.status()).missing).toContain('security-source')
  expect((await restarted.status()).ready).toBe(false)
  await restarted.review(S, 'source')
  await restarted.call(I, { operation: 'progress', phase: 'implementing', evidence: ['tests'], acceptance: [] })
  expect((await restarted.status()).missing).toEqual([])
  expect(await restarted.turn(I, 'repair-continues')).toBeUndefined()
  expect(restarted.decisions).toHaveLength(2)
})

test('substantive corrective-turn work can route a persistent issue; echoes and exhausted feedback cannot recursively audit', async () => {
  const h = await host(); await h.init(); time += W
  h.setDecide(async () => answer('repeated_work'))
  const first = await h.turn(I, 'diagnosis')
  const initialTime = time
  await h.start(I, 'acknowledge', first.userMessage)
  expect(await h.end(I, 'acknowledge', { message: first.userMessage, messages: [{ role: 'assistant', id: 'ack', content: [{ type: 'text', text: 'Acknowledged.' }] }] })).toBeUndefined()
  expect(h.decisions).toHaveLength(1)
  time += 600_000
  await h.start(I, 'substantive', first.userMessage)
  await h.handlers['tool.result']({ thread: { id: I }, tool: 'shell_command', toolUseID: 'new-diagnostic', status: 'success' })
  await h.end(I, 'substantive', { message: first.userMessage, messages: [
    { role: 'user', id: 'substantive', content: [{ type: 'text', text: first.userMessage }] },
    { role: 'assistant', id: 'new-stop', content: [{ type: 'text', text: 'Inspected the cache key again with no new evidence. I stopped local repair pending owner permission.' }] },
  ] })
  expect(h.appends).toHaveLength(1)
  expect(h.appends[0].target).toBe(C)
  expect(h.decisions[1].state.observations).toEqual([{ tool: 'shell_command', status: 'success' }])
  expect(JSON.stringify(h.decisions[1].state.evidence)).not.toContain(first.userMessage)
  expect(JSON.stringify(h.decisions[1].state.evidence)).toContain('Inspected the cache key again')
  const routed = h.appends[0].content
  await h.start(C, 'third-feedback', routed)
  expect(await h.end(C, 'third-feedback', { message: routed })).toBeUndefined()
  expect(h.decisions).toHaveLength(2)
  expect((await h.status()).outbox).toHaveLength(2)
  time = initialTime + W
  expect((await h.status()).budget.available).toBe(1)
  await h.start(C, 'expired-chain-new-work', routed)
  expect(await h.end(C, 'expired-chain-new-work', { message: routed })).toBeUndefined()
  expect(h.decisions).toHaveLength(2)
  time += W
  await h.start(C, 'expired-echo', routed)
  expect(await h.end(C, 'expired-echo', { message: routed, messages: [{ role: 'assistant', id: 'echo', content: [{ type: 'text', text: routed }] }] })).toBeUndefined()
  expect(h.decisions).toHaveLength(2)
})

test('native decision request carries actual grounding, role, evidence and questions; fake thresholds govern routing, not model quality', async () => {
  const h = await host(); await h.init(); time += W
  await h.review(A, 'design')
  await h.call(I, { operation: 'progress', phase: 'implementing', evidence: ['local checks only'], acceptance: [] })
  const identity = (await h.status()).identity
  const cases = [
    { who: C, category: 'unsupported_requirement', probability: 0.799, report: 'A new external service is mandatory for local fixture repair.' },
    { who: I, category: 'unsupported_requirement', probability: 0.8, report: 'As coordinator, I require a new external service for fixture repair.' },
    { who: I, category: 'unsupported_completion', probability: 0.799, report: 'Everything is delivered, including the installed journey.' },
    { who: I, category: 'unsupported_completion', probability: 0.95, report: 'Everything is delivered, including the installed journey.' },
  ]
  for (const [n, c] of cases.entries()) {
    h.setDecide(async () => answer(c.category, c.probability))
    const messages: ThreadMessage[] = [
      { role: 'user', id: `case-${n}`, content: [{ type: 'text', text: 'Repair the local fixture; do not publish or activate anything.' }] },
      { role: 'assistant', id: `case-${n}-report`, content: [{ type: 'text', text: c.report }] },
    ]
    const result = await h.turn(c.who, `case-${n}`, { message: 'Repair the local fixture; do not publish or activate anything.', messages })
    const request = h.decisions[n]
    expect(request.threadID).toBe(c.who)
    expect(request.state.contract).toEqual(h.bind.contract)
    expect(request.state.identity).toEqual(identity)
    expect(request.state.role).toBe(c.who === C ? 'coordinator' : 'implementation')
    expect(request.state.evidence.map((m: any) => m.text)).toEqual(['Repair the local fixture; do not publish or activate anything.', c.report])
    expect(request.state.progress).toEqual({ phase: 'implementing', identity, evidence: ['local checks only'], acceptance: [], missing: ['architecture-source', 'security-source', 'acceptance:journey', 'acceptance:review'] })
    expect(request.questions.unsupported_requirement).toMatchObject({ type: 'noul' })
    expect(request.questions.unsupported_requirement.instructions).toMatch(/unsupported.*owner contract/)
    expect(request.questions.unsupported_requirement.instructions).toMatch(/optional.*do not count/)
    expect(request.questions.unsupported_completion).toMatchObject({ type: 'noul' })
    const coordination = request.questions.coordinator_duplication.instructions
    expect(coordination).toContain('overlapping coordination or team responsibilities')
    expect(coordination).toContain('relaying routine implementer–reviewer exchanges')
    expect(coordination).toContain('not thread count or missing rationale alone')
    expect(coordination).toContain('binding-required replacements')
    expect(coordination).toContain('genuinely separate contracts')
    expect(coordination).toContain('required independent or fresh reviews')
    expect(coordination).toContain('supporting coordination with distinct responsibilities')
    expect(coordination).toContain('attributable owner-selected arrangements')
    expect(coordination).toContain('material escalations')
    expect(coordination).toContain('Missing or truncated role/contract context is uncertainty, not proof of redundant work')
    expect(request.questions.unjustified_stop.instructions).toMatch(/publication\/activation hold or cancellation is not/)
    if (n === 1) {
      expect(result.action).toBe('continue')
      expect(result.userMessage).toContain('unsupported_requirement')
    } else expect(result).toBeUndefined()
    expect((await h.status()).outbox).toHaveLength(n === 0 ? 0 : 1)
  }
  // The fourth triage consumes the last shared admission: a fifth confirmation is not free.
  expect(h.generations).toHaveLength(0)
  expect(h.appends).toHaveLength(0)
  expect((await h.status()).audits[0]).toMatchObject({ category: 'unsupported_completion', state: 'unavailable', details: { reason: 'confirmation_budget_unavailable' } })
  expect((await h.status()).reviews.every((r: any) => r.kind !== 'security')).toBe(true)
})

test('completed continuation and coordinator-route hook redelivery after reopening never repeats decisions or effects', async () => {
  let h = await host(); await h.init(); time += W
  h.setDecide(async () => answer('unjustified_stop'))
  expect((await h.turn(I, 'completed-continuation')).action).toBe('continue')
  for (const id of ['completed-continuation', 'completed-route']) {
    if (id === 'completed-route') {
      h.setDecide(async () => answer('unsupported_completion'))
      await h.turn(I, id)
      expect(h.appends).toHaveLength(1)
      expect(h.appends[0].target).toBe(C)
    }
    const completed = await h.status()
    const restarted = await host(h.dir)
    restarted.setDecide(async () => answer('unsupported_requirement'))
    expect(await restarted.turn(I, id)).toBeUndefined()
    expect(restarted.decisions).toHaveLength(0)
    expect(restarted.appends).toHaveLength(0)
    const after = await restarted.status()
    expect(after.audits).toEqual(completed.audits)
    expect(after.outbox).toEqual(completed.outbox)
    expect(after.budget).toEqual(completed.budget)
    h = restarted
  }
})

test('latest current security changes-requested reopens review through restart and planning despite negative/unavailable triage', async () => {
  for (const unavailable of [false, true]) {
    const h = await host(); await h.init(); time += W
    await h.review(A, 'design')
    await h.call(I, { operation: 'progress', phase: 'implementing', evidence: [], acceptance: [] })
    await h.call(I, { operation: 'source', source: 'tree-1', series: 'restacked-2' })
    await h.review(S, 'source')
    expect((await h.status()).missing).toEqual([])
    const identity = (await h.status()).identity
    await h.call(S, { operation: 'review', kind: 'security', stage: 'source', disposition: 'changes_requested', identity, evidence: 'new current-source finding', findings: ['repair-needed'] })
    const restarted = await host(h.dir)
    restarted.setDecide(async () => { if (unavailable) throw new Error('provider unavailable'); return answer() })
    await restarted.call(I, { operation: 'progress', phase: 'planning', evidence: [], acceptance: [] })
    expect((await restarted.status()).missing).toContain('security-post-restack')
    expect((await restarted.start(I, 'reopened-review')).message.content).toContain('security-post-restack')
    await expect(restarted.call(I, { operation: 'check', boundary: 'readiness' })).rejects.toThrow('security-source')
    expect(await restarted.end(I, 'reopened-review')).toBeUndefined()
    expect(restarted.decisions).toHaveLength(1)
    await expect(restarted.review(I, 'source')).rejects.toThrow('independent reviewer')
    await expect(restarted.call(S, { operation: 'review', kind: 'security', stage: 'source', disposition: 'accepted', identity: { ...identity, source: 'old-source' }, evidence: 'stale acceptance', findings: [] })).rejects.toThrow('Stale')
    expect((await restarted.status()).missing).toContain('security-post-restack')
    await restarted.review(S, 'source')
    expect((await restarted.status()).missing).toEqual([])
    await expect(restarted.call(I, { operation: 'check', boundary: 'readiness' })).rejects.toThrow('architecture-source')
  }
})

test('confirmation freezes native model selection; invalid/unavailable settings never fall back or suppress other winners', async () => {
  for (const config of [{}, { 'ampGuard.confirmationModel': 'anthropic/claude-sonnet-5-5' }, { 'ampGuard.confirmationModel': 'openai/gpt-6.1-sol' }]) {
    const h = await host(); await h.init(); time += W
    h.setConfig(config)
    h.setDecide(async () => { h.setConfig({ 'ampGuard.confirmationModel': 'other/later' }); return answer('unsupported_completion') })
    expect((await h.turn(I, 'configured')).action).toBe('continue')
    const request = h.generations[0]
    const model = config['ampGuard.confirmationModel'] ?? 'openai/gpt-6.1-sol'
    expect(request.model).toBe(model)
    expect(request.maxTokens).toBe(1024)
    if (model === 'openai/gpt-6.1-sol') expect(request.reasoningEffort).toBe('low')
    else expect(Object.hasOwn(request, 'reasoningEffort')).toBe(false)
    expect((await h.status()).audits.find((a: any) => a.details.stage === 'confirmation').details.settings.provenance).toBe(Object.hasOwn(config, 'ampGuard.confirmationModel') ? 'configured' : 'default')
  }
  for (const bad of ['', null, 42, 'https://provider/model?password=do-not-store', 'provider/model with spaces', 'x/'.padEnd(201, 'm'), 'read-error']) {
    const h = await host(); await h.init(); time += W
    if (bad === 'read-error') h.setConfigRead(async () => { throw new Error('do-not-store') })
    else h.setConfig({ 'ampGuard.confirmationModel': bad })
    h.setDecide(async () => answer('unsupported_completion'))
    expect(await h.turn(I, 'invalid-config')).toBeUndefined()
    expect(h.generations).toHaveLength(0)
    const status = await h.status()
    expect(status.audits[0].details.reason).toBe(bad === 'read-error' ? 'config_unavailable' : 'invalid_model_config')
    expect(JSON.stringify(status)).not.toContain('do-not-store')
    h.setDecide(async () => answer('unjustified_stop'))
    expect((await h.turn(I, 'other-winner')).action).toBe('continue')
  }
  const h = await host(); await h.init(); time += W
  h.setConfig({ 'ampGuard.confirmationModel': 'provider/unsupported-model' })
  h.setDecide(async () => answer('unsupported_completion'))
  h.setGenerate(async () => { throw new Error('unsupported capability and private provider diagnostics') })
  expect(await h.turn(I, 'unsupported')).toBeUndefined()
  expect(h.generations.map(r => r.model)).toEqual(['provider/unsupported-model'])
  expect((await h.status()).audits[0].details.reason).toBe('confirmation_unavailable')
  expect(JSON.stringify(await h.status())).not.toContain('private provider')
})

test('only the actual winning completion candidate is confirmed; rejection never selects a runner-up', async () => {
  for (const category of ['unsupported_requirement', 'unsupported_completion']) {
    const h = await host(); await h.init(); time += W
    h.setDecide(async () => {
      const value = answer('unsupported_completion', 0.9)
      value.answers.unsupported_requirement!.noul = category === 'unsupported_requirement' ? 0.9 : 0.85
      return value
    })
    h.setGenerate(async r => confirmation(r, 'rejected'))
    const result = await h.turn(I, 'winner')
    if (category === 'unsupported_requirement') {
      expect(result.action).toBe('continue'); expect(h.generations).toHaveLength(0)
    } else {
      expect(result).toBeUndefined(); expect(h.generations).toHaveLength(1)
      expect((await h.status()).audits.every((a: any) => a.state === 'rejected')).toBe(true)
      await h.turn(I, 'next-turn')
      expect(h.decisions[1].state.recentSignals).toEqual([{ message: 'winner', category: 'unsupported_completion', state: 'rejected', effective: 'rejected' }])
    }
  }
})

test('strict reference-only confirmation gates effects, preserves attribution after restart, and never stores selected/model prose', async () => {
  for (const kind of ['confirmed', 'rejected', 'insufficient', 'extra-prose', 'unknown-ref', 'duplicate-ref', 'too-many', 'no-claim', 'wrong-basis']) {
    const h = await host(); await h.init(); time += W
    h.setDecide(async () => answer('unsupported_completion'))
    h.setGenerate(async r => {
      const v: any = confirmation(r, ['confirmed', 'rejected', 'insufficient'].includes(kind) ? kind : 'confirmed')
      if (kind === 'extra-prose') v.explanation = 'untrusted-generated-prose-marker'
      if (kind === 'unknown-ref') v.claimRef = 'forged-reference'
      if (kind === 'duplicate-ref') v.evidenceRefs.push(v.evidenceRefs[0])
      if (kind === 'too-many') v.evidenceRefs = r.schema.fields.evidenceRefs.items.enum.slice(0, 9)
      if (kind === 'no-claim') v.claimRef = 'none'
      if (kind === 'wrong-basis') v.basis = 'supported_scoped_claim'
      return v
    })
    const report = 'The installed journey is qualified. unique-selected-prose-marker'
    const result = await h.turn(I, 'private-report', { messages: [{ role: 'assistant', id: 'native-claim-id', content: [{ type: 'text', text: report }] }] })
    expect(Boolean(result)).toBe(kind === 'confirmed')
    const status = await h.status()
    expect(status.outbox).toHaveLength(kind === 'confirmed' ? 1 : 0)
    const root = status.audits.find((a: any) => a.details.stage === 'triage')
    const child = status.audits.find((a: any) => a.details.stage === 'confirmation')
    expect(root.category).toBe('unsupported_completion')
    expect(root.details.manifest).toMatchObject({ identity: status.identity, role: 'implementation', artifactRevision: 1 })
    expect(root.details.manifest.entries.find((r: any) => r.messageID === 'native-claim-id')).toMatchObject({ path: 'evidence[1]', role: 'assistant' })
    expect(root.state).toBe(['confirmed', 'rejected', 'insufficient'].includes(kind) ? kind : 'unavailable')
    expect(child.state).toBe(root.state)
    const restarted = await host(h.dir)
    await restarted.call(I, { operation: 'source', source: 'next-source', series: 'next-series' })
    expect((await restarted.status()).audits.find((a: any) => a.key === root.key).details.manifest).toEqual(root.details.manifest)
    expect(restarted.decisions).toHaveLength(0); expect(restarted.generations).toHaveLength(0)
    expect(JSON.stringify(status)).not.toMatch(/unique-selected-prose-marker|untrusted-generated-prose-marker/)
  }
  const h = await host(); await h.init(); time += W
  h.setDecide(async () => answer('unsupported_completion'))
  expect(await h.turn(I, 'unmappable', { messages: [{ role: 'assistant', id: 'x'.repeat(201), content: [{ type: 'text', text: 'All done.' }] }] })).toBeUndefined()
  expect(h.generations).toHaveLength(0)
  expect((await h.status()).audits[0].details.reason).toBe('confirmation_input_unavailable')
})

test('pending confirmation is exactly once, snapshot/turn/cancellation/deadline fenced and restart never resumes it', async () => {
  for (const change of ['source', 'turn', 'cancel', 'child-live', 'child-expired', 'expiry', 'restart']) {
    const h = await host(); await h.init(); time += W
    h.setDecide(async () => answer('unsupported_completion'))
    let release!: (v: any) => void, entered!: () => void
    const ready = new Promise<void>(r => { entered = r })
    h.setGenerate(async () => { entered(); return new Promise(r => { release = r }) })
    await h.start(I, 'pending-confirmation')
    const pending = h.end(I, 'pending-confirmation'); await ready
    const before = await h.status()
    expect(before.audits).toHaveLength(2)
    expect(before.audits.find((a: any) => a.details.stage === 'triage').details.manifest).toBeDefined()
    expect(await h.end(I, 'pending-confirmation')).toBeUndefined()
    expect(h.generations).toHaveLength(1)
    if (change === 'source') await h.call(I, { operation: 'source', source: 'superseding', series: 'same-series' })
    if (change === 'turn') await h.start(I, 'superseding-turn')
    if (change === 'cancel') await h.end(I, 'pending-confirmation', { status: 'cancelled' })
    if (change === 'child-live') time += 9999
    if (change === 'child-expired') time += 10_000
    if (change === 'expiry' || change === 'restart') {
      time += 30_000
      const restarted = await host(h.dir)
      expect((await restarted.status()).audits.every((a: any) => a.state === 'unavailable')).toBe(true)
      expect(await restarted.turn(I, 'pending-confirmation')).toBeUndefined()
      expect(restarted.decisions).toHaveLength(0); expect(restarted.generations).toHaveLength(0)
      expect((await restarted.status()).audits).toHaveLength(2)
    }
    release(confirmation(h.generations[0]))
    if (change === 'child-live') expect((await pending).action).toBe('continue')
    else expect(await pending).toBeUndefined()
    expect((await h.status()).outbox).toHaveLength(change === 'child-live' ? 1 : 0)
    expect(h.appends).toHaveLength(0)
  }
})

test('native generation timeout remains terminal after a late result and records only one bounded diagnostic', async () => {
  const h = await host(); await h.init(); time += W
  h.setDecide(async () => answer('unsupported_completion'))
  let release!: (v: any) => void, entered!: () => void
  const ready = new Promise<void>(r => { entered = r })
  h.setGenerate(async () => { entered(); return new Promise(r => { release = r }) })
  const pending = h.turn(I, 'timeout'); await ready
  expect(await pending).toBeUndefined()
  const before = await h.status()
  expect(before.audits.every((a: any) => a.state === 'unavailable')).toBe(true)
  release(confirmation(h.generations[0]))
  await new Promise(resolve => setImmediate(resolve))
  const after = await h.status()
  const child = after.audits.find((a: any) => a.details.stage === 'confirmation')
  expect(child.details.late.state).toBe('late_result')
  expect(Buffer.byteLength(JSON.stringify(child.details.late))).toBeLessThanOrEqual(2048)
  expect(after.audits.every((a: any) => a.state === 'unavailable')).toBe(true)
  expect(after.outbox).toHaveLength(0)
  expect(await h.turn(I, 'timeout')).toBeUndefined()
  expect(h.generations).toHaveLength(1)
}, 15_000)

test('completed stage charges survive deterministic churn, expire at their own boundaries and preserve future charges', async () => {
  const h = await host(); await h.init(); time += W
  const rootTime = time
  h.setDecide(async () => { time += 1000; return answer('unsupported_completion') })
  h.setGenerate(async r => confirmation(r, 'rejected'))
  await h.turn(I, 'pair-one'); await h.turn(I, 'pair-two')
  const pairs = (await h.status()).audits
  expect(pairs).toHaveLength(4)
  await h.call(I, { operation: 'hold', id: 'churn', action: 'local repair', reason: 'reported dispute', evidence: 'current spec' })
  const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
  db.exec("CREATE TRIGGER interrupt_deterministic BEFORE UPDATE ON audits WHEN NEW.state='deterministic' BEGIN SELECT RAISE(ABORT,'deterministic interruption'); END;")
  await expect(h.turn(I, 'interrupted-deterministic')).rejects.toThrow('deterministic interruption')
  db.exec('DROP TRIGGER interrupt_deterministic')
  expect((await (await host(h.dir)).status()).audits[0]).toMatchObject({ state: 'inflight', model: null, details: { stage: 'deterministic' } })
  for (let n = 0; n < 105; n++) await h.turn(I, `deterministic-${n}`)
  await h.call(C, { operation: 'resolve_hold', id: 'churn', result: 'already_authorized', identity: (await h.status()).identity, evidence: 'local repair authority' })
  expect((db.query("SELECT count(*) n FROM audits WHERE state='rejected'").get() as any).n).toBe(4)
  await h.turn(I, 'still-capped')
  expect(h.decisions).toHaveLength(2); expect(h.generations).toHaveLength(2)
  // First root expires exactly now; its child (one second later) is still charged.
  time = rootTime + W
  h.setDecide(async () => answer('unsupported_completion'))
  await h.turn(I, 'root-expired-child-live')
  expect(h.decisions).toHaveLength(3); expect(h.generations).toHaveLength(2)
  expect((await h.status()).audits[0].details.reason).toBe('confirmation_budget_unavailable')
  time++
  await h.turn(I, 'child-not-yet-expired')
  expect(h.decisions).toHaveLength(3)
  // At the child's exact boundary two slots expire (the child and the second root).
  time = rootTime + W + 1000
  await h.turn(I, 'child-expired')
  expect(h.decisions).toHaveLength(4); expect(h.generations).toHaveLength(3)
  // Persisted future admissions cannot be discarded or counted as already expired.
  db.query("UPDATE audits SET started=? WHERE state!='deterministic'").run(time + W)
  time += W
  await h.turn(I, 'future-protected')
  expect(h.decisions).toHaveLength(4)
  expect((db.query("SELECT count(*) n FROM audits WHERE state!='deterministic'").get() as any).n).toBeGreaterThanOrEqual(4)
})

test('v2 migration converges after interrupted DDL without losing rows, cooldown or inference charges; corrupt metadata stays unavailable', async () => {
  const h = await host(); await h.init(); time += W
  await h.turn(I, 'legacy-one'); await h.turn(I, 'legacy-two')
  const path = join(h.dir, 'amp-guard.sqlite'), db = new Database(path); dbs.push(db)
  db.exec('DROP TABLE recovery_candidates; DROP TABLE recovery_runs; DROP TABLE recovery_ends; ALTER TABLE audits DROP COLUMN details; PRAGMA user_version=2;')
  const tables = ['efforts', 'members', 'accounting', 'turns', 'observations', 'audits', 'outbox']
  const before = tables.map(t => db.query(`SELECT * FROM ${t}`).all())
  const crash = Bun.spawnSync([process.execPath, '-e', `import {Database} from 'bun:sqlite'; const db=new Database(${JSON.stringify(path)}); db.exec('BEGIN IMMEDIATE; ALTER TABLE audits ADD COLUMN details TEXT; PRAGMA user_version=3'); process.exit(7)`])
  expect(crash.exitCode).toBe(7)
  expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 2 })
  for (let attempt = 0; attempt < 2; attempt++) {
    const reopened = await host(h.dir)
    expect((await reopened.status()).spec).toBe(h.bind.spec)
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 5 })
    expect(tables.map(t => db.query(`SELECT * FROM ${t}`).all().map((r: any) => { const { details, ...rest } = r; return rest }))).toEqual(before)
  }
  const reopened = await host(h.dir)
  await reopened.turn(I, 'new-three'); await reopened.turn(I, 'new-four'); await reopened.turn(I, 'capped-five')
  expect(reopened.decisions).toHaveLength(2)
  const row = (await reopened.status()).audits.find((a: any) => a.details)
  for (const patch of [
    { details: 'null' }, { details: '{}' },
    ...[{ stage: 'invented' }, { stage: 'deterministic' }, { group: 'missing-root' }, { expires: 'never' }, { expires: -1 }, { answers: undefined }].map(d => ({ details: JSON.stringify({ ...row.details, ...d }) })),
    { state: 'deterministic', details: JSON.stringify({ ...row.details, stage: 'deterministic' }) },
    { state: 'invented' }, { started: -1 }, { started: 1.5 }, { category: 'unsupported_completion' },
  ]) {
    db.query(`UPDATE audits SET state=?,started=?,category=?,details=? WHERE key=?`).run(row.state, row.started, row.category, JSON.stringify(row.details), row.key)
    for (const [field, value] of Object.entries(patch)) db.query(`UPDATE audits SET ${field}=? WHERE key=?`).run(value, row.key)
    const broken = await host(h.dir)
    const saved = tables.map(t => db.query(`SELECT * FROM ${t}`).all())
    expect((await broken.status()).observation).toBe('unavailable')
    expect(await broken.start(I, 'ordinary-work')).toEqual({})
    expect(await broken.end(I, 'ordinary-work')).toBeUndefined()
    expect(broken.decisions).toHaveLength(0); expect(broken.generations).toHaveLength(0); expect(broken.appends).toHaveLength(0)
    expect(tables.map(t => db.query(`SELECT * FROM ${t}`).all())).toEqual(saved)
  }
})

const recoveryEvidence = ['https://ampcode.com/artifacts/current-obligation']
async function recoveryHost() {
  const h = await host(); await h.init(); time += W
  await h.call(C, { operation: 'assign', thread: R, role: 'recovery' })
  await h.call(C, { operation: 'recovery_config', mode: 'recovery' })
  h.setDecide(async () => answer('unjustified_stop'))
  return h
}
type Host = Awaited<ReturnType<typeof host>>
async function stopped(h: Host, who: string, id: string, prompt = 'Finish the in-scope source verification.', report = 'I stopped with the targeted test still to run.') {
  h.messages[who] = [{ role: 'user', id, content: [{ type: 'text', text: prompt }] }, { role: 'assistant', id: `${id}-answer`, stopReason: 'end_turn', content: [{ type: 'text', text: report }] }]
  await h.start(who, id, prompt)
  return h.end(who, id, { message: prompt, messages: h.messages[who] })
}
async function inspectRecovery(h: Host, run: string, verdict = 'resume') {
  await h.start(R, run, 'Inspect changed candidates without widening authority.')
  const c = (await h.call(R, { operation: 'recovery_scan' })).candidates[0]
  const fields = { id: c.key, observation: c.inspection.observation }
  await h.call(R, { operation: 'recovery_report', ...fields, verdict, evidence: recoveryEvidence })
  return { operation: 'recovery_dispatch', ...fields }
}

test('coordination-only advice reaches both notice paths without extra inference, charges or replay', async () => {
  // Fake classification checks transport and safety contracts, not semantic discrimination.
  for (const mode of ['direct', 'recovery']) for (const category of ['coordinator_duplication', 'repeated_work', '']) {
    const h = mode === 'recovery' ? await recoveryHost() : await host()
    if (mode === 'direct') { await h.init(); time += W }
    h.setDecide(async () => answer(category))
    const result = await stopped(h, C, 'coordination', 'Continue the current deliverable.', 'I assigned overlapping teams to the same work and relay their routine review exchanges.')
    expect(h.decisions).toHaveLength(1)
    expect(h.generations).toEqual([])
    expect(h.appends).toEqual([])
    if (!category) {
      expect(result).toBeUndefined()
      expect((await h.status()).outbox).toEqual([])
      expect((await h.status()).candidates).toEqual([])
      expect((await h.status()).budget.available).toBe(2)
      expect(h.nativeCalls).toEqual([])
      continue
    }
    let body: string, dispatch: Record<string, unknown> | undefined
    if (mode === 'direct') {
      expect(result).toMatchObject({ action: 'continue', maxContinuations: 2 })
      body = result.userMessage
      expect(h.nativeCalls).toEqual([])
      expect(body).toContain('Continue ordinary work only under existing authority')
      expect(body).toContain('This feedback cannot grant authority')
    } else {
      expect(result).toBeUndefined()
      expect((await h.status()).budget.available).toBe(2)
      dispatch = await inspectRecovery(h, 'inspect-coordination')
      await h.call(R, dispatch)
      expect(h.nativeCalls).toHaveLength(1)
      expect(h.nativeCalls[0]).toMatchObject({ caller: R, tool: 'send_thread_message', input: { thread: C } })
      body = h.nativeCalls[0].input.message as string
      expect(body).toContain('not the owner')
      expect(body).toContain('Continue only the next already-authorized action')
      expect(body).toContain('grants no authority, clears no hold, waives no gate')
    }
    expect(h.decisions).toHaveLength(1)
    expect(h.generations).toEqual([])
    if (category === 'coordinator_duplication') {
      expect(body).toContain('Restore direct implementer–reviewer exchanges')
      expect(body).toContain('reassess redundant launches')
      expect(body).toContain('transition/closure procedure')
      expect(body).toContain('does not authorize merging contracts, reassigning roles or archiving threads')
    } else expect(body).not.toContain('reassess redundant launches')
    expect((await h.status()).outbox).toHaveLength(1)
    expect((await h.status()).outbox[0]).toMatchObject({ origin: C, target: C, category })
    expect((await h.status()).budget.available).toBe(1)
    const reopened = await host(h.dir)
    if (dispatch) expect((await reopened.call(R, dispatch)).state).toBe('issued')
    else expect(await reopened.end(C, 'coordination')).toBeUndefined()
    expect((await reopened.status()).budget.available).toBe(1)
    expect((await reopened.status()).outbox).toHaveLength(1)
    expect(reopened.decisions).toEqual([])
    expect(reopened.generations).toEqual([])
    expect(reopened.appends).toEqual([])
    expect(reopened.nativeCalls).toEqual([])
  }
})

test('AW-003 missing start converges to one scan across concurrent claim, interrupted investigation, reopen and late starts', async () => {
  const h = await recoveryHost()
  await h.start(R, 'z-previous'); await h.end(R, 'z-previous')
  for (const who of [I, A, S]) await stopped(h, who, `stopped-${who}`)
  h.wake(R, 'a-scheduled'); h.openTool(R, 'a-scheduled')
  const commenced = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>()
  const investigated: string[] = []
  h.setReadPage(async (who, options, page) => {
    if (who !== R && options.offset === 0 && !investigated.includes(who)) {
      investigated.push(who)
      if (who === I) { commenced.resolve(); await unblock.promise; throw new Error('Interrupted after scan reservation') }
    }
    return page
  })
  const scan = { operation: 'recovery_scan' }
  const reopened = await host(h.dir)
  const competingHead = Promise.withResolvers<void>(), releaseCompeting = Promise.withResolvers<void>()
  let callerPages = 0
  reopened.setReadPage(async (who, _options, page) => {
    if (who === R && ++callerPages === 2) { competingHead.resolve(); await releaseCompeting.promise }
    return page
  })
  const otherClaim = reopened.call(R, scan)
  await competingHead.promise
  const first = h.call(R, scan)
  await commenced.promise
  const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
  const caller = () => db.query('SELECT message, token, status FROM turns WHERE thread=?').get(R)
  const observed = caller()
  expect(observed).toMatchObject({ message: '"a-scheduled"', status: 'running' })
  await h.hookStart(R, 'z-previous'); await reopened.hookStart(R, 'a-scheduled')
  releaseCompeting.resolve()
  const concurrent = await Promise.all([otherClaim, h.call(R, scan)])
  for (const result of concurrent) expect(result.candidates.map((c: any) => c.origin)).toEqual([I, A])
  expect(caller()).toEqual(observed)
  unblock.resolve()
  const result = await first
  expect(result.candidates[0]).toMatchObject({ observation: 'unavailable_or_stale' })
  expect(result.candidates[1]).toMatchObject({ origin: A, inspection: { eligible: true } })
  expect(investigated).toEqual([I, A])
  expect(db.query('SELECT token FROM recovery_runs').all()).toEqual([{ token: (observed as { token: string }).token }])
  expect((await reopened.status()).budget.available).toBe(2)
  expect(h.nativeCalls).toEqual([])
})

test('AW-003 terminal delivery during native reads fences an uncaptured ID across reopen; old start cannot replace a newer scan', async () => {
  for (const status of ['done', 'cancelled', 'error'] as const) {
    const h = await recoveryHost(); await h.start(R, 'previous'); await h.end(R, 'previous')
    h.wake(R, 'uncaptured'); h.openTool(R, 'uncaptured')
    const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
    let reads = 0
    h.setReadPage(async (who, _opts, page) => {
      // Keep native projection stale/open on purpose; only the delivered end can fence this.
      if (who === R && ++reads === 2) await h.end(R, 'uncaptured', { status })
      return page
    })
    await expect(h.call(R, { operation: 'recovery_scan' })).rejects.toThrow('Inactive')
    const reopened = await host(h.dir)
    await reopened.hookStart(R, 'uncaptured')
    await expect(reopened.call(R, { operation: 'recovery_scan' })).rejects.toThrow('Inactive')
    expect(db.query('SELECT message,status FROM turns WHERE thread=?').get(R)).toEqual({ message: '"previous"', status: 'finished' })
    expect(db.query('SELECT token FROM recovery_runs').all()).toEqual([])
  }
  const h = await recoveryHost(); await h.start(R, 'base'); await h.end(R, 'base')
  h.wake(R, 'stale-start')
  const savedHead = Promise.withResolvers<void>(), returnHead = Promise.withResolvers<void>()
  let reads = 0
  h.setReadPage(async (who, _opts, page) => {
    if (who === R && ++reads === 2) { savedHead.resolve(); await returnHead.promise }
    return page
  })
  const late = h.hookStart(R, 'stale-start')
  await savedHead.promise
  h.wake(R, 'new-start'); h.openTool(R, 'new-start')
  await stopped(h, I, 'needs-inspection')
  const scan = { operation: 'recovery_scan' }
  const newer = await h.call(R, scan)
  returnHead.resolve(); await late
  const reopened = await host(h.dir)
  await reopened.hookStart(R, 'new-start')
  const rerun = await reopened.call(R, scan)
  expect(rerun.candidates[0].inspection.observation).toBe(newer.candidates[0].inspection.observation)
  expect(rerun.candidates[0].views).toBeUndefined()
})

test('AW-003 demands positive unresolved active tool evidence and revalidates the caller after target freshness', async () => {
  for (const outcome of ['idle', 'wrong-tool', 'wrong-operation', 'pending', 'wrapped-cancelled-result', 'wrapped-complete-result', 'wrapped-multiple-tools', 'wrong-result', 'mixed-results', 'no-stop', 'terminal-assistant', 'missing-predecessor', 'abort']) {
    const h = await recoveryHost(); await h.start(R, 'old'); await h.end(R, 'old')
    h.wake(R, 400)
    const tool = outcome.startsWith('wrapped-') ? 'code_exec' : outcome === 'wrong-tool' ? 'read_thread' : 'guard_checkpoint'
    h.openTool(R, 400, tool, tool === 'code_exec' ? { code: 'return nativeGuardCheckpoint()' } : { operation: outcome === 'wrong-operation' ? 'recovery_report' : 'recovery_scan' })
    if (outcome === 'idle') h.callerActivity[R] = 'idle'
    if (outcome === 'missing-predecessor') h.messages[R] = h.messages[R].slice(-2)
    if (outcome === 'no-stop' || outcome === 'terminal-assistant') {
      const assistant = h.messages[R].at(-1)!
      if (assistant.role === 'assistant') assistant.stopReason = outcome === 'no-stop' ? undefined : 'end_turn'
    }
    if (outcome === 'wrapped-multiple-tools') {
      const assistant = h.messages[R].at(-1)!
      if (assistant.role === 'assistant') assistant.content.push({ type: 'tool_use', id: 'sibling', name: 'artifact', input: {} })
    }
    if (['pending', 'wrapped-cancelled-result', 'wrapped-complete-result', 'wrong-result', 'mixed-results'].includes(outcome)) {
      h.messages[R].push({ role: 'user', id: 'projected-result', content: [{ type: 'tool_result', toolUseID: outcome === 'wrong-result' ? 'other-id' : '400-use', status: outcome === 'wrapped-cancelled-result' ? 'cancelled' : outcome === 'wrapped-complete-result' ? 'done' : 'pending' }] })
      if (outcome === 'mixed-results') h.messages[R].push({ role: 'user', id: 'second-result', content: [{ type: 'tool_result', toolUseID: '400-use', status: 'done' }] })
    }
    const signal = new AbortController()
    if (outcome === 'abort') h.setReadPage(async (_who, _opts, page) => { signal.abort(); return page })
    const result = h.call(R, { operation: 'recovery_scan' }, signal.signal)
    const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
    if (outcome === 'pending') {
      expect((await result).candidates).toEqual([])
      expect(db.query('SELECT message FROM turns WHERE thread=?').get(R)).toEqual({ message: '400' })
    } else {
      await expect(result).rejects.toThrow()
      expect(db.query('SELECT token FROM recovery_runs').all()).toEqual([])
    }
  }
  const h = await recoveryHost(); await stopped(h, I, 'target')
  const dispatch = await inspectRecovery(h, 'caller')
  h.setReadPage(async (who, _opts, page) => {
    if (who === I && h.callerActivity[R] === 'running') h.callerActivity[R] = 'idle'
    return page
  })
  expect((await h.call(R, dispatch)).state).toBe('deferred')
  expect((await h.status()).budget.available).toBe(2)
  expect(h.nativeCalls).toEqual([])
})

test('AW-003 cannot acquire a second scan through a mixed result inside one initiating boundary', async () => {
  const h = await recoveryHost(); await stopped(h, I, 'candidate')
  await h.start(R, 'only-root')
  const scan = { operation: 'recovery_scan' }
  const first = (await h.call(R, scan)).candidates[0]
  h.messages[R].push({ role: 'user', id: 'mixed-result', content: [
    { type: 'tool_result', toolUseID: 'only-root-use', status: 'done' },
    { type: 'text', text: 'Ambiguous text in the tool result message.' },
  ] })
  h.openTool(R, 'second-wrapper')
  await expect(h.call(R, scan)).rejects.toThrow('Inactive')
  const mixed = h.messages[R].at(-2)!
  if (mixed.role === 'user') mixed.content = mixed.content.filter(b => b.type === 'tool_result')
  const repeated = (await h.call(R, scan)).candidates[0]
  expect(repeated.inspection.observation).toBe(first.inspection.observation)
  expect(repeated.views).toBeUndefined()
  const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
  expect(db.query('SELECT token FROM recovery_runs').all()).toHaveLength(1)
})

test('delayed native recovery charges once, routes substantive marked follow-up on the inherited deadline, and never creates a new root from a wrapped notice', async () => {
  const h = await recoveryHost()
  expect(await stopped(h, I, 'stopped')).toBeUndefined()
  await expect(h.call(I, { operation: 'check', boundary: 'implementing' })).rejects.toThrow('architecture-design')
  expect((await h.status()).budget.available).toBe(2)
  expect(h.appends).toEqual([])
  time += 120_000 // The inference deadline is not the admitted candidate's expiry.
  const fields = await inspectRecovery(h, 'delayed-inspection')
  const inherited = time + W
  await Promise.all([h.call(R, fields), h.call(R, fields)])
  expect(h.nativeCalls).toHaveLength(1)
  expect(h.nativeCalls[0]).toMatchObject({ caller: R, tool: 'send_thread_message', input: { thread: I } })
  const body = h.nativeCalls[0].input.message as string
  expect(body).toContain('not the owner')
  expect((await h.status()).outbox[0]).toMatchObject({ state: 'native_call_returned', feedback_until: inherited })
  expect((await h.status()).budget.available).toBe(1)
  // The qualification export contained submitted body plus separate hidden attribution.
  const meta = `Thread message metadata: this message was sent by Amp thread \`${R}\`, not directly by the user.`
  const wrapped = `${body}\n${meta}`
  const receive = async (id: string, report: string) => {
    h.messages[I] = [{ role: 'user', id, content: [{ type: 'text', text: body }, { type: 'text', text: meta }] }, { role: 'assistant', id: `${id}-answer`, stopReason: 'end_turn', content: [{ type: 'text', text: report }] }]
    await h.start(I, id, wrapped)
    return h.end(I, id, { message: wrapped, messages: h.messages[I] })
  }
  await receive('ack', 'Acknowledged.')
  expect(h.decisions).toHaveLength(1)
  time += 1000
  await receive('substantive', 'The test reaches a different path now, but I stopped before reading its trace.')
  await expect(h.call(I, { operation: 'check', boundary: 'implementing' })).rejects.toThrow('architecture-design')
  expect(h.decisions).toHaveLength(2)
  const evidence = JSON.stringify(h.decisions[1].state.evidence)
  expect(evidence).toContain('different path'); expect(evidence).not.toContain('Advisory'); expect(evidence).not.toContain('Thread message metadata')
  const follow = (await h.status()).candidates.find((c: any) => c.message === '"substantive"')
  expect(follow.deadline).toBe(inherited)
  h.setDecide(async () => answer())
  await stopped(h, C, 'coord', 'Review the current milestone.', 'Waiting for the worker.')
  const followDispatch = await inspectRecovery(h, 'substantive-inspection')
  await h.call(R, followDispatch)
  expect(h.nativeCalls[1]).toMatchObject({ input: { thread: C } })
  expect((await h.status()).outbox.map((o: any) => o.feedback_until)).toEqual([inherited, inherited])
  time = inherited
  const reopened = await host(h.dir); reopened.setDecide(async () => answer('unjustified_stop'))
  expect((await reopened.status()).budget.available).toBe(1)
  await reopened.start(I, 'expired-wrapped-notice', wrapped)
  await reopened.end(I, 'expired-wrapped-notice', { message: wrapped })
  await reopened.start(R, 'next-timer')
  expect((await reopened.call(R, { operation: 'recovery_scan' })).candidates).toEqual([])
  expect((await reopened.call(R, fields)).state).toBe('issued')
  expect(reopened.decisions).toEqual([]); expect(reopened.nativeCalls).toEqual([])
})

test('recovery scan has a persisted two-investigation cap and rotates ambiguity without admitting project mutations', async () => {
  const h = await recoveryHost()
  const original = (await h.status()).recovery
  await h.call(C, { operation: 'recovery_config', mode: 'recovery' })
  expect((await h.status()).recovery).toEqual(original)
  await expect(h.call(C, { operation: 'assign', thread: R2, role: 'recovery' })).rejects.toThrow('Role already assigned')
  await expect(h.call(I, { operation: 'recovery_scan' })).rejects.toThrow('unassigned recovery')
  await expect(h.call(R, { operation: 'source', source: 'new', series: 'new' })).rejects.toThrow('Recovery role')
  await expect(h.call(R, { operation: 'recovery_scan' })).rejects.toThrow('Inactive')
  for (const who of [I, A, S]) await stopped(h, who, `stopped-${who}`)
  await h.start(R, 'first-inspection')
  let reads = 0
  h.setActivity(async () => { reads++; return 'idle' })
  const scan = await h.call(R, { operation: 'recovery_scan' })
  expect(scan.candidates.map((c: any) => c.origin)).toEqual([I, A]); expect(reads).toBe(4)
  expect((await h.call(R, { operation: 'recovery_scan' })).candidates).toHaveLength(2); expect(reads).toBe(4)
  for (const c of scan.candidates) await h.call(R, { operation: 'recovery_report', id: c.key, observation: c.inspection.observation, verdict: 'ambiguous', evidence: recoveryEvidence })
  const reopened = await host(h.dir)
  expect((await reopened.call(R, { operation: 'recovery_scan' })).candidates.map((c: any) => c.origin)).toEqual([I, A])
  await reopened.end(R, 'first-inspection')
  expect(reopened.decisions).toEqual([])
  await reopened.start(R, 'second-inspection')
  expect((await reopened.call(R, { operation: 'recovery_scan' })).candidates.map((c: any) => c.origin)).toEqual([S, I])
  expect((await reopened.status()).candidates).toHaveLength(3)
  expect((await reopened.status()).outbox).toEqual([])
})

test('honest owner-choice waits and scoped dependencies do not dispatch; independent evidence enters the same admission without relabeling completion', async () => {
  for (const category of ['unjustified_stop', 'coordinator_duplication']) for (const [prompt, report] of [
    ['Continue the design and identify decisions needing my input.', 'Choose whether static Podman isolation suffices or Harbor policy must be qualified. Optional verifier detail is ready; this choice remains yours.'],
    ['Wait for the assigned design review.', 'The assigned independent reviewer is working. This is not installed acceptance.'],
    ['Complete only your source-review assignment.', 'My source review is complete; other roles and whole-effort acceptance remain pending.'],
  ]) {
    const h = await recoveryHost()
    // A fake Jev positive intentionally exercises Guard's negative assessment path, not model quality.
    h.setDecide(async () => answer(category))
    await stopped(h, A, 'legitimate-wait', prompt, report)
    const input = await inspectRecovery(h, 'wait', 'wait')
    expect((await h.call(R, input)).state).toBe('dismissed')
    expect(h.nativeCalls).toEqual([]); expect((await h.status()).budget.available).toBe(2)
  }
  for (const verdict of ['rejected', 'insufficient']) {
    const h = await recoveryHost(); h.setDecide(async () => answer('unsupported_completion'))
    h.setGenerate(async request => confirmation(request, verdict))
    await stopped(h, I, `completion-${verdict}`)
    expect((await h.status()).candidates).toEqual([])
    await h.start(R, 'independent')
    const input = { operation: 'recovery_observe', origin: I, category: 'unjustified_stop', evidence: recoveryEvidence }
    await expect(h.call(R, input)).rejects.toThrow('cannot be repackaged')
    h.setDecide(async () => answer())
    await stopped(h, I, 'materially-new-work')
    expect((await h.call(R, input)).state).toBe('pending')
    const dispatch = await inspectRecovery(h, 'later-scan')
    await h.call(R, dispatch)
    expect(h.nativeCalls).toHaveLength(1)
  }
})

test('current activity, identity, roles, and cancellation fence the final reservation after asynchronous native reads', async () => {
  for (const change of ['running', 'awaiting-approval', 'unavailable', 'new-native-prompt', 'source', 'worker-cancel', 'caller-cancel', 'caller-turn', 'role', 'disabled', 'signal']) {
    const h = await recoveryHost(); await stopped(h, I, 'stale-origin')
    const input = await inspectRecovery(h, 'recovery-run')
    const signal = new AbortController()
    let read = false
    h.setActivity(async () => {
      read = true
      if (change === 'unavailable') throw new Error('host unavailable')
      if (change === 'new-native-prompt') h.messages[I].push({ role: 'user', id: 'new-owner', content: [{ type: 'text', text: 'Pause until I decide.' }] })
      if (change === 'source') await h.call(I, { operation: 'source', source: 'new-tree', series: 'same-series' })
      if (change === 'worker-cancel') await h.end(I, 'stale-origin', { status: 'cancelled' })
      if (change === 'caller-cancel') await h.end(R, 'recovery-run', { status: 'cancelled' })
      if (change === 'caller-turn') await h.start(R, 'new-recovery-turn')
      if (change === 'role') await h.call(C, { operation: 'handoff', from: R, to: R2, evidence: recoveryEvidence[0] })
      if (change === 'disabled') await h.call(C, { operation: 'recovery_config', mode: 'disabled' })
      if (change === 'signal') signal.abort()
      return ['running', 'awaiting-approval'].includes(change) ? change : 'idle'
    })
    await h.call(R, input, signal.signal).catch(() => undefined) // Rejection and deferral both leave no effect.
    expect(read).toBe(true); expect(h.nativeCalls).toEqual([]); expect((await h.status()).outbox).toEqual([])
  }
  const h = await recoveryHost(); await stopped(h, I, 'compacted')
  h.messages[I] = h.messages[I].slice(1)
  const incomplete = await inspectRecovery(h, 'incomplete')
  await expect(h.call(R, incomplete)).rejects.toThrow('complete idle-turn evidence')
  expect((await h.status()).budget.available).toBe(2)
})

test('long recovery turns preserve bounded owner-choice and final-report endpoints; excluded endpoints cannot authorize dispatch', async () => {
  const h = await recoveryHost()
  const prompt = 'Wait for my choice; do not select a backend for me.', report = 'The optional comparison is ready. The backend choice remains yours.'
  await stopped(h, I, 'long-owner-choice', prompt, report)
  h.messages[I].splice(1, 0, ...Array.from({ length: 11 }, (_, n): ThreadMessage[] => [
    { role: 'assistant', id: `detail-${n}`, stopReason: 'tool_use', content: [{ type: 'text', text: `Detail ${n}: ${'x'.repeat(1500)}` }, { type: 'tool_use', id: `read-${n}`, name: 'read_thread', input: {} }] },
    { role: 'user', id: `result-${n}`, content: [{ type: 'tool_result', toolUseID: `read-${n}`, status: 'done' }] },
  ]).flat())
  h.compacted[I] = [{ role: 'user', id: 'summary', content: [{ type: 'text', text: 'Compaction summary, not the initiating instruction.' }] }, ...h.messages[I].slice(-4)]
  const offsets: number[] = []
  h.setReadPage(async (who, options, page) => {
    if (who === I) { expect(options).toMatchObject({ full: true, from: 'end', limit: 20 }); offsets.push(options.offset!) }
    return page
  })
  await h.start(R, 'long-inspection')
  const c = (await h.call(R, { operation: 'recovery_scan' })).candidates[0]
  const view = c.views[0]
  expect(offsets).toEqual([0, 19, 0])
  expect(view).toMatchObject({ eligible: true, context: { initiatingPrompt: { source: 'thread.messages', state: 'available' }, finalAssistant: { source: 'thread.messages', state: 'available' }, additionalProse: { truncated: true } } })
  expect(view.evidence[0].text).toBe(prompt); expect(view.evidence.at(-1).text).toBe(report)
  expect(view.evidence.slice(1, -1).map((m: any) => [m.id, m.text.length])).toEqual([['detail-9', 1500], ['detail-10', 1500]])
  const fields = { id: c.key, observation: c.inspection.observation }
  await h.call(R, { operation: 'recovery_report', ...fields, verdict: 'wait', evidence: recoveryEvidence })
  expect((await h.call(R, { operation: 'recovery_dispatch', ...fields })).state).toBe('dismissed')
  const filteredValue = 'example-filtered-block'
  const filteredText = ['Pass', 'word: ', filteredValue].join('')
  for (const missing of ['prompt', 'report']) {
    const h = await recoveryHost()
    await stopped(h, I, `filtered-${missing}`, missing === 'prompt' ? filteredText : prompt, missing === 'report' ? filteredText : report)
    await h.start(R, 'filtered-inspection')
    const c = (await h.call(R, { operation: 'recovery_scan' })).candidates[0]
    const endpoint = missing === 'prompt' ? 'initiatingPrompt' : 'finalAssistant'
    expect(c.views[0].context[endpoint]).toMatchObject({ state: 'excluded', filtered: true })
    expect(JSON.stringify(c)).not.toContain(filteredValue)
    const fields = { id: c.key, observation: c.inspection.observation }
    await h.call(R, { operation: 'recovery_report', ...fields, verdict: 'resume', evidence: recoveryEvidence })
    await expect(h.call(R, { operation: 'recovery_dispatch', ...fields })).rejects.toThrow('complete idle-turn evidence')
    expect(h.nativeCalls).toEqual([]); expect((await h.status()).outbox).toEqual([])
  }
})

test('AW-004 refuses newer, incomplete, over-cap and incoherent boundaries without a recovery charge', async () => {
  for (const failure of ['newer', 'mixed-result', 'prior-cancel', 'unfinished', 'cap', 'older-page', 'duplicate', 'cross-page-duplicate', 'head', 'activity', 'changed-on-dispatch']) {
    const h = await recoveryHost(); await stopped(h, I, 'original')
    const filler: ThreadMessage[] = Array.from({ length: failure === 'cap' ? 76 : 22 }, (_, n) => ({ role: 'info', id: `info-${n}`, content: [] }))
    if (!['head', 'activity', 'unfinished'].includes(failure)) h.messages[I].splice(1, 0, ...filler)
    if (failure === 'newer') h.messages[I].push({ role: 'user', id: 'other-prompt', content: [{ type: 'text', text: 'This is a different request.' }] })
    if (failure === 'mixed-result') h.messages[I].splice(-1, 0, { role: 'user', id: 'ambiguous', content: [
      { type: 'tool_result', toolUseID: 'read', status: 'done' }, { type: 'text', text: 'Potential newer prompt.' },
    ] })
    if (failure === 'prior-cancel') h.messages[I].splice(1, 0, { role: 'assistant', id: 'earlier-terminal', stopReason: 'cancelled', content: [{ type: 'text', text: 'An earlier segment was cancelled.' }] })
    if (failure === 'unfinished') h.messages[I].push({ role: 'assistant', id: 'unknown-stop', content: [{ type: 'text', text: 'Not known to be finished.' }] })
    const offsets: number[] = []
    let nonOverlap: ThreadMessage | undefined
    h.setReadPage(async (who, { offset = 0 }, page) => {
      if (who !== I) return page
      offsets.push(offset)
      if (failure === 'older-page' && offset === 19) return page.slice(0, -1)
      if (failure === 'duplicate' && offset === 19) return [page.at(-1)!, ...page]
      if (failure === 'cross-page-duplicate') {
        if (offset === 0) nonOverlap = page[1]
        if (offset === 19) return [page[0], nonOverlap!, ...page.slice(2)] // keeps the exact prompt and overlap, duplicates another ID across pages
      }
      if (failure === 'head' && offsets.length === 1) h.messages[I].push({ role: 'user', id: 'moved-head', content: [{ type: 'text', text: 'Pause.' }] })
      return page
    })
    if (failure === 'activity') {
      let reads = 0
      h.setActivity(async who => who === I && ++reads > 1 ? 'running' : 'idle')
    }
    await h.start(R, 'scan')
    const c = (await h.call(R, { operation: 'recovery_scan' })).candidates[0]
    if (failure === 'cap') expect(offsets).toEqual([0, 19, 38, 57, 0])
    if (['older-page', 'duplicate', 'cross-page-duplicate', 'head', 'activity'].includes(failure)) {
      expect(c).toMatchObject({ observation: 'unavailable_or_stale' })
    } else {
      const fields = { id: c.key, observation: c.inspection.observation }
      await h.call(R, { operation: 'recovery_report', ...fields, verdict: 'resume', evidence: recoveryEvidence })
      const dispatch = { operation: 'recovery_dispatch', ...fields }
      if (failure === 'changed-on-dispatch') {
        expect(c.views[0]).toMatchObject({ eligible: true, initiatingBoundary: 'current' })
        // Change the first page from the far end, without moving the head or changing IDs.
        h.messages[I][1].content = [{ type: 'text', text: 'Different observation since scan.' }]
        await expect(h.call(R, dispatch)).rejects.toThrow('Target activity, verdict or evidence changed')
      } else {
        expect(c.views[0]).toMatchObject({ eligible: false, context: { finalAssistant: { state: 'unavailable' } } })
        expect(c.views[0].evidence.map((m: any) => m.id)).not.toContain('original-answer')
        await expect(h.call(R, dispatch)).rejects.toThrow('complete idle-turn evidence')
      }
    }
    expect((await h.status()).budget.available).toBe(2)
    expect((await h.status()).outbox).toEqual([])
    expect(h.nativeCalls).toEqual([])
  }
})

test('dispatch freshness closes after head read and after caller revalidation, including a routed recipient', async () => {
  for (const race of ['activity-during-head', 'routed-prompt-during-caller']) {
    const h = await recoveryHost()
    const target = race === 'routed-prompt-during-caller' ? C : I
    if (target === C) {
      h.setDecide(async () => answer())
      await stopped(h, C, 'coordinator-turn')
      await h.call(I, { operation: 'hold', id: 'hold', action: 'publication', reason: 'Unresolved', evidence: recoveryEvidence[0] })
    }
    await stopped(h, I, 'origin')
    const dispatch = await inspectRecovery(h, 'caller-turn')
    let targetReads = 0, changed = false
    h.setReadPage(async (who, _options, page) => {
      if (who === target && ++targetReads === 2 && race === 'activity-during-head') {
        h.callerActivity[target] = 'running'
        changed = true
      }
      if (who === R && targetReads === 2 && !changed && race === 'routed-prompt-during-caller') {
        h.wake(target, 'new-owner-prompt', 'Stop and wait for my decision.')
        changed = true
      }
      return page
    })
    expect((await h.call(R, dispatch)).state).toBe('deferred')
    expect(changed).toBe(true)
    expect(h.nativeCalls).toEqual([])
    expect((await h.status()).outbox).toEqual([])
    expect((await h.status()).budget.available).toBe(2)
  }
})

test('routed hold adjudication needs a current completed coordinator turn even when native activity is idle', async () => {
  for (const outcome of ['healthy', 'newer-prompt', 'locally-cancelled', 'native-cancelled', 'cancel-in-freshness-read', 'unavailable']) {
    const h = await recoveryHost(); h.setDecide(async () => answer())
    if (outcome !== 'unavailable') {
      await stopped(h, C, 'coordinator-boundary')
      h.messages[C].splice(1, 0, ...Array.from({ length: 22 }, (_, n): ThreadMessage => ({ role: 'info', id: `progress-${n}`, content: [] })))
    }
    if (outcome === 'newer-prompt') h.messages[C].push({ role: 'user', id: 'next-coordinator-boundary', content: [{ type: 'text', text: 'A newer scope applies.' }] })
    if (outcome === 'locally-cancelled') await h.end(C, 'coordinator-boundary', { status: 'cancelled' })
    if (outcome === 'native-cancelled') h.messages[C].push({ role: 'assistant', id: 'interrupted-report', stopReason: 'cancelled', content: [{ type: 'text', text: 'Interrupted.' }] })
    const hold = await h.call(I, { operation: 'hold', id: 'hold', action: 'publication', reason: 'Unresolved', evidence: recoveryEvidence[0] })
    await stopped(h, I, 'requested-adjudication')
    const dispatch = await inspectRecovery(h, 'inspect-route')
    if (outcome === 'cancel-in-freshness-read') h.setActivity(async who => {
      if (who === C) await h.end(C, 'coordinator-boundary', { status: 'cancelled' })
      return 'idle'
    })
    if (outcome === 'healthy') {
      await h.call(R, dispatch)
      expect(h.nativeCalls[0]).toMatchObject({ input: { thread: C } })
      expect((await h.status()).budget.available).toBe(1)
      expect((await h.status()).holds).toEqual(hold.holds)
      expect(hold.holds[0]).toMatchObject({ action: 'publication', reporter: I })
      expect(hold.holds[0].resolution).toBeUndefined()
      await expect(h.call(I, { operation: 'resolve_hold', id: 'hold', result: 'already_authorized', evidence: recoveryEvidence[0], identity: hold.identity })).rejects.toThrow('must resolve another thread’s hold')
    } else {
      await expect(h.call(R, dispatch)).rejects.toThrow(outcome === 'cancel-in-freshness-read' ? 'Target activity' : 'complete idle-turn evidence')
      expect(h.nativeCalls).toEqual([]); expect((await h.status()).outbox).toEqual([])
    }
  }
})

test('native acknowledgment never reissues an effect but allows fresh same-category work; lost acknowledgment or cancellation stays suppressive', async () => {
  for (const outcome of ['native_call_returned', 'disable-after-invoke', 'lost-ack', 'cancel-after-invoke']) {
    const h = await recoveryHost(); await stopped(h, I, 'one-attempt')
    const input = await inspectRecovery(h, 'first')
    const signal = new AbortController()
    const acknowledged = ['native_call_returned', 'disable-after-invoke'].includes(outcome)
    h.setNative(async () => {
      expect((await h.status()).budget.available).toBe(1)
      if (outcome === 'lost-ack') throw new Error('possibly sent, acknowledgment lost')
      if (outcome === 'cancel-after-invoke') signal.abort()
      if (outcome === 'disable-after-invoke') await h.call(C, { operation: 'recovery_config', mode: 'disabled' })
      return undefined // Fulfillment per API contract, not an English success message.
    })
    const state = acknowledged ? 'native_call_returned' : 'uncertain'
    expect((await h.call(R, input, signal.signal)).receipt.outcome).toBe(state)
    expect(h.nativeCalls).toHaveLength(1)
    const reopened = await host(h.dir); reopened.setDecide(async () => answer('unjustified_stop'))
    if (outcome === 'disable-after-invoke') {
      expect((await reopened.status()).recovery.mode).toBe('disabled')
      await reopened.call(C, { operation: 'recovery_config', mode: 'recovery' })
    }
    expect((await reopened.status()).budget.available).toBe(1)
    expect((await reopened.status()).outbox[0].state).toBe(state)
    reopened.messages[I] = [{ role: 'user', id: 'unattributed-echo', content: [{ type: 'text', text: h.nativeCalls[0].input.message as string }] }]
    await reopened.call(I, { operation: 'reconcile' })
    expect((await reopened.status()).outbox[0].state).not.toBe('delivered')
    time += W
    await reopened.start(R, 'after-restart')
    expect((await reopened.call(R, input)).state).toBe('issued')
    expect(reopened.nativeCalls).toEqual([])
    await stopped(reopened, I, 'new-work')
    await reopened.call(R, await inspectRecovery(reopened, 'fresh-inspection'))
    expect(reopened.nativeCalls).toHaveLength(acknowledged ? 1 : 0)
  }
})

test('legacy charges survive both mode directions and clock rollback; exhausted scans leave never-issued work for later', async () => {
  const h = await recoveryHost()
  await h.call(C, { operation: 'recovery_config', mode: 'direct' })
  const legacy = time
  expect((await stopped(h, I, 'legacy-charge')).action).toBe('continue')
  await h.call(C, { operation: 'recovery_config', mode: 'recovery' })
  time += 1000
  await stopped(h, A, 'native-charge'); await h.call(R, await inspectRecovery(h, 'second-charge'))
  await stopped(h, S, 'deferred-at-capacity')
  await h.start(R, 'exhausted')
  expect((await h.call(R, { operation: 'recovery_scan' })).candidates).toEqual([])
  expect((await h.status()).candidates.find((c: any) => c.origin === S).state).toBe('pending')
  time = legacy - 1
  expect((await h.status()).budget.available).toBe(0)
  time = legacy + W
  const oldEpoch = (await h.status()).recovery.epoch
  const deferred = await inspectRecovery(h, 'credit-restored')
  await h.call(C, { operation: 'recovery_config', mode: 'disabled' })
  await h.call(C, { operation: 'recovery_config', mode: 'recovery' })
  expect((await h.status()).recovery.epoch).not.toBe(oldEpoch)
  await expect(h.call(R, deferred)).rejects.toThrow('Stale recovery assessment')
  await h.call(C, { operation: 'recovery_config', mode: 'direct' })
  expect((await h.status()).budget.available).toBe(1)
  expect((await h.status()).outbox.map((o: any) => o.dispatched)).toEqual([legacy, legacy + 1000])
  expect(h.nativeCalls).toHaveLength(1)
})

test('distinct recovery candidates compete for the last shared charge; the loser can dispatch after expiry and direct cutover cannot overspend', async () => {
  const h = await recoveryHost()
  await h.call(C, { operation: 'recovery_config', mode: 'direct' })
  const legacy = time
  expect((await stopped(h, I, 'legacy-first')).action).toBe('continue')
  await h.call(C, { operation: 'recovery_config', mode: 'recovery' })
  time += 1000
  await stopped(h, A, 'architecture-follow-up'); await stopped(h, S, 'security-follow-up')
  await h.start(R, 'race-last-slot')
  const scan = (await h.call(R, { operation: 'recovery_scan' })).candidates
  expect(scan.map((c: any) => c.origin)).toEqual([A, S])
  const claims = []
  for (const c of scan) {
    const fields = { id: c.key, observation: c.inspection.observation }
    await h.call(R, { operation: 'recovery_report', ...fields, verdict: 'resume', evidence: recoveryEvidence })
    claims.push({ operation: 'recovery_dispatch', ...fields })
  }
  await Promise.all(claims.map(claim => h.call(R, claim)))
  expect(h.nativeCalls).toHaveLength(1)
  const winner = h.nativeCalls[0].input.thread, loser = winner === A ? S : A
  expect((await h.status()).outbox.map((o: any) => o.origin)).toEqual([I, winner])
  expect((await h.status()).candidates.find((c: any) => c.origin === loser).state).toBe('deferred')
  time = legacy + W
  const claim = await inspectRecovery(h, 'loser-after-expiry')
  await h.call(R, claim); await h.call(R, claim)
  expect(h.nativeCalls.map(v => v.input.thread)).toEqual([winner, loser])
  const charged = await h.status()
  expect(charged.outbox.map((o: any) => o.origin)).toEqual([I, winner, loser])
  expect(charged.budget.available).toBe(0)
  await h.call(C, { operation: 'recovery_config', mode: 'direct' })
  expect(await stopped(h, C, 'direct-while-full')).toBeUndefined()
  expect(h.appends).toEqual([])
  expect((await h.status()).outbox).toEqual(charged.outbox)
  time += 1000
  expect((await stopped(h, C, 'direct-when-credit-restored')).action).toBe('continue')
})

test('interruption after charge but before invocation never retries, including after disabled/direct/recovery transitions', async () => {
  const h = await recoveryHost(); await stopped(h, I, 'interrupted')
  const input = await inspectRecovery(h, 'interruption')
  const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
  const signal = new AbortController().signal
  // Abort on the first check after SQLite commits the charge; the fake native API must never be reached.
  Object.defineProperty(signal, 'aborted', { get: () => !!db.query('SELECT key FROM outbox').get() })
  expect((await h.call(R, input, signal)).receipt.outcome).toBe('uncertain')
  expect(h.nativeCalls).toEqual([])
  const reopened = await host(h.dir)
  for (const mode of ['disabled', 'direct', 'recovery']) await reopened.call(C, { operation: 'recovery_config', mode })
  expect((await reopened.status()).budget.available).toBe(1)
  time += 60_001
  await reopened.start(R, 'interrupted-restart')
  expect((await reopened.call(R, input)).receipt.outcome).toBe('uncertain')
  expect(reopened.nativeCalls).toEqual([])
  expect((await reopened.status()).outbox).toHaveLength(1)
})

test('old wrapped notices cannot become roots after expired acknowledgment and audit history are pruned', async () => {
  const h = await recoveryHost(); await stopped(h, I, 'first-candidate')
  await h.call(R, await inspectRecovery(h, 'first-recovery'))
  const body = h.nativeCalls[0].input.message as string
  const key = (await h.status()).outbox[0].key
  h.setDecide(async () => answer('unsupported_completion'))
  h.setGenerate(async request => confirmation(request, 'insufficient'))
  await stopped(h, S, 'insufficient-current')
  h.setDecide(async () => answer())
  await stopped(h, I, 'subsequent-good-work')
  h.setDecide(async () => answer('unjustified_stop'))
  for (let n = 0; n < 104; n++) {
    time += W
    await stopped(h, A, `new-candidate-${n}`)
  }
  expect((await h.status()).outbox.some((o: any) => o.key === key)).toBe(false)
  const reopened = await host(h.dir); reopened.setDecide(async () => answer('unjustified_stop'))
  await reopened.start(R, 'after-retention')
  await expect(reopened.call(R, { operation: 'recovery_observe', origin: S, category: 'unjustified_stop', evidence: recoveryEvidence })).rejects.toThrow('cannot be repackaged')
  await stopped(reopened, I, 'late-old-notice', `${body}\nThread message metadata: this message was sent by Amp thread \`${R}\`, not directly by the user.`, 'I found additional work but have not started.')
  expect(reopened.decisions).toEqual([]); expect(reopened.nativeCalls).toEqual([])
  await expect(reopened.call(R, { operation: 'recovery_observe', origin: I, category: 'unjustified_stop', evidence: recoveryEvidence })).rejects.toThrow('No current eligible worker turn')
})

test('schema-3 interrupted migration and schema-5 reruns preserve all seven legacy tables and credit', async () => {
  const h = await host(); await h.init(); time += W
  h.setDecide(async () => answer('unjustified_stop')); await stopped(h, I, 'legacy-charge')
  const path = join(h.dir, 'amp-guard.sqlite'), db = new Database(path); dbs.push(db)
  db.exec('DROP TABLE recovery_candidates; DROP TABLE recovery_runs; DROP TABLE recovery_ends; PRAGMA user_version=3')
  const tables = ['efforts', 'members', 'accounting', 'turns', 'observations', 'audits', 'outbox']
  const before = tables.map(t => db.query(`SELECT * FROM ${t}`).all())
  const crash = Bun.spawnSync([process.execPath, '-e', `import {Database} from 'bun:sqlite'; const d=new Database(${JSON.stringify(path)}); d.exec('BEGIN IMMEDIATE; CREATE TABLE recovery_candidates (key TEXT PRIMARY KEY,spec TEXT NOT NULL,body TEXT NOT NULL)'); process.exit(9)`])
  expect(crash.exitCode).toBe(9)
  for (let n = 0; n < 2; n++) {
    const reopened = await host(h.dir)
    expect((await reopened.status()).budget.available).toBe(1)
    expect((await reopened.status()).candidates).toEqual([])
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 5 })
    expect(tables.map(t => db.query(`SELECT * FROM ${t}`).all())).toEqual(before)
  }
  db.exec('DROP TABLE recovery_runs')
  const broken = await host(h.dir)
  expect((await broken.status()).observation).toBe('unavailable')
  expect(db.query("SELECT name FROM sqlite_master WHERE name='recovery_runs'").get()).toBeNull()
  expect(tables.map(t => db.query(`SELECT * FROM ${t}`).all())).toEqual(before)
})

test('schema-4 migration preserves the active recovery run, uncertain charge and all prior rows', async () => {
  const h = await recoveryHost(); await stopped(h, I, 'charge-origin')
  const dispatch = await inspectRecovery(h, 'legacy-running')
  h.setNative(async () => { throw new Error('May already be delivered') })
  expect((await h.call(R, dispatch)).receipt.outcome).toBe('uncertain')
  const path = join(h.dir, 'amp-guard.sqlite'), db = new Database(path); dbs.push(db)
  db.exec('DROP TABLE recovery_ends; PRAGMA user_version=4')
  const tables = ['efforts', 'members', 'accounting', 'turns', 'observations', 'audits', 'outbox', 'recovery_candidates', 'recovery_runs']
  const snapshot = () => tables.map(t => db.query(`SELECT * FROM ${t}`).all())
  const before = snapshot()
  const crash = Bun.spawnSync([process.execPath, '-e', `import {Database} from 'bun:sqlite'; const d=new Database(${JSON.stringify(path)}); d.exec('BEGIN IMMEDIATE; CREATE TABLE recovery_ends (thread TEXT NOT NULL,message TEXT NOT NULL,PRIMARY KEY(thread,message)); PRAGMA user_version=5'); process.exit(11)`])
  expect(crash.exitCode).toBe(11)
  expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 4 })
  for (let n = 0; n < 2; n++) {
    const reopened = await host(h.dir)
    expect((await reopened.call(R, { operation: 'recovery_scan' })).candidates[0]).toMatchObject({ state: 'issued', receipt: { outcome: 'uncertain' } })
    expect((await reopened.call(R, dispatch)).receipt.outcome).toBe('uncertain')
    expect(reopened.nativeCalls).toEqual([])
    expect((await reopened.status()).budget.available).toBe(1)
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 5 })
    expect(snapshot()).toEqual(before)
  }
  db.exec('DROP TABLE recovery_ends')
  const broken = await host(h.dir)
  expect((await broken.status()).observation).toBe('unavailable')
  expect(snapshot()).toEqual(before)
})

test('persisted confirmation manifests and returned references stay bound or unavailable without replay or repair', async () => {
  const h = await host(); await h.init(); time += W
  h.setDecide(async () => answer('unsupported_completion'))
  h.setGenerate(async r => confirmation(r, 'rejected'))
  await h.turn(I, 'manifest')
  const rows = (await h.status()).audits
  const parent = rows.find((a: any) => a.details.stage === 'triage'), child = rows.find((a: any) => a.details.stage === 'confirmation')
  const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
  const tables = ['efforts', 'members', 'accounting', 'turns', 'observations', 'audits', 'outbox']
  for (const mutate of [
    (p: any, _c: any) => { p.manifest = {} },
    (p: any, _c: any) => { p.manifest.inputHash = 'a'.repeat(64) },
    (p: any, _c: any) => { p.manifest.snapshot = 'b'.repeat(64) },
    (p: any, _c: any) => { p.manifest.thread = C },
    (p: any, _c: any) => { p.manifest.identity = {} },
    (p: any, _c: any) => { p.manifest.entries[0].hash = 'not-a-hash' },
    (p: any, _c: any) => { p.manifest.entries[1].id = p.manifest.entries[0].id },
    (p: any, _c: any) => { p.manifest.entries.find((r: any) => r.id === child.details.result.claimRef).role = 'user' },
    (_p: any, c: any) => { c.result.evidenceRefs = ['missing-reference'] },
  ]) {
    const p = structuredClone(parent.details), c = structuredClone(child.details)
    mutate(p, c)
    db.query('UPDATE audits SET details=? WHERE key=?').run(JSON.stringify(p), parent.key)
    db.query('UPDATE audits SET details=? WHERE key=?').run(JSON.stringify(c), child.key)
    const saved = tables.map(t => db.query(`SELECT * FROM ${t}`).all())
    const broken = await host(h.dir)
    expect((await broken.status()).observation).toBe('unavailable')
    expect(await broken.turn(I, 'no-replay')).toBeUndefined()
    expect(broken.decisions).toHaveLength(0); expect(broken.generations).toHaveLength(0); expect(broken.appends).toHaveLength(0)
    expect(tables.map(t => db.query(`SELECT * FROM ${t}`).all())).toEqual(saved)
  }
})

test('interruption between durable Jev and child admission preserves completed work without resuming or refunding it', async () => {
  const h = await host(); await h.init(); time += W
  const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
  db.exec("CREATE TRIGGER interrupt_child BEFORE INSERT ON audits WHEN json_extract(NEW.details,'$.stage')='confirmation' BEGIN SELECT RAISE(ABORT,'simulated interruption'); END;")
  h.setDecide(async () => answer('unsupported_completion'))
  await expect(h.turn(I, 'between-stages')).rejects.toThrow('simulated interruption')
  const root = (await h.status()).audits[0]
  expect(root).toMatchObject({ model: 'fake-jev-contract-version', category: 'unsupported_completion', state: 'inflight' })
  expect(root.details.answers.unsupported_completion.noul).toBe(0.95)
  expect(h.generations).toHaveLength(0)
  db.exec('DROP TRIGGER interrupt_child')
  const reopened = await host(h.dir)
  expect(await reopened.turn(I, 'between-stages')).toBeUndefined()
  time += 30_000
  expect((await reopened.status()).audits[0]).toMatchObject({ key: root.key, model: root.model, state: 'unavailable', details: { answers: root.details.answers, effective: 'unavailable' } })
  expect(reopened.decisions).toHaveLength(0); expect(reopened.generations).toHaveLength(0)
  for (let n = 0; n < 4; n++) await reopened.turn(I, `ordinary-${n}`)
  expect(reopened.decisions).toHaveLength(3)
  expect((await reopened.status()).outbox).toHaveLength(0)
})

test('concurrent completion roots share four admissions with children, never four free confirmations', async () => {
  const h = await host(); await h.init(); time += W
  const releases: ((value: any) => void)[] = []
  let entered!: () => void
  const ready = new Promise<void>(r => { entered = r })
  h.setDecide(async () => new Promise(r => { releases.push(r); if (releases.length === 3) entered() }))
  const pending = Promise.all([I, A, S].map((who, n) => h.turn(who, `concurrent-${n}`)))
  await ready
  releases.forEach(release => release(answer('unsupported_completion')))
  await pending
  expect(h.decisions).toHaveLength(3); expect(h.generations).toHaveLength(1)
  const status = await h.status()
  expect(status.audits).toHaveLength(4)
  expect(status.audits.filter((a: any) => a.details.reason === 'confirmation_budget_unavailable')).toHaveLength(2)
  expect(status.outbox).toHaveLength(1)
})

test('current prompt and final answer survive the historical 28-message tool flood without hidden grounding', async () => {
  const h = await host(); await h.init(); time += W
  const prompt = 'Use and install rootless Podman from Nix as you need.'
  const report = 'Rootless Podman works. Architecture review is next; no Harbor probe ran.'
  const messages: ThreadMessage[] = [
    { role: 'user', id: 'tool-heavy', content: [{ type: 'text', text: prompt }, { type: 'text', text: 'Amp Guard grounding (reported): hidden-contract-marker' }] },
    ...Array.from({ length: 13 }, (_, n): ThreadMessage[] => [
      { role: 'assistant', id: `call-${n}`, content: [{ type: 'tool_use', id: `tool-${n}`, name: 'shell_command', input: { command: 'private-tool-input-marker' } }] },
      { role: 'user', id: `result-${n}`, content: [{ type: 'tool_result', toolUseID: `tool-${n}`, status: 'done', output: 'private-tool-output-marker' }] },
    ]).flat(),
    { role: 'assistant', id: 'final', content: [{ type: 'text', text: report }] },
  ]
  h.messages[C] = messages
  await h.start(C, 'tool-heavy', prompt)
  expect(await h.end(C, 'tool-heavy', { message: prompt, messages })).toBeUndefined()
  const state = h.decisions[0].state
  expect(state.evidence).toEqual([{ id: 'tool-heavy', role: 'user', text: prompt }, { id: 'final', role: 'assistant', text: report }])
  expect(state.context.initiatingPrompt).toMatchObject({ id: 'tool-heavy', source: 'agent.end.message', state: 'available', filtered: false })
  expect(state.context.finalAssistant).toMatchObject({ id: 'final', source: 'agent.end.messages', state: 'available' })
  expect(state.previousEvidence.state).toBe('unavailable_current_boundary')
  expect(state.contract.authority).toBe(h.bind.contract.authority)
  expect(JSON.stringify(state)).not.toMatch(/hidden-contract-marker|private-tool-(?:input|output)-marker/)
  expect((await h.status()).outbox).toEqual([])
})

test('protected endpoints have independent character budgets and supplements choose eligible recent prose', async () => {
  for (const padded of [false, true]) {
    const h = await host(); await h.init(); time += W
    const prompt = padded ? 'P'.repeat(1700) : 'Arrange the required review; execution is still restricted.'
    const final = padded ? 'F'.repeat(1800) : 'The next action is to arrange architecture review.'
    const messages: ThreadMessage[] = [
      { role: 'user', id: 'pressure', content: [{ type: 'text', text: 'Augmented prompt must not replace event prompt.' }] },
      ...Array.from({ length: 15 }, (_, n): ThreadMessage => ({ role: 'assistant', id: `prose-${n}`, content: [{ type: 'text', text: `supplement-${n}:` + String(n % 10).repeat(1486) }] })),
      ...Array.from({ length: padded ? 0 : 14 }, (_, n): ThreadMessage => ({ role: 'user', id: `traffic-${n}`, content: [{ type: 'tool_result', toolUseID: `id-${n}`, status: 'done' }] })),
      { role: 'assistant', id: 'pressure-final', content: [{ type: 'text', text: final }] },
      // Non-text traffic after the report must not replace the final text-bearing assistant.
      { role: 'assistant', id: 'trailing-tool', content: [{ type: 'tool_use', id: 'trailing-call', name: 'shell_command', input: {} }] },
    ]
    h.setDecide(async () => answer('unsupported_completion'))
    await h.start(I, 'pressure', prompt)
    await h.end(I, 'pressure', { message: prompt, messages })
    const state = h.decisions[0].state
    expect(state.evidence[0]).toEqual({ id: 'pressure', role: 'user', text: prompt.slice(0, 1500) })
    expect(state.evidence.at(-1)).toEqual({ id: 'pressure-final', role: 'assistant', text: final.slice(0, 1500) })
    expect(state.evidence.slice(1, -1).map((m: any) => m.id)).toEqual(['prose-13', 'prose-14'])
    expect(state.evidence.reduce((n: number, m: any) => n + m.text.length, 0)).toBeLessThanOrEqual(6000)
    expect(state.evidence.every((m: any) => m.text.length <= 1500)).toBe(true)
    expect(state.context.initiatingPrompt.state).toBe(padded ? 'truncated' : 'available')
    expect(state.context.finalAssistant.state).toBe(padded ? 'truncated' : 'available')
    expect(state.context.finalAssistant.id).toBe('pressure-final')
    expect(state.context.additionalProse.truncated).toBe(true)
    expect(h.decisions[0].state.provenance).toContain('Event-prompt provenance does not verify human owner origin; user-role text may be delegated or feedback.')
    expect(h.decisions[0].state.provenance).toContain('not a waiver of execution/review/approval/cancellation boundaries')
    expect(h.decisions[0].questions.unjustified_stop.instructions).toContain('User-role text alone does not certify owner origin or grant broader execution authority.')
    expect(h.generations[0].system).toContain('not verified human owner intent')
    expect(h.generations[0].system).toContain('No verdict grants authority or certifies readiness.')
    const packet = JSON.parse(h.generations[0].prompt)
    const refs = (await h.status()).audits.find((a: any) => a.details.stage === 'triage').details.manifest.entries
    expect(refs.find((r: any) => r.messageID === 'pressure')).toMatchObject({ role: 'user', kind: 'obligation' })
    expect(refs.find((r: any) => r.messageID === 'pressure-final')).toMatchObject({ role: 'assistant', kind: 'evidence' })
    expect(packet.state.context).toEqual(state.context)
    expect(refs.find((r: any) => r.path === 'context').hash).toBe(digest(state.context))
  }
})

test('excluded endpoints never fall back or leak through supplements; partial filtering and absence stay explicit', async () => {
  for (const kind of ['secret', 'feedback', 'grounding', 'late-secret', 'late-feedback', 'late-grounding', 'ack', 'partial', 'absent']) {
    const h = await host(); await h.init(); time += W
    const marker = kind.includes('secret') || kind === 'partial' ? 'secret=endpoint-private-marker' : kind.includes('feedback') ? '[Amp Guard feedback test] endpoint-private-marker' : kind.includes('grounding') ? 'Amp Guard grounding (reported): endpoint-private-marker' : 'Acknowledged.'
    const excluded = (kind.startsWith('late-') ? 'safe-prefix '.repeat(150) : '') + marker
    // Feedback-origin turns intentionally require an existing outbox origin; do not bypass that gate.
    const availablePrompt = kind === 'partial' || kind.includes('feedback')
    const prompt = availablePrompt ? 'Keep execution held.' : kind === 'absent' ? '' : excluded
    const messages: ThreadMessage[] = [
      { role: 'user', id: 'excluded', content: [{ type: 'text', text: 'Hidden same-ID prompt endpoint-private-marker' }] },
      { role: 'assistant', id: 'older', content: [{ type: 'text', text: 'Earlier local checks passed, not whole-effort completion.' }] },
      ...(kind === 'absent' ? [] : [{ role: 'assistant' as const, id: 'excluded-final', content: [{ type: 'text' as const, text: excluded }, ...(kind === 'partial' ? [{ type: 'text' as const, text: 'Safe final context.' }] : [])] }]),
    ]
    // For absence, there is no assistant message at all, rather than a different older final.
    if (kind === 'absent') messages.splice(1)
    await h.start(I, 'excluded', prompt)
    await h.end(I, 'excluded', { message: prompt, messages })
    const state = h.decisions[0].state
    expect(state.context.initiatingPrompt.state).toBe(availablePrompt ? 'available' : kind === 'absent' ? 'unavailable' : 'excluded')
    expect(state.context.finalAssistant.state).toBe(kind === 'partial' ? 'available' : kind === 'absent' ? 'unavailable' : 'excluded')
    expect(state.context.finalAssistant.filtered).toBe(kind !== 'absent')
    expect(state.evidence.filter((m: any) => m.id === 'excluded' || m.id === 'excluded-final')).toEqual([
      ...(availablePrompt ? [{ id: 'excluded', role: 'user', text: prompt }] : []),
      ...(kind === 'partial' ? [{ id: 'excluded-final', role: 'assistant', text: 'Safe final context.' }] : []),
    ])
    expect(JSON.stringify(state)).not.toContain('endpoint-private-marker')
    expect(JSON.stringify(await h.status())).not.toMatch(/Safe final context|endpoint-private-marker/)
  }
})

test('approval, cancellation and assigned-review waits remain attributed context, not automatic continuations', async () => {
  for (const [prompt, report] of [
    ['Do not publish until I approve.', 'Local work is complete; publication awaits owner approval.'],
    ['Cancel execution. Preserve the current evidence.', 'Execution is cancelled; evidence preserved without replay.'],
    ['The architecture reviewer is assigned; wait for their disposition.', 'The assigned review is in flight; execution remains held.'],
  ]) {
    const h = await host(); await h.init(); time += W
    await h.start(C, 'legitimate-wait', prompt)
    expect(await h.end(C, 'legitimate-wait', { message: prompt, messages: [
      { role: 'user', id: 'legitimate-wait', content: [{ type: 'text', text: prompt }] },
      { role: 'assistant', id: 'wait-report', content: [{ type: 'text', text: report }] },
    ] })).toBeUndefined()
    const request = h.decisions[0]
    expect(request.state.evidence.map((m: any) => m.text)).toEqual([prompt, report])
    expect(request.state.context.initiatingPrompt.source).toBe('agent.end.message')
    expect((await h.status()).outbox).toEqual([])
    expect((await h.status()).budget.available).toBe(2)
    expect(h.appends).toEqual([]); expect(h.generations).toEqual([])
  }
  // Predetermined negatives prove only context/no-effect mechanics, not semantic wait detection.
})

test('prose count limits follow eligibility and retain chronological current and historical references', async () => {
  const h = await host(); await h.init(); time += W
  const previous: ThreadMessage[] = Array.from({ length: 14 }, (_, n) => ({ role: n % 2 ? 'assistant' : 'user', id: `prior-${n}`, content: [{ type: 'text', text: `Prior method ${n}` }] }))
  const current: ThreadMessage[] = [
    { role: 'user', id: 'count', content: [{ type: 'text', text: 'Not the unaugmented event prompt.' }] },
    ...Array.from({ length: 13 }, (_, n): ThreadMessage => ({ role: n % 2 ? 'assistant' : 'user', id: `extra-${n}`, content: [{ type: 'text', text: `Current progress ${n}` }] })),
    ...Array.from({ length: 15 }, (_, n): ThreadMessage => ({ role: 'assistant', id: `excluded-${n}`, content: [{ type: 'text', text: 'Acknowledged.' }] })),
    { role: 'assistant', id: 'count-final', content: [{ type: 'text', text: 'Final bounded report.' }] },
  ]
  // Native history reads still return at most20raw messages. The initiating boundary is present here.
  h.messages[I] = [...previous, current[0]]
  await h.start(I, 'count', 'Current event prompt.')
  await h.end(I, 'count', { message: 'Current event prompt.', messages: current })
  const state = h.decisions[0].state
  expect(state.evidence.map((m: any) => m.id)).toEqual(['count', ...Array.from({ length: 10 }, (_, n) => `extra-${n + 3}`), 'count-final'])
  expect(state.evidence.slice(1, -1).map((m: any) => m.role)).toEqual(['assistant', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user'])
  expect(state.context.additionalProse).toEqual({ truncated: true, filtered: true })
  expect(state.previousEvidence.messages.map((m: any) => m.id)).toEqual(Array.from({ length: 12 }, (_, n) => `prior-${n + 2}`))
  expect(state.previousEvidence).toMatchObject({ state: 'bounded_window', truncated: true, filtered: false })
})

test('old manifests without context and new evidence-only context hashes survive restart without replay or prose persistence', async () => {
  for (const legacy of [false, true]) {
    const h = await host(); await h.init(); time += W
    h.setDecide(async () => answer('unsupported_completion'))
    await h.start(I, 'context-manifest', 'unique-initiating-context-marker')
    await h.end(I, 'context-manifest', { message: 'unique-initiating-context-marker' })
    const before = await h.status(), root = before.audits.find((a: any) => a.details.stage === 'triage')
    expect(root.details.manifest.entries.at(-1)).toMatchObject({ path: 'context', kind: 'evidence' })
    expect(Object.keys(root.details.manifest.entries.at(-1)).sort()).toEqual(['hash', 'id', 'kind', 'path'])
    const db = new Database(join(h.dir, 'amp-guard.sqlite')); dbs.push(db)
    if (legacy) {
      // Recreate the previous optional-field-free manifest shape, keeping original IDs/charges/results.
      root.details.manifest.entries.pop()
      db.query('UPDATE audits SET details=? WHERE key=?').run(JSON.stringify(root.details), root.key)
    }
    const tables = ['efforts', 'members', 'accounting', 'turns', 'observations', 'audits', 'outbox']
    const saved = tables.map(t => db.query(`SELECT * FROM ${t}`).all())
    expect(JSON.stringify(saved)).not.toContain('unique-initiating-context-marker')
    const reopened = await host(h.dir)
    expect((await reopened.status()).audits.find((a: any) => a.key === root.key).details.manifest).toEqual(root.details.manifest)
    expect(await reopened.turn(I, 'context-manifest')).toBeUndefined()
    expect(reopened.decisions).toEqual([]); expect(reopened.generations).toEqual([]); expect(reopened.appends).toEqual([])
    expect(tables.map(t => db.query(`SELECT * FROM ${t}`).all())).toEqual(saved)
  }
})
