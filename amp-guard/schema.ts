const s = { type: 'string', minLength: 1, maxLength: 2000 }
const short = { type: 'string', minLength: 1, maxLength: 200 }
const strings = { type: 'array', maxItems: 30, items: { type: 'string', minLength: 1, maxLength: 500 } }
const revision = { type: 'integer', minimum: 1 }
function obj(properties: Record<string, object>, optional: string[] = []) {
  return { type: 'object' as const, properties, required: Object.keys(properties).filter(k => !optional.includes(k)), additionalProperties: false }
}
const contract = obj({ outcome: s, scope: s, decisions: s, authority: s, delivery: { ...strings, minItems: 1, uniqueItems: true } })
const identity = obj({ grounding: short, approach: short, source: short, series: short })
const choice = (...values: string[]) => ({ type: 'string', enum: values })
function operation(name: string, fields: Record<string, object> = {}, optional: string[] = []) {
  return obj({ operation: { const: name }, ...fields }, optional)
}

export const inputSchema = {
  type: 'object' as const,
  // Native discovery reads root properties; oneOf retains operation-specific validation.
  properties: {
    operation: choice('bind', 'status', 'check', 'assign', 'handoff', 'grounding', 'source', 'progress', 'review', 'hold', 'resolve_hold', 'reconcile'),
    boundary: choice('implementing', 'readiness'),
    spec: s, artifactRevision: revision, contract, approach: short, source: short, series: short,
    thread: short, role: choice('implementation', 'architecture', 'security'),
    from: short, to: short, evidence: { anyOf: [s, strings] },
    phase: choice('planning', 'implementing', 'readiness'), acceptance: strings,
    kind: choice('architecture', 'security'), stage: choice('design', 'source'), identity,
    disposition: choice('accepted', 'changes_requested'), findings: strings,
    id: short, action: short, reason: s, result: choice('already_authorized', 'awaiting_authority', 'unresolved'),
  },
  required: ['operation'],
  additionalProperties: false,
  oneOf: [
    operation('bind', { spec: s, artifactRevision: revision, contract, approach: short, source: short, series: short }),
    operation('status'),
    operation('check', { boundary: choice('implementing', 'readiness') }),
    operation('assign', { thread: short, role: choice('implementation', 'architecture', 'security') }),
    operation('handoff', { from: short, to: short, evidence: s }),
    operation('grounding', { artifactRevision: revision, contract, evidence: s }),
    operation('source', { source: short, series: short, approach: short }, ['approach']),
    operation('progress', { phase: choice('planning', 'implementing', 'readiness'), evidence: strings, acceptance: strings }),
    operation('review', { kind: choice('architecture', 'security'), stage: choice('design', 'source'), identity, disposition: choice('accepted', 'changes_requested'), evidence: s, findings: strings }),
    operation('hold', { id: short, action: short, reason: s, evidence: s }),
    operation('resolve_hold', { id: short, result: choice('already_authorized', 'awaiting_authority', 'unresolved'), evidence: s, identity }),
    operation('reconcile'),
  ],
}
