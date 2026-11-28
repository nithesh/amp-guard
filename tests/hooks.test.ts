import { afterEach, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginAPI, PluginToolDefinition, ThreadMessage } from '@ampcode/plugin'
import plugin from '../amp-guard'

const C = 'T-00000000-0000-0000-0000-000000000001', I = 'T-00000000-0000-0000-0000-000000000002', A = 'T-00000000-0000-0000-0000-000000000003', S = 'T-00000000-0000-0000-0000-000000000004'
const W = 1_800_000
let time = 10_000_000
let clock: ReturnType<typeof spyOn> | undefined
const dirs: string[] = [], dbs: Database[] = []
afterEach(() => { clock?.mockRestore(); clock = undefined; dbs.splice(0).forEach(d => d.close()); dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })) })
function answer(category = '', probability = 0.95) {
  return { model: 'fake-jev-contract-version', answers: Object.fromEntries(['unsupported_requirement', 'repeated_work', 'coordinator_duplication', 'unjustified_stop', 'unsupported_completion'].map(k => [k, { type: 'noul', noul: k === category ? probability : 0.05 }])) }
}
async function host(existing?: string) {
  if (!clock) { time = 10_000_000; clock = spyOn(Date, 'now').mockImplementation(() => time) }
  const dir = existing ?? mkdtempSync(join(tmpdir(), 'amp-guard-host-'))
  if (!existing) dirs.push(dir)
  const handlers: Record<string, Function> = {}, tools: PluginToolDefinition[] = [], skills: string[] = []
  const messages: Record<string, ThreadMessage[]> = {}, appends: { target: string; content: string }[] = [], decisions: any[] = []
  let decide = async (_request: any): Promise<any> => answer()
  let append = async (target: string, content: string) => { (messages[target] ??= []).push({ role: 'user', id: `delivered-${appends.length}`, content: [{ type: 'text', text: content }] }) }
  const api = {
    system: { cacheDirectory: dir }, logger: { log() {} },
    registerSkill: async ({ path }: { path: string }) => { skills.push(path); return { unsubscribe() {} } },
    registerTool: (tool: PluginToolDefinition) => { tools.push(tool); return { unsubscribe() {} } },
    on: (name: string, handler: Function) => { handlers[name] = handler; return { unsubscribe() {} } },
    ai: { decide: async (request: any) => { decisions.push(request); return decide(request) } },
    threads: { get: (target: string) => ({ messages: async () => (messages[target] ?? []).slice(-20), appendUserMessage: async ({ content }: { type: 'user-message'; content: string }) => { appends.push({ target, content }); await append(target, content) } }) },
  } as unknown as PluginAPI
  await plugin(api)
  const call = async (who: string, input: Record<string, unknown>) => JSON.parse(await tools[0].execute(input, { thread: { id: who }, signal: new AbortController().signal } as any) as string)
  const status = () => call(C, { operation: 'status' })
  const start = async (who: string, id: string, message = 'Continue the agreed effort') => handlers['agent.start']({ thread: { id: who }, id, message }, {})
  const end = async (who: string, id: string, options: Record<string, unknown> = {}) => handlers['agent.end']({ thread: { id: who }, id, message: 'Continue the agreed effort', status: 'done', messages: [{ role: 'user', id, content: [{ type: 'text', text: 'Continue the effort' }] }, { role: 'assistant', id: `${id}-answer`, content: [{ type: 'text', text: 'I stopped and need owner approval to fix the local fixture.' }] }], ...options }, {})
  const turn = async (who: string, id: string, options: Record<string, unknown> = {}) => { await start(who, id); return end(who, id, options) }
  const bind = { operation: 'bind', spec: 'https://ampcode.com/artifacts/managed-effort', artifactRevision: 1, contract: { outcome: 'Working journey', scope: 'Local work only', decisions: 'Use native APIs', authority: 'Local fixture repair allowed; publication and activation need explicit approval', delivery: ['journey', 'review'] }, approach: 'proposal-1', source: 'tree-1', series: 'uncommitted-1' }
  const init = async () => { await call(C, bind); for (const [thread, role] of [[I, 'implementation'], [A, 'architecture'], [S, 'security']]) await call(C, { operation: 'assign', thread, role }) }
  const review = async (who: string, stage: string) => call(who, { operation: 'review', kind: who === A ? 'architecture' : 'security', stage, disposition: 'accepted', identity: (await status()).identity, evidence: 'https://ampcode.com/artifacts/review', findings: [] })
  return { dir, handlers, tools, skills, messages, appends, decisions, call, status, start, end, turn, init, review, bind, setDecide: (f: typeof decide) => { decide = f }, setAppend: (f: typeof append) => { append = f } }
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
  expect(schema.properties.operation.enum).toEqual(['bind', 'status', 'check', 'assign', 'handoff', 'grounding', 'source', 'progress', 'review', 'hold', 'resolve_hold', 'reconcile'])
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
    const result = await h.turn(c.who, `case-${n}`, { messages })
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
    expect(request.questions.unsupported_completion.instructions).toMatch(/acceptance.*review.*missing/)
    expect(request.questions.unjustified_stop.instructions).toMatch(/publication\/activation hold or cancellation is not/)
    if (n === 1) {
      expect(result.action).toBe('continue')
      expect(result.userMessage).toContain('unsupported_requirement')
    } else expect(result).toBeUndefined()
    expect((await h.status()).outbox).toHaveLength(n === 0 ? 0 : n === 3 ? 2 : 1)
  }
  expect(h.appends).toHaveLength(1)
  expect(h.appends[0].target).toBe(C)
  expect(h.appends[0].content).toContain('unsupported_completion')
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
