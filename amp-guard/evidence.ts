import type { ThreadMessage } from '@ampcode/plugin'

export const FEEDBACK = '[Amp Guard feedback '
// Best effort, intentionally omits an entire block rather than retaining a redacted copy.
export function sensitive(value: string): boolean {
  return /(?:\b(?:api[_ -]?key|password|passwd|secret|access[_ -]?token|authorization|credential)\s*[:=]|\bBearer\s+\S+|\b(?:sk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|https?:\/\/[^\s/]+:[^\s/]+@)/i.test(value)
}
export function selectedProse(messages: ThreadMessage[]): { id: string | number; role: string; text: string }[] {
  let remaining = 6000
  return messages.slice(-12).flatMap(m => {
    if (m.role !== 'user' && m.role !== 'assistant') return []
    const blocks = m.content.filter(b => b.type === 'text').map(b => b.text).filter(t => !t.includes(FEEDBACK) && !sensitive(t) && !/^(?:ok(?:ay)?|acknowledged|understood|thanks|following (?:the )?(?:amp guard|safeguard) feedback)[.!\s]*$/i.test(t.trim()))
    const text = blocks.join('\n').slice(0, Math.min(1500, remaining))
    remaining -= text.length
    return text ? [{ id: m.id, role: m.role, text }] : []
  })
}
export function exactEnvelope(message: ThreadMessage, expected: string): boolean {
  return message.role === 'user' && message.content.length === 1 && message.content[0].type === 'text' && message.content[0].text === expected
}
