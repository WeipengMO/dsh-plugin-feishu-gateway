import type { CardCompletionStats } from '../types.js'

/**
 * Feishu Card JSON 2.0 builders. Approval details are displayed in the
 * originating authorized chat; commands may contain sensitive data.
 */
export const CARD_NAMESPACE = 'dsh-feishu-gateway'
export const PROGRESS_ELEMENT_ID = 'task_progress'

function header(title: string, template: 'orange' | 'blue' | 'green' | 'grey') {
  return {
    schema: '2.0',
    config: { update_multi: true },
    header: { title: { tag: 'plain_text', content: title }, template },
  }
}

function button(label: string, value: Record<string, string>, type: 'primary' | 'danger') {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: label },
    type,
    behaviors: [{ type: 'callback', value: { namespace: CARD_NAMESPACE, ...value } }],
  }
}

export interface ApprovalCardOptions {
  /** Absolute epoch ms when this card stops accepting decisions. */
  readonly expiresAt?: number
  /** Button text for the permanent allowance; omitting it hides that option. */
  readonly permanentLabel?: string
  /** Human-readable scope saved by the permanent allowance button. */
  readonly permanentScope?: string
  /** Remaining milliseconds for the countdown line; defaults to `expiresAt - now`. */
  readonly remainingMs?: number
}

/** Render a bounded mm:ss countdown; never negative. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  return String(Math.floor(total / 60)).padStart(2, '0') + ':' +
    String(total % 60).padStart(2, '0')
}

export function approvalCard(
  toolName: string,
  nonce: string,
  command?: string,
  reason?: string,
  options: ApprovalCardOptions = {},
): Record<string, unknown> {
  const safeName = /^[A-Za-z0-9_.:/-]{1,96}$/.test(toolName) ? toolName : '受保护工具'
  // Indented Markdown code blocks preserve backticks in the command without
  // allowing a crafted fence to terminate the block and alter the card.
  const commandBlock = command === undefined ? undefined
    : '    ' + command.replace(/\n/g, '\n    ')
  const remainingMs = options.remainingMs ??
    (options.expiresAt === undefined ? undefined : options.expiresAt - Date.now())
  const countdown = remainingMs === undefined
    ? '超时、断线或取消均不批准。'
    : '⏳ 剩余 **' + formatCountdown(remainingMs) + '** · 超时自动拒绝'
  const decisionText = options.permanentLabel === undefined
    ? '是否允许执行本次调用？' + countdown
    : '是否允许执行本次调用？' + countdown + '\n永久允许范围：**' +
      (options.permanentScope ?? options.permanentLabel) + '**，可在 Web Admin → 审批审计撤销。'
  const columns: Record<string, unknown>[] = [
    { tag: 'column', width: 'weighted', weight: 1, elements: [
      button('仅允许本次', { kind: 'approval', nonce, decision: 'allow' }, 'primary'),
    ] },
  ]
  if (options.permanentLabel !== undefined) {
    columns.push({ tag: 'column', width: 'weighted', weight: 1, elements: [
      button('永久允许 ' + options.permanentLabel, { kind: 'approval', nonce, decision: 'allow-permanent' }, 'primary'),
    ] })
  }
  columns.push({ tag: 'column', width: 'weighted', weight: 1, elements: [
    button('拒绝执行', { kind: 'approval', nonce, decision: 'reject' }, 'danger'),
  ] })
  return {
    ...header('工具执行审批', 'orange'),
    body: { elements: [
      { tag: 'markdown', content: '**工具：** ' + safeName +
        (toolName === 'bash' && command === undefined ? '\n\n⚠️ 无法可靠获取或完整展示命令，请谨慎决定。' : '') },
      ...(reason ? [{ tag: 'div', text: { tag: 'plain_text', content: '授权原因：' + reason } }] : []),
      ...(commandBlock !== undefined ? [
        { tag: 'markdown', content: '**待执行命令**' },
        { tag: 'markdown', content: commandBlock },
      ] : []),
      { tag: 'markdown', content: decisionText },
      { tag: 'column_set', flex_mode: 'none', columns },
    ] },
  }
}

export function approvalResultCard(
  outcome: 'allowed-once' | 'allowed-permanent' | 'rejected' | 'cancelled' | 'unavailable',
  permanentScope?: string,
): Record<string, unknown> {
  const approved = outcome === 'allowed-once' || outcome === 'allowed-permanent'
  const title = outcome === 'allowed-permanent' ? '已永久允许执行'
    : approved ? '已批准本次执行' : '工具执行未获批准'
  const content = outcome === 'allowed-permanent'
    ? '已保存永久授权' + (permanentScope ? '：' + permanentScope : '') +
      '。\n同类请求此后自动批准；可在 Web Admin → 审批审计中撤销。'
    : approved
      ? '仅授权刚才的单次工具调用。'
      : '请求已拒绝、取消或过期；工具不会因此获得执行权限。'
  return {
    ...header(title, approved ? 'green' : 'grey'),
    body: { elements: [{ tag: 'markdown', content }] },
  }
}

export function progressCard(nonce: string): Record<string, unknown> {
  return {
    ...header('正在执行', 'blue'),
    config: { update_multi: true, streaming_mode: true, summary: { content: '正在执行…' } },
    body: { elements: [
      { tag: 'markdown', element_id: PROGRESS_ELEMENT_ID,
        content: '正在处理请求…' },
      button('取消当前任务', { kind: 'cancel', nonce }, 'danger'),
    ] },
  }
}

function statsFooter(stats: CardCompletionStats | undefined): string {
  if (!stats) return ''
  const parts: string[] = []
  // Only provider/model identifiers are shown, not request headers or keys.
  const safeModel = stats.model && /^[A-Za-z0-9._:/-]{1,96}$/.test(stats.model)
    ? stats.model : undefined
  if (safeModel) parts.push('模型：' + safeModel)
  const usage = stats.usage
  if (usage) {
    // Cache reads dominate a multi-step turn, so never present their sum as if
    // it were one request. Show new input, cache reuse and output separately.
    const cache = (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    const fields = ['新增 ' + usage.inputTokens.toLocaleString('en-US')]
    if (cache > 0) fields.push('缓存 ' + cache.toLocaleString('en-US'))
    fields.push('输出 ' + usage.outputTokens.toLocaleString('en-US'))
    parts.push('Token：' + fields.join(' · '))
    // The model does not report "tokens per second" as a standalone metric.
    // Derive the average only when DSH observed the model stream duration;
    // never substitute whole-turn time (which includes tools/approval).
    if (usage.outputTokens > 0 && stats.generationMs && stats.generationMs > 0) {
      const speed = usage.outputTokens / (stats.generationMs / 1000)
      if (Number.isFinite(speed)) parts.push('速度：' + speed.toFixed(1) + ' tok/s')
    }
  }
  if (stats.toolCalls !== undefined) {
    parts.push('工具调用：' + stats.toolCalls + ' 次' +
      (stats.toolFailures ? '（失败 ' + stats.toolFailures + ' 次）' : ''))
  }
  if (Number.isFinite(stats.elapsedMs) && stats.elapsedMs >= 0) {
    parts.push('用时：' + (stats.elapsedMs / 1000).toFixed(1) + 's')
  }
  // Markdown hard line breaks keep each item on its own line in CardKit.
  // Feishu CardKit supports grey inline font color. Keep each line in its
  // own font span so markdown line breaks remain distinct and predictable.
  return parts.map(part => "<font color='grey'>" + part + '</font>').join('  \n')
}

/** Bounded single-line conversation preview, without splitting Unicode code points. */
export function progressSummary(text: string): string {
  const points = Array.from(text.replace(/\s+/g, ' ').trim())
  return points.length <= 50 ? points.join('') : points.slice(0, 47).join('') + '...'
}

/** Full terminal content, including the removal of the live cancel button. */
export function completedProgressCard(
  status: 'done' | 'cancelled' | 'failed',
  text: string,
  stats?: CardCompletionStats,
  streamingMode = false,
): Record<string, unknown> {
  const labels = {
    done: ['已完成', 'green'],
    cancelled: ['已取消', 'grey'],
    failed: ['执行异常', 'grey'],
  } as const
  const [title, template] = labels[status]
  const footer = statsFooter(stats)
  return {
    ...header(title, template),
    config: { update_multi: true, streaming_mode: streamingMode, summary: { content: progressSummary(text) } },
    body: { elements: [
      { tag: 'markdown', element_id: PROGRESS_ELEMENT_ID, content: text },
      ...(footer ? [
        { tag: 'hr' },
        { tag: 'markdown', text_size: 'notation', content: footer },
      ] : []),
    ] },
  }
}
