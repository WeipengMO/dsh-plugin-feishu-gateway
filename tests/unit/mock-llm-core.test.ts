import { describe, expect, it } from 'vitest'
import { generateReply, humanText, humanTurns, textOf } from '../../scripts/real-runtime/mock-llm-core.mjs'

/**
 * Regression for the MOCK-LLM E2E harness (pnpm run e2e:mock).
 *
 * DSH's per-turn time context (#63) prepends a `<system-reminder>` block to the
 * SAME user message that carries the human text. The adapter used to discard
 * every message starting with a block, which erased the human turn: turns 2/3
 * could never recall the token even though the real Session history was intact.
 * That is a harness bug, not a product bug, so it is pinned here.
 */

const timeReminder = '<system-reminder>\nTime sampled while preparing this turn: 2026-11-29T15:04:11+08:00[Asia/Shanghai].\n</system-reminder>'
const workspaceReminder = '<system-reminder>\nInstructions from: AGENTS.local.md\n\n# 飞书 Agent\n</system-reminder>'

describe('humanText', () => {
  it('keeps the human text that follows a prepended context block', () => {
    expect(humanText(`${timeReminder}\n\n请记住字符串 GBM-7429。`)).toBe('请记住字符串 GBM-7429。')
  })

  it('strips several stacked blocks and surrounding whitespace', () => {
    expect(humanText(`${timeReminder}\n${workspaceReminder}\n\n  我上一轮让你记住了什么？  `))
      .toBe('我上一轮让你记住了什么？  ')
  })

  it('treats context-only messages as non-human', () => {
    expect(humanText(timeReminder)).toBe('')
    expect(humanText(`  ${workspaceReminder}  `)).toBe('')
    expect(humanText('Current runtime context.')).toBe('')
    expect(humanText('')).toBe('')
  })

  it('leaves plain human text untouched', () => {
    expect(humanText('你好')).toBe('你好')
  })
})

describe('humanTurns', () => {
  it('returns only human turns, in order', () => {
    const turns = humanTurns([
      { role: 'system', content: 'sys' },
      { role: 'user', content: `${timeReminder}\n\n请记住字符串 GBM-7429。` },
      { role: 'assistant', content: '已记录：请记住字符串 GBM-7429。' },
      { role: 'user', content: timeReminder },
      { role: 'user', content: `${timeReminder}\n\n我上一轮让你记住了什么？` },
    ])
    expect(turns).toEqual(['请记住字符串 GBM-7429。', '我上一轮让你记住了什么？'])
  })

  it('supports content-part arrays', () => {
    expect(textOf({ content: [{ text: 'a' }, { text: 'b' }] })).toBe('ab')
  })
})

describe('generateReply', () => {
  const token = 'GBM-7429'
  const history = [
    { role: 'user', content: `${timeReminder}\n\n请记住字符串 ${token}。` },
    { role: 'assistant', content: `已记录：请记住字符串 ${token}。` },
  ]

  it('recalls the token from prior turns even when context blocks are prepended', () => {
    const reply = generateReply([
      ...history,
      { role: 'user', content: `${timeReminder}\n\n我上一轮让你记住了什么？` },
    ], token)
    expect(reply).toBe(token)
  })

  it('acknowledges the human text, not the injected context block', () => {
    const reply = generateReply([
      { role: 'user', content: `${timeReminder}\n\n请记住字符串 ${token}。` },
    ], token)
    expect(reply).toBe(`已记录：请记住字符串 ${token}。`)
    expect(reply).not.toContain('Time sampled')
  })

  it('cannot answer a recall when the history is genuinely missing', () => {
    const reply = generateReply([
      { role: 'user', content: `${timeReminder}\n\n我上一轮让你记住了什么？` },
    ], token)
    expect(reply).not.toContain(token)
  })
})
