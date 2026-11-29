/**
 * Read-only, explicitly whitelisted operations DTOs for authenticated DSH Web.
 * Never read or return inbox.jsonl, outbox.json or arbitrary system logs;
 * those records contain message text, Feishu IDs or tool parameters.
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'

const KIND = new Set(['message', 'task', 'approval', 'transport', 'delivery', 'system'])
const safeNum = n => Number.isFinite(n) && n >= 0 && n <= 1e13 ? Math.floor(n) : undefined
const safeRef = s => typeof s === 'string' && /^[a-f0-9]{16}$/.test(s) ? s : undefined
const safeLabel = s => typeof s === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(s) ? s : undefined
const safeBot = s => typeof s === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(s) ? s : undefined
const safeModel = s => typeof s === 'string' && /^[a-zA-Z0-9_./:@+-]{1,256}$/.test(s) ? s : undefined
const safeProvider = s => typeof s === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(s) ? s : undefined
const safeEffort = s => typeof s === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(s) ? s : undefined
/** Agent preset ids mirror the managed-config charset exactly. */
const safePresetId = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(s) ? s : undefined
/** Display labels are plain bounded text: no control characters, ever. */
const safeDisplayName = s => typeof s === 'string'
  ? s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100) || undefined
  : undefined
/** Optional preset prose is bounded printable text, never a raw error body. */
const safePresetText = (s, max) => typeof s === 'string'
  ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || undefined
  : undefined

function safeRoute(value, includeFallback = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const route = {}
  const provider = safeProvider(value.provider)
  const model = safeModel(value.model)
  if (provider) route.provider = provider
  if (model) route.model = model
  if (includeFallback && Array.isArray(value.fallbacks)) {
    // Preserve an explicit [] so an old running route is not resurrected.
    const seen = new Set()
    route.fallbacks = value.fallbacks.slice(0, 8).flatMap(choice => {
      const provider = safeProvider(choice?.provider)
      const model = safeModel(choice?.model)
      if (!provider || !model || (provider === route.provider && model === route.model)) return []
      const key = provider + '/' + model
      if (seen.has(key)) return []
      seen.add(key)
      return [{ provider, model }]
    })
  } else if (includeFallback && value.fallback && typeof value.fallback === 'object' && !Array.isArray(value.fallback)) {
    const fallbackProvider = safeProvider(value.fallback.provider)
    const fallbackModel = safeModel(value.fallback.model)
    if (fallbackProvider && fallbackModel) route.fallback = { provider: fallbackProvider, model: fallbackModel }
  }
  const effort = safeEffort(value.reasoningEffort)
  if (effort) route.reasoningEffort = effort
  return Object.keys(route).length > 0 ? route : undefined
}

function safeModelCatalog(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  if (safeNum(value.ts) === undefined) return undefined
  const models = Array.isArray(value.models)
    ? [...new Set(value.models.filter(safeModel))] : []
  const providers = (Array.isArray(value.providers) ? value.providers : []).flatMap(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const id = safeProvider(entry.id)
    if (!id) return []
    const providerModels = (Array.isArray(entry.models) ? entry.models : []).flatMap(model => {
      const modelId = safeModel(model?.id)
      if (!modelId) return []
      const name = safeDisplayName(model?.name)
      return [{ id: modelId, ...(name ? { name } : {}) }]
    })
    // A provider with no selectable model is noise in the UI.
    if (providerModels.length === 0) return []
    const name = safeDisplayName(entry.name)
    return [{ id, ...(name ? { name } : {}), models: providerModels }]
  })
  return {
    ts: safeNum(value.ts),
    incomplete: value.incomplete === true,
    models,
    ...(providers.length > 0 ? { providers } : {}),
  }
}

function safeAgentPresets(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  if (safeNum(value.ts) === undefined) return undefined
  const presets = (Array.isArray(value.presets) ? value.presets : []).slice(0, 100).flatMap(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const id = safePresetId(entry.id)
    if (!id) return []
    const name = safePresetText(entry.name, 100)
    const description = safePresetText(entry.description, 200)
    const broken = safePresetText(entry.broken, 200)
    return [{
      id,
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      isDefault: entry.isDefault === true,
      ...(broken ? { broken } : {}),
    }]
  })
  const defaultId = safePresetId(value.defaultId)
  return {
    ts: safeNum(value.ts),
    incomplete: value.incomplete === true,
    ...(defaultId ? { defaultId } : {}),
    presets,
  }
}

async function readSafeFile(dir, file, maxBytes) {
  const root = await fs.lstat(dir).catch(e => { if (e.code === 'ENOENT') return null; throw e })
  if (!root) return null
  if (!root.isDirectory() || root.isSymbolicLink()) throw Error('unsafe management state directory')
  const name = path.join(dir, file)
  const st = await fs.lstat(name).catch(e => { if (e.code === 'ENOENT') return null; throw e })
  if (!st) return null
  if (!st.isFile() || st.isSymbolicLink() || st.size > maxBytes)
    throw Error('unsafe or oversized operations snapshot')
  return await fs.readFile(name, 'utf8')
}
function toEvent(x) {
  if (!x || x.version !== 1 || !KIND.has(x.kind) ||
    safeNum(x.ts) === undefined || !safeLabel(x.state)) return null
  return {
    ts: safeNum(x.ts), kind: x.kind, state: x.state,
    ...(safeRef(x.ref) ? { ref: x.ref } : {}),
    ...(safeRef(x.session) ? { session: x.session } : {}),
    ...(safeBot(x.botId) ? { botId: x.botId } : {}),
    ...(safeModel(x.model) ? { model: x.model } : {}),
    ...(safeNum(x.tokens) !== undefined ? { tokens: safeNum(x.tokens) } : {}),
    ...(safeNum(x.elapsedMs) !== undefined ? { elapsedMs: safeNum(x.elapsedMs) } : {}),
  }
}
export async function readOpsEvents(dir, { kind, limit = 100 } = {}) {
  if (kind !== undefined && !KIND.has(kind)) throw Object.assign(Error('invalid event kind'), { status: 400 })
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw Object.assign(Error('invalid limit'), { status: 400 })
  const raw = await readSafeFile(dir, 'ops-events.jsonl', 3 * 1024 * 1024)
  if (raw === null) return []
  const lines = raw.split('\n').filter(Boolean)
  // Ignore a torn last JSONL line; never include arbitrary fields.
  const events = []
  for (let i = lines.length - 1; i >= 0 && events.length < limit; i--) {
    let row
    try { row = JSON.parse(lines[i]) } catch { continue }
    const event = toEvent(row)
    if (event && (!kind || event.kind === kind)) events.push(event)
  }
  return events
}
export async function readOpsSnapshot(dir, now = Date.now()) {
  const raw = await readSafeFile(dir, 'ops-runtime.json', 1024 * 1024)
  if (raw === null) return null
  let doc
  try { doc = JSON.parse(raw) } catch { throw Error('operations snapshot is invalid') }
  if (!doc || doc.version !== 1 || safeNum(doc.ts) === undefined) return null
  const transports = {}
  for (const [id, value] of Object.entries(doc.transport ?? {})) {
    if (!safeBot(id) || !value || typeof value !== 'object') continue
    transports[id] = {
      state: safeLabel(value.state) ?? 'unknown',
      reconnects: safeNum(value.reconnects) ?? 0,
      failures: safeNum(value.failures) ?? 0,
      lastConnectedAt: safeNum(value.lastConnectedAt),
      lastDisconnectedAt: safeNum(value.lastDisconnectedAt),
    }
  }
  const tasks = (Array.isArray(doc.tasks) ? doc.tasks : []).slice(0, 100).flatMap(x =>
    x && safeRef(x.ref) && safeBot(x.botId) ?
      [{ ref: x.ref, ...(safeRef(x.session) ? { session: x.session } : {}),
        botId: x.botId,
        phase: x.phase === 'finalizing' ? 'finalizing' : 'running',
        elapsedMs: safeNum(x.elapsedMs) ?? 0 }] : [])
  const sessions = (Array.isArray(doc.sessions) ? doc.sessions : []).slice(0, 500).flatMap(x =>
    x && safeRef(x.ref) ?
      [{ ref: x.ref, createdAt: safeNum(x.createdAt), lastActiveAt: safeNum(x.lastActiveAt),
        persisted: x.persisted === true }] : [])
  const get = key => safeNum(doc.stats?.[key]) ?? 0
  return {
    ts: doc.ts, stale: Math.abs(now - doc.ts) > 15000,
    ...(typeof doc.workspace === 'string' && path.isAbsolute(doc.workspace) &&
      doc.workspace.length <= 4096 && !doc.workspace.includes('\0')
      ? { workspace: path.normalize(doc.workspace) } : {}),
    isolatedAgent: doc.isolatedAgent === true,
    ...(typeof doc.sharedProjectWorkspace === 'string' && path.isAbsolute(doc.sharedProjectWorkspace) &&
      doc.sharedProjectWorkspace.length <= 4096 && !doc.sharedProjectWorkspace.includes('\0') ?
      { sharedProjectWorkspace: path.normalize(doc.sharedProjectWorkspace) } : {}),
    status: safeLabel(doc.status) ?? 'unknown',
    ...(doc.compaction && typeof doc.compaction === 'object' &&
      typeof doc.compaction.available === 'boolean' ? {
      compaction: {
        available: doc.compaction.available,
        ...(doc.compaction.available && typeof doc.compaction.autoEnabled === 'boolean' ? { autoEnabled: doc.compaction.autoEnabled } : {}),
        ...(doc.compaction.available && typeof doc.compaction.thresholdRatio === 'number' && Number.isFinite(doc.compaction.thresholdRatio) && doc.compaction.thresholdRatio > 0 && doc.compaction.thresholdRatio <= 1 ? { thresholdRatio: doc.compaction.thresholdRatio } : {}),
        ...(doc.compaction.available && Number.isSafeInteger(doc.compaction.headroomTokens) && doc.compaction.headroomTokens >= 0 ? { headroomTokens: doc.compaction.headroomTokens } : {}),
        ...(doc.compaction.available && Number.isSafeInteger(doc.compaction.modelPolicyCount) && doc.compaction.modelPolicyCount >= 0 ? { modelPolicyCount: doc.compaction.modelPolicyCount } : {}),
        completedInProcess: safeNum(doc.compaction.completedInProcess) ?? 0,
        automaticCompletedInProcess: safeNum(doc.compaction.automaticCompletedInProcess) ?? 0,
        manualCompletedInProcess: safeNum(doc.compaction.manualCompletedInProcess) ?? 0,
        unclassifiedCompletedInProcess: safeNum(doc.compaction.unclassifiedCompletedInProcess) ?? 0,
        failedInProcess: safeNum(doc.compaction.failedInProcess) ?? 0,
        ...(safeNum(doc.compaction.lastAutoCompletedAt) !== undefined ?
          { lastAutoCompletedAt: safeNum(doc.compaction.lastAutoCompletedAt) } : {}),
        ...(safeNum(doc.compaction.lastFailedAt) !== undefined ?
          { lastFailedAt: safeNum(doc.compaction.lastFailedAt) } : {}),
        ...(['automatic', 'manual', 'unclassified'].includes(doc.compaction.lastTrigger) ?
          { lastTrigger: doc.compaction.lastTrigger } : {}),
        ...(safeNum(doc.compaction.lastCompletedAt) !== undefined ?
          { lastCompletedAt: safeNum(doc.compaction.lastCompletedAt) } : {}),
        ...(safeNum(doc.compaction.lastShadowedItems) !== undefined ?
          { lastShadowedItems: safeNum(doc.compaction.lastShadowedItems) } : {}),
        ...(safeNum(doc.compaction.lastShadowedTokens) !== undefined ?
          { lastShadowedTokens: safeNum(doc.compaction.lastShadowedTokens) } : {}),
      },
    } : {}),
    ...(safeModelCatalog(doc.modelCatalog) ? { modelCatalog: safeModelCatalog(doc.modelCatalog) } : {}),
    ...(safeAgentPresets(doc.agentPresets) ? { agentPresets: safeAgentPresets(doc.agentPresets) } : {}),
    ...(safeRoute(doc.agentRoute, true) ? { agentRoute: safeRoute(doc.agentRoute, true) } : {}),
    ...(safeRoute(doc.profileDefaultRoute) ? { profileDefaultRoute: safeRoute(doc.profileDefaultRoute) } : {}),
    tasks, sessions, transport: transports,
    stats: {
      activeTurns: get('activeTurns'), boundSessions: get('boundSessions'),
      pendingApprovals: get('pendingApprovals'), processed: get('processed'),
      errors: get('errors'), outboxPending: get('outboxPending'), inboxPending: get('inboxPending'),
      ...(safeNum(doc.stats?.outboxRetried) !== undefined ? { outboxRetried: safeNum(doc.stats.outboxRetried) } : {}),
      ...(safeNum(doc.stats?.outboxOldestMs) !== undefined ? { outboxOldestMs: safeNum(doc.stats.outboxOldestMs) } : {}),
      ...(safeNum(doc.stats?.outboxWarnAfterMs) !== undefined ? { outboxWarnAfterMs: safeNum(doc.stats.outboxWarnAfterMs) } : {}),
    },
  }
}
export function summarizeOps(events, snapshot) {
  const messages = new Map()
  const approvals = []
  const usage = new Map()
  const byBot = new Map()
  const days = new Map()
  for (const event of [...events].reverse()) {
    if (event.kind === 'message' || event.kind === 'task' || event.kind === 'delivery') {
      if (!event.ref) continue
      const previous = messages.get(event.ref) ?? { ref: event.ref, firstAt: event.ts }
      messages.set(event.ref, {
        ...previous, lastAt: event.ts,
        ...(event.kind === 'delivery' ? { delivery: event.state } : { state: event.state }),
        ...(event.botId ? { botId: event.botId } : {}),
        ...(event.session ? { session: event.session } : {}),
        ...(event.elapsedMs !== undefined ? { elapsedMs: event.elapsedMs } : {}),
      })
    }
    if (event.kind === 'approval') approvals.push(event)
    if (event.kind === 'task' && event.state === 'done' && Number.isSafeInteger(event.tokens)) {
      const model = event.model || 'unknown'
      const before = usage.get(model) ?? { model, tokens: 0, turns: 0 }
      usage.set(model, { model, tokens: before.tokens + event.tokens, turns: before.turns + 1 })
      const botId = event.botId || 'unknown'
      const prior = byBot.get(botId) ?? { botId, tokens: 0, turns: 0 }
      byBot.set(botId, { botId, tokens: prior.tokens + event.tokens, turns: prior.turns + 1 })
      const day = new Date(event.ts).toISOString().slice(0, 10)
      const prev = days.get(day) ?? { day, tokens: 0, turns: 0 }
      days.set(day, { day, tokens: prev.tokens + event.tokens, turns: prev.turns + 1 })
    }
  }
  const alerts = []
  if (snapshot?.stale) alerts.push({ type: 'warning', code: 'stale-snapshot', message: '监控数据已过期，请检查 Gateway 服务' })
  if (snapshot && snapshot.status !== 'ok') alerts.push({ type: 'warning', code: 'degraded', message: 'Gateway 健康状态异常' })
  if (!snapshot?.stale && snapshot?.stats?.outboxPending > 0 &&
      (snapshot.stats.outboxRetried > 0 || snapshot.stats.outboxOldestMs >= Math.max(60000, snapshot.stats.outboxWarnAfterMs || 60000)))
    alerts.push({ type: 'warning', code: 'outbox', message: '消息存在重试或较长积压，请检查网络与投递状态' })
  for (const [botId, value] of Object.entries(snapshot?.transport ?? {})) {
    if (value.state !== 'connected')
      alerts.push({ type: 'warning', code: 'transport', botId, message: '机器人连接未就绪' })
  }
  return {
    messages: [...messages.values()].reverse().slice(0, 100),
    approvals: approvals.reverse().slice(0, 100),
    usage: [...usage.values()].sort((a,b) => b.tokens - a.tokens),
    byBot: [...byBot.values()].sort((a,b) => b.tokens - a.tokens),
    daily: [...days.values()].sort((a,b) => a.day.localeCompare(b.day)),
    alerts: alerts.slice(0, 50),
  }
}

export async function readOpsResults(dir) {
  const control = path.join(dir, 'ops-control')
  const resultsDir = path.join(control, 'results')
  for (const part of [dir, control, resultsDir]) {
    const stat = await fs.lstat(part).catch(e => { if (e.code === 'ENOENT') return null; throw e })
    if (!stat) return []
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('unsafe command results directory')
  }
  const candidates = (await fs.readdir(resultsDir)).filter(name => /^[a-f0-9-]{36}\.json$/.test(name))
  const entries = await Promise.all(candidates.map(async name => {
    const st = await fs.lstat(path.join(resultsDir, name)).catch(() => null)
    return st?.isFile() && !st.isSymbolicLink() ? { name, mtime: st.mtimeMs } : null
  }))
  const names = entries.filter(Boolean).sort((a,b) => b.mtime - a.mtime).slice(0, 500).map(x => x.name)
  const results = []
  for (const name of names) {
    const st = await fs.lstat(path.join(resultsDir, name)).catch(() => null)
    if (!st || !st.isFile() || st.isSymbolicLink() || st.size > 1024) continue
    let data
    try { data = JSON.parse(await fs.readFile(path.join(resultsDir, name), 'utf8')) }
    catch { continue }
    if (data?.version !== 1 || data.id !== name.slice(0, -5) ||
      !['cancel-task', 'retry-outbox', 'archive-session', 'unbind-session', 'schedule'].includes(data.type) ||
      !['completed', 'not-found', 'rejected', 'conflict', 'error'].includes(data.state)) continue
    results.push({
      id: data.id, type: data.type, state: data.state, ts: safeNum(data.ts),
      ...(safeRef(data.ref) ? { ref: data.ref } : {}),
      // OperatorResult gains an optional bounded detail for schedule commands:
      // never a secret and never a raw exception body.
      ...(typeof data.detail === 'string' && data.detail.length <= 200 && !data.detail.includes('\0')
        ? { detail: data.detail } : {}),
    })
  }
  return results.sort((a,b) => (b.ts ?? 0) - (a.ts ?? 0)).slice(0, 100)
}
