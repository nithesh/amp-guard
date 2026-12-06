import type { AgentEndEvent, ThreadMessage } from '@ampcode/plugin'

export const FEEDBACK = '[Amp Guard feedback '
// Best effort, intentionally omits an entire block rather than retaining a redacted copy.
export function sensitive(value: string): boolean {
  return /(?:\b(?:api[_ -]?key|password|passwd|secret|access[_ -]?token|authorization|credential)\s*[:=]|\bBearer\s+\S+|\b(?:sk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|https?:\/\/[^\s/]+:[^\s/]+@)/i.test(value)
}
function prose(message: ThreadMessage) {
  const blocks = message.content.filter(b => b.type === 'text').map(b => b.text)
  // Check entire blocks before truncation, including markers beyond the retained prefix.
  const eligible = blocks.filter(t => !t.includes(FEEDBACK) && !t.includes('Amp Guard grounding (reported):') && !sensitive(t) && !/^(?:ok(?:ay)?|acknowledged|understood|thanks|following (?:the )?(?:amp guard|safeguard) feedback)[.!\s]*$/i.test(t.trim()))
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

/** The end event supplies the initiating prompt separately from augmented transcript text. */
export function turnProse(event: Pick<AgentEndEvent, 'id' | 'message' | 'messages'>) {
  const initiating: ThreadMessage = { id: event.id, role: 'user', content: [{ type: 'text', text: event.message }] }
  const final = event.messages.filter(m => m.role === 'assistant').findLast(m => m.content.some(b => b.type === 'text'))
  const slot = (message: Extract<ThreadMessage, { role: 'user' | 'assistant' }> | undefined, source: string) => {
    const value = message ? prose(message) : { text: '', filtered: false }
    const text = value.text.slice(0, 1500)
    const state = !message || !message.content.some(b => b.type === 'text' && b.text.length) ? 'unavailable' : !text ? 'excluded' : value.text.length > text.length ? 'truncated' : 'available'
    return {
      messages: text && message ? [{ id: message.id, role: message.role, text }] : [],
      status: { source, ...(message ? { id: message.id } : {}), state, filtered: value.filtered },
    }
  }
  const prompt = slot(initiating, 'agent.end.message'), response = slot(final, 'agent.end.messages')
  // Exclude candidate IDs even when their protected content was omitted.
  const additional = selectedProse(event.messages.filter(m => m.id !== event.id && m.id !== final?.id), 10, 3000)
  return {
    evidence: [...prompt.messages, ...additional.messages, ...response.messages],
    context: { initiatingPrompt: prompt.status, finalAssistant: response.status, additionalProse: { truncated: additional.truncated, filtered: additional.filtered } },
  }
}
export function exactEnvelope(message: ThreadMessage, expected: string): boolean {
  return message.role === 'user' && message.content.length === 1 && message.content[0].type === 'text' && message.content[0].text === expected
}
