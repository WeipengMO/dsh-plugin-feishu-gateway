import { describe, expect, it } from 'vitest'
import { resolveTurnTimeZone, withTurnTimeContext } from '../../src/util/turn-time.js'

describe('turn time context', () => {
  it('uses the Host zone by default', () => {
    const host = Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(resolveTurnTimeZone()).toBe(host || 'UTC')
  })

  it.each([
    ['UTC', '2026-11-29T00:00:00+00:00', '2026-11-29T00:00:00Z'],
    ['Asia/Kathmandu', '2026-11-29T05:45:00+05:45', '2026-11-29T00:00:00Z'],
    ['America/New_York', '2026-07-01T08:00:00-04:00', '2026-07-01T12:00:00Z'],
    ['America/New_York', '2026-01-01T07:00:00-05:00', '2026-01-01T12:00:00Z'],
    ['America/New_York', '2026-11-01T01:30:00-04:00', '2026-11-01T05:30:00Z'],
    ['America/New_York', '2026-11-01T01:30:00-05:00', '2026-11-01T06:30:00Z'],
  ])('formats %s with the offset at the sampled instant', (zone, local, instant) => {
    const prompt = '  今天呢？\nkeep this unchanged  '
    const output = withTurnTimeContext(prompt, zone, new Date(instant))
    expect(output).toContain(`Time sampled while preparing this turn: ${local}[${zone}].`)
    expect(output.endsWith(`</system-reminder>\n\n${prompt}`)).toBe(true)
  })
})
