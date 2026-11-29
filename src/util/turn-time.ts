import { isValidTimeZone } from '../schedule/spec.js'

/** A Profile override wins; otherwise use the Host's local IANA zone. */
export function resolveTurnTimeZone(value?: string): string {
  const configured = value?.trim()
  if (configured) {
    if (!isValidTimeZone(configured)) throw new Error('invalid gateway timeZone: expected UTC or an IANA time zone')
    return configured
  }
  const host = Intl.DateTimeFormat().resolvedOptions().timeZone
  return host && isValidTimeZone(host) ? host : 'UTC'
}

/** Sample at submission time, not Session creation or inbound enqueue time. */
export function withTurnTimeContext(text: string, timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'longOffset',
  }).formatToParts(now)
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find(item => item.type === type)?.value ?? ''
  const offset = part('timeZoneName').replace(/^GMT/, '') || '+00:00'
  const timestamp = `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}${offset}[${timeZone}]`
  return [
    '<system-reminder>',
    `Time sampled while preparing this turn: ${timestamp}.`,
    'Interpret relative dates (e.g. today, recently, this week; 最近/今天/这周) using this turn’s time, not dates in earlier messages or search results. Check publication and event timestamps in search results. Do not repeat this reminder unless relevant to the answer.',
    '</system-reminder>',
    '',
    text,
  ].join('\n')
}
