import type { AgentEndEvent, ThreadMessage } from '@ampcode/plugin'

export const FEEDBACK = '[Amp Guard feedback '
export const RECOVERY = '[Amp Guard recovery '
export const COORDINATION_ADVICE = 'Inspect the referenced turn and current role responsibilities. Restore direct implementer–reviewer exchanges where relaying is unnecessary, reassess redundant launches, and reconcile ownership and the owner-facing home through the coordinating skill’s transition/closure procedure. Preserve required reviews and legitimate separate roles; this advice does not authorize merging contracts, reassigning roles or archiving threads.'
export const isNotice = (value: string) => value.includes(FEEDBACK) || value.includes(RECOVERY)
// Best effort, intentionally omits an entire block rather than retaining a redacted copy.
export function sensitive(value: string): boolean {
  return /(?:\b(?:api[_ -]?key|password|passwd|secret|access[_ -]?token|authorization|credential)\s*[:=]|\bBearer\s+\S+|\b(?:sk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|https?:\/\/[^\s/]+:[^\s/]+@)/i.test(value)
}
function prose(message: ThreadMessage) {
  const blocks = message.content.filter(b => b.type === 'text').map(b => b.text)
  // Check entire blocks before truncation, including markers beyond the retained prefix.
  // Native attribution may arrive as a separate text block accompanying the notice.
  if (message.role === 'user' && blocks.some(t => t.includes(RECOVERY))) return { text: '', filtered: true }
  const eligible = blocks.filter(t => !isNotice(t) && !t.includes('Amp Guard grounding (reported):') && !sensitive(t) && !/^(?:ok(?:ay)?|acknowledged|understood|thanks|following (?:the )?(?:amp guard|safeguard) feedback)[.!\s]*$/i.test(t.trim()))
  return { text: eligible.join('\n'), filtered: eligible.length !== blocks.length }
}

export function selectedProse(messages: ThreadMessage[], limit = 12, budget = 6000) {
  const eligible = messages.filter(m => m.role === 'user' || m.role === 'assistant').map(m => ({ id: m.id, role: m.role, ...prose(m) }))
  let remaining = budget, truncated = false
  const selected = eligible.filter(m => m.text)
  const result = selected.slice(-limit).reverse().flatMap(m => {
    const text = m.text.slice(0, Math.min(1500, remaining))
    remaining -= text.length
    if (text.length < m.text.length) truncated = true
    return text ? [{ id: m.id, role: m.role, text }] : []
  }).reverse()
  return { messages: result, truncated: truncated || selected.length > limit, filtered: eligible.some(m => m.filtered) }
}

type UserProse = Extract<ThreadMessage, { role: 'user' }>
type AssistantProse = Extract<ThreadMessage, { role: 'assistant' }>
export function boundedTurnProse(initiating: UserProse | undefined, final: AssistantProse | undefined, messages: ThreadMessage[], sources: [string, string]) {
  const slot = (message: Extract<ThreadMessage, { role: 'user' | 'assistant' }> | undefined, source: string) => {
    const value = message ? prose(message) : { text: '', filtered: false }
    const text = value.text.slice(0, 1500)
    const state = !message || !message.content.some(b => b.type === 'text' && b.text.length) ? 'unavailable' : !text ? 'excluded' : value.text.length > text.length ? 'truncated' : 'available'
    return {
      messages: text && message ? [{ id: message.id, role: message.role, text }] : [],
      status: { source, ...(message ? { id: message.id } : {}), state, filtered: value.filtered },
    }
  }
  const prompt = slot(initiating, sources[0]), response = slot(final, sources[1])
  // Exclude candidate IDs even when their protected content was omitted.
  const additional = selectedProse(messages.filter(m => m.id !== initiating?.id && m.id !== final?.id), 10, 3000)
  return {
    evidence: [...prompt.messages, ...additional.messages, ...response.messages],
    context: { initiatingPrompt: prompt.status, finalAssistant: response.status, additionalProse: { truncated: additional.truncated, filtered: additional.filtered } },
  }
}

/** The end event supplies the initiating prompt separately from augmented transcript text. */
export function turnProse(event: Pick<AgentEndEvent, 'id' | 'message' | 'messages'>) {
  const initiating: UserProse = { id: event.id, role: 'user', content: [{ type: 'text', text: event.message }] }
  const final = event.messages.filter(m => m.role === 'assistant').findLast(m => m.content.some(b => b.type === 'text'))
  return boundedTurnProse(initiating, final, event.messages, ['agent.end.message', 'agent.end.messages'])
}
export function exactEnvelope(message: ThreadMessage, expected: string): boolean {
  return message.role === 'user' && message.content.length === 1 && message.content[0].type === 'text' && message.content[0].text === expected
}
