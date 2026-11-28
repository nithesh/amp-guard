import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../amp-guard/state'
import { checkpoint } from '../amp-guard/checkpoint'

const ids = ['1', '2', '3', '4', '5'].map(n => `T-00000000-0000-0000-0000-00000000000${n}`)
const [coordinator, implementation, architecture, security, successor] = ids
const dirs: string[] = [], stores: Store[] = []
afterEach(() => { stores.splice(0).forEach(s => s.close()); dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true })) })
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'amp-guard-')); dirs.push(dir)
  const path = join(dir, 'guard.sqlite'), store = new Store(path); stores.push(store)
  const call = (who: string, input: Record<string, unknown>) => checkpoint(store, who, input) as any
  const contract = { outcome: 'Deliver working journey', scope: 'Inactive local only', decisions: 'Native APIs', authority: 'Repair fixtures locally; no activation or publishing', delivery: ['journey exercised', 'reviews closed'] }
  const bind = { operation: 'bind', spec: 'https://ampcode.com/artifacts/test-effort', artifactRevision: 1, contract, approach: 'design-a', source: 'source-a', series: 'series-a' }
  call(coordinator, bind)
  for (const [thread, role] of [[implementation, 'implementation'], [architecture, 'architecture'], [security, 'security']]) call(coordinator, { operation: 'assign', thread, role })
  const state = () => call(coordinator, { operation: 'status' })
  const review = (who: string, stage = 'source', disposition = 'accepted') => call(who, { operation: 'review', kind: who === architecture ? 'architecture' : 'security', stage, disposition, identity: state().identity, evidence: 'https://ampcode.com/artifacts/review-evidence', findings: disposition === 'accepted' ? [] : ['open-finding'] })
  return { store, path, call, state, review, bind, contract }
}

test('binding, role separation and rerun preserve completed state across restart', () => {
  const { store, path, call, state, review, bind } = setup()
  review(architecture, 'design')
  expect(() => call(implementation, { operation: 'assign', thread: successor, role: 'security' })).toThrow('coordinator')
  expect(() => call(implementation, { operation: 'review', kind: 'security', stage: 'source', disposition: 'accepted', identity: state().identity, evidence: 'fixture', findings: [] })).toThrow('independent reviewer')
  expect(() => call(coordinator, { operation: 'assign', thread: implementation, role: 'architecture' })).toThrow('different assignment')
  const before = state()
  expect(call(coordinator, bind)).toEqual(before)
  const reopened = new Store(path); stores.push(reopened)
  expect(checkpoint(reopened, coordinator, { operation: 'status' })).toEqual(before)
  expect(() => call(coordinator, { operation: 'source', source: 'bad', series: 'x', spoofedCaller: security })).toThrow('Unknown field')
  expect(state().identity).toEqual(before.identity)
})

test('readiness needs latest independent exact-source reviews and all acceptance, not artifact status edits', () => {
  const { call, state, review, contract } = setup()
  call(implementation, { operation: 'progress', phase: 'readiness', evidence: ['ordinary test run'], acceptance: ['journey exercised'] })
  expect(state().missing).toEqual(['architecture-design', 'architecture-source', 'security-source', 'acceptance:reviews closed'])
  review(architecture, 'design'); review(architecture); review(security)
  const acceptedAt = state().reviews[0].artifactRevision
  call(coordinator, { operation: 'grounding', artifactRevision: 2, contract, evidence: 'Read revision 2; Current position only changed' })
  expect(state().reviews[0].artifactRevision).toBe(acceptedAt)
  expect(state().missing).toEqual(['acceptance:reviews closed'])
  call(implementation, { operation: 'progress', phase: 'readiness', evidence: [], acceptance: contract.delivery })
  expect(state().missing).toEqual(['delivery-evidence'])
  expect(state().ready).toBe(false)
  call(implementation, { operation: 'progress', phase: 'readiness', evidence: ['ordinary tests'], acceptance: contract.delivery })
  expect(state().ready).toBe(true)
  review(security, 'source', 'changes_requested')
  expect(state().missing).toEqual(['security-source'])
  review(security)
  const oldSource = state().identity
  call(implementation, { operation: 'source', source: 'source-b', series: 'series-a' })
  expect(state().missing).toEqual(['architecture-source', 'security-source', 'delivery-evidence', 'acceptance:journey exercised', 'acceptance:reviews closed'])
  expect(state().ready).toBe(false)
  expect(() => call(security, { operation: 'review', kind: 'security', stage: 'source', disposition: 'accepted', identity: oldSource, evidence: 'old source', findings: [] })).toThrow('Stale')
  review(architecture); review(security)
  call(implementation, { operation: 'progress', phase: 'readiness', evidence: ['source-b tests'], acceptance: contract.delivery })
  expect(state().ready).toBe(true)
  const old = state().identity
  call(implementation, { operation: 'source', source: 'source-b', series: 'series-after-restack' })
  expect(state().missing).toEqual(['architecture-source', 'security-source', 'delivery-evidence', 'acceptance:journey exercised', 'acceptance:reviews closed'])
  expect(() => call(security, { operation: 'review', kind: 'security', stage: 'source', disposition: 'accepted', identity: old, evidence: 'stale', findings: [] })).toThrow('Stale')
  call(coordinator, { operation: 'grounding', artifactRevision: 3, contract: { ...contract, authority: 'Changed authority' }, evidence: 'Material authority change' })
  expect(state().missing).toContain('architecture-design')
})

test('fixture and publication holds record action-scoped independent dispositions, stale on source change', () => {
  const { call, state } = setup()
  for (const [id, action] of [['fixture', 'local fixture repair'], ['publish', 'publish plugin']]) call(implementation, { operation: 'hold', id, action, reason: 'Reported need for permission', evidence: 'owner authority section' })
  expect(() => call(implementation, { operation: 'resolve_hold', id: 'fixture', result: 'already_authorized', identity: state().identity, evidence: 'self approval' })).toThrow('another thread')
  call(coordinator, { operation: 'resolve_hold', id: 'fixture', result: 'already_authorized', identity: state().identity, evidence: 'Existing local repair authority' })
  call(coordinator, { operation: 'resolve_hold', id: 'publish', result: 'awaiting_authority', identity: state().identity, evidence: 'Publishing approval absent' })
  expect(state().holds.map((h: any) => h.resolution.result)).toEqual(['already_authorized', 'awaiting_authority'])
  call(implementation, { operation: 'hold', id: 'fixture', action: 'local fixture repair', reason: 'Reported need for permission', evidence: 'owner authority section' })
  expect(state().holds.find((h: any) => h.id === 'fixture').resolution.result).toBe('already_authorized')
  call(implementation, { operation: 'hold', id: 'fixture', action: 'local fixture repair', reason: 'New claimed blocker', evidence: 'new evidence reference' })
  expect(state().holds.find((h: any) => h.id === 'fixture').resolution).toBeUndefined()
  const old = state().identity
  call(implementation, { operation: 'source', source: 'new-source', series: 'series-a' })
  expect(() => call(coordinator, { operation: 'resolve_hold', id: 'fixture', result: 'already_authorized', identity: old, evidence: 'old authority' })).toThrow('Stale')
  call(coordinator, { operation: 'hold', id: 'coordinator-hold', action: 'local analysis', reason: 'unsure', evidence: 'spec authority' })
  expect(() => call(coordinator, { operation: 'resolve_hold', id: 'coordinator-hold', result: 'already_authorized', identity: state().identity, evidence: 'self' })).toThrow('another thread')
  call(architecture, { operation: 'resolve_hold', id: 'coordinator-hold', result: 'already_authorized', identity: state().identity, evidence: 'independent authority assessment' })
})

test('successor handoff preserves provenance and active role ownership without duplicate assignment', () => {
  const { call, state } = setup()
  const handoff = { operation: 'handoff', from: implementation, to: successor, evidence: 'https://ampcode.com/artifacts/continuity' }
  call(coordinator, handoff); call(coordinator, handoff)
  expect(state().handoffs).toHaveLength(1)
  expect(() => call(implementation, { operation: 'status' })).toThrow('Unbound')
  expect(call(successor, { operation: 'status' }).role).toBe('implementation')
})

test('former coordinator can reconcile an identical handoff retry without regaining authority', () => {
  const { call } = setup()
  const handoff = { operation: 'handoff', from: coordinator, to: successor, evidence: 'https://ampcode.com/artifacts/coordinator-continuity' }
  const completed = call(coordinator, handoff)
  expect(call(coordinator, handoff)).toEqual(completed)
  expect(call(successor, { operation: 'status' }).coordinator).toBe(successor)
  expect(() => call(coordinator, { operation: 'assign', thread: coordinator, role: 'architecture' })).toThrow('Unbound')
})
