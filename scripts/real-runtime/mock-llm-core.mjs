/**
 * Pure reply logic for the test LLM adapter (`mock-llm.mjs`).
 *
 * Kept free of I/O and of `process.env` reads so it can be unit-tested without
 * opening a socket. The adapter is STATELESS: every reply is derived only from
 * the `messages` array DSH sends, so a wrong reply means DSH did not carry the
 * prior turns in the real Session history.
 *
 *   - collect tokens matching /\b[A-Z]{2,}-\d{3,}\b/ from PRIOR human turns and
 *     assistant messages;
 *   - if the current human message is a recall-style question, answer with the
 *     most recent such token;
 *   - otherwise acknowledge the current human text (which also puts the token
 *     into the assistant history).
 */

/** Flatten an OpenAI-style message content (string or text parts). */
export function textOf(message) {
  if (!message) return ''
  if (typeof message.content === 'string') return message.content
  if (Array.isArray(message.content)) {
    return message.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('')
  }
  return ''
}

/**
 * DSH injects runtime-context / system-reminder blocks as role:user messages,
 * but it may also PREPEND such a block to the SAME message that carries the
 * human text (per-turn time context, workspace instructions). Dropping every
 * message that merely starts with a block would erase the human turn, so strip
 * leading blocks and keep the remainder. Returns '' for context-only messages.
 */
const LEADING_BLOCK = /^\s*<(system-reminder|runtime-context)>[\s\S]*?<\/\1>\s*/

export function humanText(text) {
  if (typeof text !== 'string') return ''
  let rest = text
  for (let m = rest.match(LEADING_BLOCK); m; m = rest.match(LEADING_BLOCK)) {
    rest = rest.slice(m[0].length)
  }
  if (rest.startsWith('Current runtime context.')) return ''
  return rest
}

/** Human turns of a request, with injected context blocks removed. */
export function humanTurns(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((m) => m && m.role === 'user')
    .map((m) => humanText(textOf(m)))
    .filter((t) => t !== '')
}

/**
 * Build the deterministic reply for one request.
 * @param {Array<{role?: string, content?: unknown}>} messages
 * @param {string} [memoryToken] token the probe asked the model to remember
 */
export function generateReply(messages, memoryToken = '') {
  const list = Array.isArray(messages) ? messages : []
  const assistantTexts = list.filter((m) => m && m.role === 'assistant').map(textOf)
  const realUsers = humanTurns(list)
  const current = realUsers[realUsers.length - 1] || ''
  // Strict: ONLY earlier REAL user turns + earlier assistant messages are
  // memory. The current prompt itself must not be able to answer the recall.
  const prior = [...realUsers.slice(0, -1), ...assistantTexts].join('\n')
  const isRecall = /[?？]|什么|多少|重复|上一轮|刚才|再次|记住|字符串/.test(current)
  // Extractive memory: find the configured token, else a generic shape.
  const found = memoryToken && prior.includes(memoryToken)
    ? memoryToken
    : (prior.match(/\b[A-Z]{2,}-\d{3,}\b/g) || []).pop()
  if (isRecall && found) return found
  return `已记录：${current}`
}
