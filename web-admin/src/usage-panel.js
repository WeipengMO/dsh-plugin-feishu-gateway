/* Historical usage dashboard. Uses only the authenticated, read-only usage DTO. */
function usageIsoDate(date, zone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date)
  const part = type => parts.find(x => x.type === type)?.value
  return [part('year'), part('month'), part('day')].join('-')
}
function usageShiftDay(day, offset) {
  return new Date(Date.parse(day + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10)
}
const USAGE_WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日']
function usageWeekdayName(date) {
  return '周' + USAGE_WEEKDAY_LABELS[(new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7]
}
function usageMonthLabel(date, withYear) {
  const [year, month] = date.split('-')
  return withYear || month === '01' ? year + ' 年 ' + Number(month) + ' 月' : Number(month) + ' 月'
}
/* GitHub-style calendar heatmap: month/weekday axes, theme-aware ramp,
 * keyboard focus and one shared tooltip instead of hundreds of native titles. */
function UsageHeatmap({ daily, metricText, today, summary }) {
  const [tip, setTip] = useState(null)
  const [pinned, setPinned] = useState(false)
  if (!daily || !daily.length) {
    return h(WbEmpty, { headline: '暂无历史用量',
      description: '所选日期范围内没有可用的用量记录。' })
  }
  const top = Math.max(1, ...daily.map(day => day.value ?? 0))
  const level = day => day.value === null ? 'unknown'
    : day.value === 0 ? '0' : String(Math.min(4, Math.max(1, Math.ceil(day.value / top * 4))))
  const cellLabel = day => day.date + ' ' + usageWeekdayName(day.date) + ' · ' + metricText + ' ' +
    (day.value === null ? '无历史覆盖' : wbCount(day.value)) + ' · 输入 ' + wbValue(day.inputTokens) +
    ' · 输出 ' + wbValue(day.outputTokens) + ' · 有 usage 调用 ' + wbCount(day.calls) +
    ' · 缺失 usage ' + wbCount(day.unknownTurns)
  const showTip = (event, day, lock = false) => {
    if (pinned && !lock) return
    if (lock && pinned && tip?.day.date === day.date) {
      setPinned(false); setTip(null); return
    }
    setTip({ day })
    if (lock) setPinned(true)
  }
  const hideTip = () => { if (!pinned) setTip(null) }
  const renderCell = (day, key) => day ? h('span', {
    key: day.date,
    className: 'fgw-heat-day fgw-heat-' + level(day) +
      (day.coverage === 'partial' ? ' fgw-heat-partial' : '') +
      (day.date === today ? ' fgw-heat-today' : '') + (tip?.day.date === day.date ? ' is-inspected' : ''),
    role: 'gridcell', tabIndex: 0, 'aria-label': cellLabel(day),
    onMouseEnter: event => showTip(event, day), onMouseLeave: hideTip,
    onFocus: event => showTip(event, day), onBlur: hideTip,
    onClick: event => showTip(event, day, true),
    onKeyDown: event => {
      if (event.key === 'Escape') { setPinned(false); setTip(null) }
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); showTip(event, day, true) }
    },
  }) : h('span', { key, className: 'fgw-heat-day fgw-heat-empty', 'aria-hidden': true })
  const padStart = (new Date(daily[0].date + 'T00:00:00Z').getUTCDay() + 6) % 7
  const cells = [
    ...Array.from({ length: padStart }, (_, i) => renderCell(null, 'pad' + i)),
    ...daily.map(day => renderCell(day)),
  ]
  const weeks = []
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))
  const months = []
  let monthSeen = ''
  weeks.forEach((week, index) => {
    const weekStart = usageShiftDay(daily[0].date, index * 7 - padStart)
    const first = weekStart < daily[0].date ? daily[0].date : weekStart
    const month = first.slice(0, 7)
    const label = first <= daily[daily.length - 1].date && month !== monthSeen
      ? usageMonthLabel(first, index === 0) : ''
    if (label) monthSeen = month
    months.push(h('span', { key: 'month' + index, className: 'fgw-heatmap-month' },
      label ? h('i', null, label) : null))
  })
  const activeDays = daily.filter(day => day.value !== null && day.calls > 0).length
  const number = value => value === null || value === undefined ? '—' : wbCount(Math.round(value))
  const stats = [
    [metricText, number(summary?.value)],
    ['活跃天', wbCount(activeDays)],
    ['峰值日', summary?.peakDay || '—'],
    ['日均', number(summary?.averagePerDay)],
  ]
  const legendCell = name => h('span', { key: name, className: 'fgw-heat-day fgw-heat-' + name })
  const sizeClass = weeks.length <= 6 ? ' fgw-heatmap-xl' : weeks.length <= 13 ? ' fgw-heatmap-lg'
    : weeks.length <= 26 ? ' fgw-heatmap-md' : ''
  return h('div', { className: 'fgw-heatmap' + sizeClass },
    h('div', { className: 'fgw-heatmap-stats' }, ...stats.map(([name, value]) =>
      h('span', { key: name }, name + ' ', h('strong', null, value)))),
    h('div', { className: 'fgw-heatmap-scroll' },
      h('div', { className: 'fgw-heatmap-inner' },
        h('div', { className: 'fgw-heatmap-months', 'aria-hidden': true }, ...months),
        h('div', { className: 'fgw-heatmap-main' },
          h('div', { className: 'fgw-heatmap-weekdays', 'aria-hidden': true },
            ...['一', '', '三', '', '五', '', '日'].map((name, index) =>
              h('span', { key: index }, name))),
          h('div', { className: 'fgw-heatmap-grid', role: 'grid',
            'aria-label': '按自然日统计 ' + metricText + ' 用量' },
          ...weeks.map((week, index) =>
            h('div', { key: 'week' + index, className: 'fgw-heatmap-week', role: 'row' }, ...week)))))),
    h('div', { className: 'fgw-heatmap-foot' },
      h('span', { className: 'fgw-heatmap-hint' }, '悬停或点按日期查看每日明细'),
      h('div', { className: 'fgw-heatmap-legend' },
        h('span', null, '少'), ...[0, 1, 2, 3, 4].map(legendCell), h('span', null, '多'),
        h('span', { className: 'fgw-heatmap-legend-sep' }),
        h('span', { className: 'fgw-heat-day fgw-heat-unknown' }), h('span', null, '无历史覆盖'),
        h('span', { className: 'fgw-heat-day fgw-heat-1 fgw-heat-partial' }), h('span', null, '部分覆盖'))),
    h('div', { className: 'fgw-usage-chart-inspector fgw-usage-inspector-detail', role: 'status', 'aria-live': pinned ? 'polite' : 'off' },
      tip && daily.find(day => day.date === tip.day.date) ? (() => {
        const day = daily.find(day => day.date === tip.day.date)
        return h(React.Fragment, null,
          h('div', { className: 'fgw-usage-inspector-head' },
            h('strong', null, day.date + ' · ' + usageWeekdayName(day.date)),
            h('span', { className: 'fgw-usage-inspector-value' }, day.value === null ? '无历史覆盖' : wbCount(day.value) + ' ' + metricText),
            pinned && h('button', { type: 'button', className: 'fgw-usage-chart-unpin', onClick: () => { setPinned(false); setTip(null) } }, '清除选择')),
          h('div', { className: 'fgw-usage-inspector-meta' },
            h('span', null, '输入 / 输出 ' + wbValue(day.inputTokens) + ' / ' + wbValue(day.outputTokens)),
            h('span', null, '有用量任务 ' + wbCount(day.calls)),
            day.unknownTurns > 0 && h('span', null, '缺失 usage ' + wbCount(day.unknownTurns)),
            day.coverage === 'partial' && h('span', null, '部分覆盖')))
      })() : h('span', { className: 'fgw-muted' }, '悬停查看 · 点按固定 · Esc 清除')))
}

/** Shared model/bot bars; details appear only on hover, focus or touch. */
function UsageModelBars({ rows, metricText, kind = 'model' }) {
  const [tip, setTip] = useState(null)
  const data = Array.isArray(rows) ? rows : []
  const isBot = kind === 'bot'
  if (!data.length) return h('div', { className: 'fgw-usage-model-empty' },
    '所选条件下没有' + (isBot ? '机器人' : '模型') + '用量记录')
  const peak = Math.max(1, ...data.map(row => Number.isFinite(row.value) && row.value >= 0 ? row.value : 0))
  const showTip = (event, row, label) => {
    if (tip?.pinned) return
    setTip({ row, label, pinned: false })
  }
  const clearTip = () => { if (!tip?.pinned) setTip(null) }
  const toggleTip = (row, label) => setTip(tip?.pinned && tip.label === label ? null : { row, label, pinned: true })
  const inspected = tip && data.find(row => (isBot ? row.botId : row.model) === (isBot ? tip.row.botId : tip.row.model))
  return h('div', { className: 'fgw-usage-model-bars', role: 'list',
    'aria-label': '按' + (isBot ? '机器人' : '模型') + '统计' + metricText },
    ...data.map(row => {
      const value = Number.isFinite(row.value) && row.value >= 0 ? row.value : 0
      const partial = Number.isSafeInteger(row.unknownTurns) && row.unknownTurns > 0
      const name = String((isBot ? row.botId : row.model) || 'unknown')
      const label = name === 'unknown' ? (isBot ? '未知机器人' : '未知模型') : name
      return h('div', { className: 'fgw-usage-model-row' + (tip?.label === label ? ' is-inspected' : ''), key: name, role: 'listitem',
        tabIndex: 0, 'aria-label': label + '：' + wbCount(value) + ' ' + metricText +
          (partial ? '，部分用量未上报或缺少分类明细' : ''),
        onMouseEnter: event => showTip(event, row, label), onMouseLeave: clearTip,
        onFocus: event => showTip(event, row, label), onBlur: clearTip,
        onTouchStart: event => showTip(event, row, label),
        onClick: () => toggleTip(row, label),
        onKeyDown: event => {
          if (event.key === 'Escape') setTip(null)
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleTip(row, label) }
        } },
        h('div', { className: 'fgw-usage-model-label' },
          h('span', null, label),
          h('strong', { className: 'fgw-usage-model-value' }, wbCount(value))),
        h('div', { className: 'fgw-usage-model-track', 'aria-hidden': true },
          h('div', { className: 'fgw-usage-model-bar', style: { width: (value / peak * 100) + '%' } })),
        partial && h('span', { className: 'fgw-usage-model-partial' }, '部分用量未上报或缺少分类明细'))
    }),
    h('div', { className: 'fgw-usage-chart-inspector fgw-usage-inspector-detail', role: 'status', 'aria-live': tip?.pinned ? 'polite' : 'off' },
      inspected ? h('div', { className: 'fgw-usage-inspector-head' },
        h('strong', null, tip.label),
        h('span', { className: 'fgw-usage-inspector-value' }, wbCount(inspected.value) + ' ' + metricText),
        tip.pinned && h('button', { type: 'button', className: 'fgw-usage-chart-unpin', onClick: () => setTip(null) }, '清除选择'))
        : h('span', { className: 'fgw-muted' }, '悬停查看 · 点按固定 · Esc 清除'),
      inspected && h('div', { className: 'fgw-usage-inspector-meta' },
        h('span', null, '有用量任务 ' + wbCount(inspected.calls)),
        inspected.unknownTurns > 0 && h('span', null, '缺失或不完整用量 ' + wbCount(inspected.unknownTurns)))))
}

function UsageField({ title, children }) {
  return h('label', { className: 'fgw-usage-field' }, h('span', null, title), children)
}

/* Keep drafts separate from the applied query until both dates form a valid
 * inclusive range. Presets update both fields through the parent props. */
function UsageDateRange({ from, to, onApply }) {
  const [start, setStart] = useState(from)
  const [end, setEnd] = useState(to)
  useEffect(() => { setStart(from); setEnd(to) }, [from, to])
  const span = start && end
    ? Math.round((Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000) + 1 : 0
  const valid = span >= 1 && span <= 366
  const change = (nextStart, nextEnd) => {
    setStart(nextStart); setEnd(nextEnd)
    const days = nextStart && nextEnd
      ? Math.round((Date.parse(nextEnd + 'T00:00:00Z') - Date.parse(nextStart + 'T00:00:00Z')) / 86400000) + 1 : 0
    if (days >= 1 && days <= 366) onApply(nextStart, nextEnd)
  }
  return h('div', { className: 'fgw-usage-date-range', role: 'group',
    'aria-label': '统计日期范围' },
    h(UsageField, { title: '开始日期' }, h('input', {
      type: 'date', value: start, 'aria-label': '开始日期', 'aria-invalid': !valid,
      onChange: event => change(event.target.value, end),
    })),
    h(UsageField, { title: '结束日期' }, h('input', {
      type: 'date', value: end, 'aria-label': '结束日期', 'aria-invalid': !valid,
      'aria-describedby': !valid ? 'usage-date-error' : undefined,
      onChange: event => change(start, event.target.value),
    }), !valid && h('span', { id: 'usage-date-error', className: 'fgw-usage-date-error', role: 'alert' },
      '请选择有效日期，最多 366 天')))
}

/* The server still returns daily records; the chart groups longer ranges
 * automatically without changing the semantics of the exported CSV. */
function usageTrendBuckets(rows) {
  const granularity = rows.length > 100 ? 'month' : rows.length > 35 ? 'week' : 'day'
  const bucketKey = date => {
    if (granularity === 'month') return date.slice(0, 7)
    if (granularity === 'week') {
      const weekday = (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7
      return usageShiftDay(date, -weekday)
    }
    return date
  }
  const buckets = []
  let current = null
  for (const row of rows) {
    const key = bucketKey(row.date)
    if (!current || current.key !== key) {
      current = { key, start: row.date, end: row.date, calls: 0, tokens: 0,
        covered: false, partial: false }
      buckets.push(current)
    }
    current.end = row.date
    if (row.value === null || row.coverage === 'unavailable') {
      current.partial = true
    } else {
      current.covered = true
      current.calls += row.calls || 0
      current.tokens += row.value || 0
      if (row.coverage === 'partial') current.partial = true
    }
  }
  return { granularity, rows: buckets.map(bucket => ({
    ...bucket, calls: bucket.covered ? bucket.calls : null,
    tokens: bucket.covered ? bucket.tokens : null,
    label: granularity === 'month' ? bucket.key : bucket.start.slice(5),
  })) }
}
function usageCompact(value) {
  if (!Number.isFinite(value)) return '—'
  if (value >= 1000000) return (value / 1000000).toFixed(value % 1000000 ? 1 : 0) + 'M'
  if (value >= 1000) return (value / 1000).toFixed(value % 1000 ? 1 : 0) + 'k'
  return String(Math.round(value))
}
function UsageTrendChart({ title, value, unit, rows, kind, description, granularity }) {
  // The DSH layout can shrink without resizing the browser (side panels,
  // zoom, embedded workbench). Measure this chart's actual available width.
  const rootRef = React.useRef(null)
  const [compact, setCompact] = useState(false)
  const [focusedIndex, setFocusedIndex] = useState(null)
  const [pinned, setPinned] = useState(false)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const update = () => setCompact(root.getBoundingClientRect().width < 560)
    update()
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(update)
      observer.observe(root)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  const viewWidth = compact ? 400 : 720
  const left = compact ? 42 : 53
  const right = compact ? 12 : 18
  const top = 22
  const bottom = 222
  const plotWidth = viewWidth - left - right
  const series = rows.map(row => row[kind])
  const known = series.filter(x => x !== null && Number.isFinite(x))
  const peak = Math.max(1, ...known)
  const roughStep = peak / 4
  const stepMagnitude = 10 ** Math.floor(Math.log10(Math.max(1, roughStep)))
  const tickStep = Math.max(1, ([1, 2, 5, 10].find(n => n * stepMagnitude >= roughStep) || 10) * stepMagnitude)
  const max = tickStep * 4
  const y = n => bottom - n / max * (bottom - top)
  const x = index => left + (rows.length <= 1
    ? plotWidth / 2 : plotWidth * index / (rows.length - 1))
  const step = plotWidth / Math.max(1, rows.length)
  const barWidth = Math.max(3, Math.min(28, step * .66))
  const segments = []
  let run = []
  series.forEach((n, index) => {
    if (n === null) {
      if (run.length) segments.push(run)
      run = []
    } else run.push([x(index), y(n)])
  })
  if (run.length) segments.push(run)
  const ticks = [...new Set([0, 1, 2, 3, 4]
    .map(i => Math.round(i * (rows.length - 1) / 4)))]
  const hasData = known.length > 0
  const currentIndex = Number.isInteger(focusedIndex) && focusedIndex >= 0 &&
    focusedIndex < rows.length ? focusedIndex : null
  const currentRow = currentIndex === null ? null : rows[currentIndex]
  const currentValue = currentRow ? currentRow[kind] : null
  const pointAt = event => {
    if (!rows.length) return null
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width) return null
    const axisX = (event.clientX - rect.left) / rect.width * viewWidth
    const ratio = rows.length <= 1 ? 0 : (axisX - left) / plotWidth
    return Math.max(0, Math.min(rows.length - 1,
      Math.round(ratio * (rows.length - 1))))
  }
  const movePoint = event => {
    if (pinned) return
    const next = pointAt(event)
    if (next !== null) setFocusedIndex(next)
  }
  const togglePoint = event => {
    const next = pointAt(event)
    if (next === null) return
    if (pinned && currentIndex === next) { setPinned(false); setFocusedIndex(null) }
    else { setFocusedIndex(next); setPinned(true) }
  }
  const onChartKeys = event => {
    if (!rows.length) return
    if (event.key === 'Escape') { setPinned(false); setFocusedIndex(null); return }
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' ||
        event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 :
        Math.max(0, Math.min(rows.length - 1,
          (currentIndex === null ? 0 : currentIndex) + (event.key === 'ArrowRight' ? 1 : -1)))
      setFocusedIndex(next); setPinned(true)
    }
  }
  return h('section', { ref: rootRef, className: 'fgw-usage-chart-card' },
    h('div', { className: 'fgw-usage-chart-heading' },
      h('div', null,
        h('h3', null, title),
        h('p', null, description)),
      h('strong', null, wbCount(value))),
    hasData ? h('div', { className: 'fgw-usage-chart-canvas' },
      h('svg', { className: 'fgw-usage-svg fgw-usage-svg-' + kind,
        viewBox: '0 0 ' + viewWidth + ' 262', role: 'group', tabIndex: 0,
        'aria-label': title + '趋势图。鼠标移动查看数据，点击锁定；键盘方向键逐点查看，Escape 关闭',
        onPointerMove: movePoint,
        onPointerLeave: () => { if (!pinned) setFocusedIndex(null) },
        onClick: togglePoint, onKeyDown: onChartKeys },
        ...[0, 1, 2, 3, 4].map(n => {
          const value = tickStep * n
          const yy = y(value)
          return h('g', { key: 'axis-' + n },
            h('line', { x1: left, y1: yy, x2: viewWidth - right, y2: yy,
              className: 'fgw-usage-gridline' }),
            h('text', { x: left - 9, y: yy + 4, textAnchor: 'end',
              className: 'fgw-usage-axis' }, usageCompact(value)))
        }),
        kind === 'calls'
          ? segments.map((points, index) => {
            const trace = points.map((point, i) =>
              (i === 0 ? 'M' : 'L') + point[0].toFixed(2) +
              ' ' + point[1].toFixed(2)).join(' ')
            const fill = trace + ' L' + points[points.length - 1][0].toFixed(2) +
              ' ' + bottom + ' L' + points[0][0].toFixed(2) + ' ' + bottom + ' Z'
            return h('g', { key: 'trace-' + index },
              h('path', { d: fill, className: 'fgw-usage-area-fill' }),
              h('path', { d: trace, className: 'fgw-usage-area-line' }))
          })
          : rows.map((row, index) => {
            const amount = row.tokens
            const height = amount === null ? 0 : Math.max(0, bottom - y(amount))
            return h('rect', { key: row.key,
              x: x(index) - barWidth / 2,
              y: amount === null ? bottom - 4 : bottom - height,
              width: barWidth, height: amount === null ? 4 : height,
              rx: 2, className: amount === null
                ? 'fgw-usage-token-missing' : 'fgw-usage-token-bar' })
          }),
        kind === 'calls' && rows.map((row, index) => row.calls !== null &&
          h('circle', { key: row.key, cx: x(index), cy: y(row.calls),
            r: rows.length <= 40 ? 3 : 2,
            className: 'fgw-usage-area-dot' })),
        currentIndex !== null && h('line', { x1: x(currentIndex), x2: x(currentIndex),
          y1: top, y2: bottom, className: 'fgw-usage-hover-guide',
          'aria-hidden': true, pointerEvents: 'none' }),
        currentIndex !== null && currentValue !== null &&
          h('circle', { cx: x(currentIndex), cy: y(currentValue), r: 6,
            className: 'fgw-usage-hover-point', 'aria-hidden': true,
            pointerEvents: 'none' }),
        ...ticks.map(index => h('text', { key: 'tick-' + index,
          x: x(index), y: bottom + 22, textAnchor: index === 0 ? 'start' : index === rows.length - 1 ? 'end' : 'middle',
          className: 'fgw-usage-axis fgw-usage-x-axis' },
          rows[index]?.label || ''))))
      : h('div', { className: 'fgw-usage-chart-empty' }, '当前时间段尚无可绘制的历史数据'),
    h('div', { className: 'fgw-usage-chart-inspector fgw-usage-inspector-detail', role: 'status', 'aria-live': pinned ? 'polite' : 'off' },
      currentRow ? h(React.Fragment, null,
        h('div', { className: 'fgw-usage-inspector-head' },
          h('strong', null, currentRow.start + (currentRow.end !== currentRow.start ? ' — ' + currentRow.end : '')),
          h('span', { className: 'fgw-usage-inspector-value' }, currentValue === null ? '无历史记录' : wbCount(currentValue) + ' ' + unit),
          pinned && h('button', { type: 'button', className: 'fgw-usage-chart-unpin',
            onClick: () => { setPinned(false); setFocusedIndex(null) } }, '清除选择')),
        h('div', { className: 'fgw-usage-inspector-meta' },
          currentRow.partial ? '部分数据未上报' : currentValue === null ? '历史未覆盖' : '已采集数据'))
        : h('span', { className: 'fgw-muted' }, '悬停查看 · 点按固定 · 方向键切换 · Esc 清除')),
    h('div', { className: 'fgw-usage-chart-foot' },
      h('span', null, '按' + ({ day: '日', week: '周', month: '月' }[granularity] || '日') +
        '展示 · 不补零'),
      h('span', null, '历史未覆盖的日期不计入统计')))
}
function UsagePanel() {
  // Use the browser's configured time zone internally, without exposing
  // free-form IANA input in the UI. Both queries share one local-day policy.
  const [zone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
  const today = usageIsoDate(new Date(), zone)
  const [from, setFrom] = useState(() => usageShiftDay(today, -29))
  const [to, setTo] = useState(today)
  const [preset, setPreset] = useState('30')
  const [metric, setMetric] = useState('total')
  const [model, setModel] = useState('')
  const [botId, setBotId] = useState('')
  const [user, setUser] = useState('')
  const [chat, setChat] = useState('')
  const [session, setSession] = useState('')
  const [showFilters, setShowFilters] = useState(false)
  const [report, setReport] = useState(null)
  const [yearReport, setYearReport] = useState(null)
  const [busy, setBusy] = useState(false)
  const [yearBusy, setYearBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const [yearRevision, setYearRevision] = useState(0)
  const [error, setError] = useState('')
  const [yearError, setYearError] = useState('')
  const filterControls = { model, botId, user, chat, session }
  const controls = { from, to, tz: zone, period: 'day', metric, ...filterControls }
  const url = '/ops/usage?' + new URLSearchParams(
    Object.entries(controls).filter(([, val]) => val !== '')
  ).toString()
  const yearFrom = usageShiftDay(today, -364)
  const yearUrl = '/ops/usage?' + new URLSearchParams(
    Object.entries({ from: yearFrom, to: today, tz: zone, period: 'day',
      metric: 'total', ...filterControls }).filter(([, val]) => val !== '')
  ).toString()
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setRevision(current => current + 1)
    }, 30000)
    return () => clearInterval(timer)
  }, [])
  // A 365-day scan is more expensive than the selected range. Refresh the
  // heatmap at a lower cadence, while the summary may refresh every 30s.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setYearRevision(v => v + 1)
    }, 300000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    let active = true
    setBusy(true); setError('')
    request(url).then(data => { if (active) setReport(data.report) })
      .catch(e => { if (active) { setReport(null); setError(e.message || String(e)) } })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [url, revision])
  useEffect(() => {
    let active = true
    setYearBusy(true); setYearError('')
    request(yearUrl).then(data => { if (active) setYearReport(data.report) })
      .catch(e => { if (active) { setYearReport(null); setYearError(e.message || String(e)) } })
      .finally(() => { if (active) setYearBusy(false) })
    return () => { active = false }
  }, [yearUrl, yearRevision])
  const presetRange = days => {
    const current = usageIsoDate(new Date(), zone)
    setPreset(days); setTo(current)
    setFrom(days === 'month' ? current.slice(0, 7) + '-01' :
      usageShiftDay(current, 1 - Number(days)))
  }
  const select = (value, change, items, format = x => x) =>
    h('select', { className: 'fgw-usage-select', value,
      onChange: e => change(e.target.value) },
      h('option', { value: '' }, '全部'),
      ...[...new Set([...(value ? [value] : []), ...(items || [])])].map(item =>
        h('option', { key: item, value: item }, format(item))))
  const facets = yearReport?.facets || report?.facets || {}
  const series = report?.series || []
  const totals = report?.summary || {}
  const metricText = { total: '总 Token', input: '输入 Token', output: '输出 Token' }[metric]
  const chartData = usageTrendBuckets(series)
  const resetFilters = () => {
    setModel(''); setBotId(''); setUser(''); setChat(''); setSession('')
    setPreset('30'); setFrom(usageShiftDay(today, -29)); setTo(today)
    setMetric('total')
  }
  return h('div', { className: 'fgw-usage fgw-usage-dashboard' },
    h('div', { className: 'fgw-usage-intro' },
      h('div', null,
        h('strong', null, '用量概览'),
        h('p', null, '查看历史 Token 使用情况、请求活动与数据覆盖范围')),
      h('span', { className: 'fgw-usage-updated' },
        yearBusy || busy ? '数据更新中…' : '仅显示已采集的数据')),
    h(WbBlock, { title: 'Token 日历热图',
      aside: '最近一年 · ' + yearFrom + ' 至 ' + today },
      yearError && h('p', { className: 'fgw-caution', role: 'alert' }, yearError),
      yearReport ? h(UsageHeatmap, { daily: yearReport.daily, metricText: '总 Token',
        today, summary: yearReport.summary })
        : h(WbEmpty, { headline: yearBusy ? '正在读取全年热图…' : '全年热图暂不可用',
          description: '历史数据尚未采集或无法读取。' })),
    h('section', { className: 'fgw-usage-filters', 'aria-label': '统计筛选' },
      h('div', { className: 'fgw-usage-filters-top' },
        h('div', { className: 'fgw-usage-presets' },
          ...[['1', '今天'], ['7', '近 7 天'], ['30', '近 30 天'], ['month', '本月']]
            .map(([n, label]) => h('button', { type: 'button', key: n,
              className: 'fgw-refresh' + (preset === n ? ' fgw-ops-cta' : ''),
              'aria-pressed': preset === n,
              onClick: () => presetRange(n) }, label))),
        h('div', { className: 'fgw-usage-actions' },
          h('button', { className: 'fgw-refresh fgw-refresh-action', type: 'button',
             onClick: () => { setRevision(x => x + 1); setYearRevision(x => x + 1) } }, '刷新数据'),
          h('a', { className: 'fgw-refresh fgw-usage-export',
            href: API + url.replace('/ops/usage?', '/ops/usage/export?'),
            download: 'feishu-token-usage.csv' }, '导出 CSV'))),
      h('div', { className: 'fgw-usage-primary-fields' },
        h(UsageDateRange, { from, to, onApply: (a, b) => {
          setPreset('custom'); setFrom(a); setTo(b)
        } }),
        h(UsageField, { title: '统计指标' },
          h('select', { value: metric, onChange: e => setMetric(e.target.value) },
            ...[['total', '总 Token'], ['input', '输入 Token'], ['output', '输出 Token']]
              .map(([v, n]) => h('option', { key: v, value: v }, n)))),
        h('button', { type: 'button',
          className: 'fgw-refresh fgw-usage-more',
          'aria-expanded': showFilters,
          onClick: () => setShowFilters(v => !v) },
          showFilters ? '收起高级筛选' : '更多筛选')),
      h('div', { className: 'fgw-usage-facets' + (showFilters ? ' is-open' : '') },
        h(UsageField, { title: '模型' }, select(model, setModel,
          [...(facets.models || []), ...(report?.modelCatalog?.models || [])])),
        h(UsageField, { title: '机器人' }, select(botId, setBotId, facets.bots)),
        h(UsageField, { title: '飞书用户（匿名标识）' },
          select(user, setUser, facets.users, x => x.slice(0, 10) + '…')),
        h(UsageField, { title: '群聊 / 会话（匿名标识）' },
          select(chat, setChat, facets.chats, x => x.slice(0, 10) + '…')),
        h(UsageField, { title: 'Session（匿名标识）' },
          select(session, setSession, facets.sessions, x => x.slice(0, 10) + '…'))),
      h('div', { className: 'fgw-usage-filter-foot' },
        h('span', null, '筛选仅影响已采集的数据，不会产生新的模型调用'),
        h('button', { type: 'button', className: 'fgw-usage-clear',
          onClick: resetFilters }, '重置筛选'))),
    error && h('p', { className: 'fgw-caution', role: 'alert' }, error),
    !report ? h(WbEmpty, { headline: busy ? '正在读取历史统计…' : '历史统计不可用',
      description: '请检查用量日志是否已启用，以及日期范围是否有效。' })
      : h(React.Fragment, null,
        h('div', { className: 'fgw-metrics fgw-usage-metrics' },
          h(WbMetric, { title: metricText, value: wbCount(totals.value),
            caption: totals.unknownTurns ? '已知部分 · 存在未上报任务' : '模型已上报用量' }),
          h(WbMetric, { title: '有用量记录的任务', value: wbCount(totals.calls),
            caption: '尝试任务 ' + wbCount(totals.turns) }),
          h(WbMetric, { title: '未上报用量的任务', value: wbCount(totals.unknownTurns),
            caption: '失败 ' + wbCount(totals.failedTurns) + ' · 取消 ' +
              wbCount(totals.cancelledTurns) }),
          h(WbMetric, { title: '日均 Token', value: totals.averagePerDay === null ? '—' :
            wbCount(Math.round(totals.averagePerDay)), caption: '基于已覆盖日期' })),
        h('div', { className: 'fgw-usage-chart-grid' },
          h(UsageTrendChart, { key: 'calls:' + url, title: '有用量记录的任务',
            value: totals.calls, kind: 'calls', unit: '次',
            description: '包含用量记录的任务数 · 不等于模型请求次数',
            rows: chartData.rows, granularity: chartData.granularity }),
          h(UsageTrendChart, { key: 'tokens:' + url, title: metricText + ' 趋势',
            value: totals.value, kind: 'tokens', unit: 'Token',
            description: '已知用量 · 缺失 usage 不补零',
            rows: chartData.rows, granularity: chartData.granularity })),
        h('div', { className: 'fgw-usage-detail-line' },
          h('span', null, '峰值日 ' + (totals.peakDay || '—') +
            ' · ' + wbCount(totals.peakTokens) + ' ' + metricText),
          h('span', null, '周均 ' + (totals.averagePerWeek === null ? '—' :
            wbCount(Math.round(totals.averagePerWeek))) + ' Token · 仅供参考')),
        h('div', { className: 'fgw-two-column fgw-usage-breakdowns' },
          h(WbBlock, { title: '按模型统计', aside: '所选时段 · ' + metricText },
            h(UsageModelBars, { rows: report.byModel, metricText })),
          h(WbBlock, { title: '按机器人统计', aside: '所选时段 · ' + metricText },
            h(UsageModelBars, { rows: report.byBot, metricText, kind: 'bot' }))),
        h(OpsNote, null, '历史用量仅来自 DSH 原生 usage 事件，不额外调用模型。' +
          ' 定时任务新版记录完整上报用量；历史记录仅能补入已有总数，缺失输入、输出与缓存明细。' +
          ' 采集开始之前的日期不代表零用量。' +
          ' 按浏览器时区归属自然日，重复任务 ID 去重；不读取或导出消息正文。' +
          ' 未配置模型价格，因此不提供费用估算。')))
}
