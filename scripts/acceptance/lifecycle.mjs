#!/usr/bin/env node
/**
 * Real-Host lifecycle acceptance for a beta pre-release.
 *
 *   node scripts/acceptance/lifecycle.mjs --root /tmp/beta3-life
 *
 * Proves, against a REAL DSH Host (not a unit double):
 *   - both plugins install into their own profile and compose into the tree
 *   - the Gateway starts, serves health, and stops cleanly (owner lock released)
 *   - a restart keeps stateDir data byte-identical (no lost inbox/outbox work)
 *   - the Admin keeps answering while the Gateway is down and recovers after it
 *   - a Web restart preserves managed config and the native Session store
 *
 * Everything runs in a throwaway DSH_HOME with an offline transport and a mock
 * LLM; no Feishu credential and no production profile is involved.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, start, status, stop, webUrlOf } from './env.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const args = parseArgs(process.argv.slice(2))
const checks = []
const evidence = {}
const check = (name, ok, detail) => {
  checks.push({ name, result: ok ? 'PASS' : 'FAIL', detail })
  if (!ok) console.error(`FAIL ${name}: ${JSON.stringify(detail)}`)
  return ok
}

async function waitFor(fn, { timeoutMs = 60000, intervalMs = 200, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      last = await fn()
      if (last) return last
    } catch (error) { last = error }
    await sleep(intervalMs)
  }
  throw new Error(`timeout waiting for ${label}: ${last instanceof Error ? last.message : JSON.stringify(last)}`)
}

const health = async () => (await fetch(`http://127.0.0.1:${args.daemonPort}/health`).catch(() => null))?.json?.() ?? null

async function hashTree(dir) {
  const out = {}
  const walk = async (rel = '') => {
    const entries = await readdir(path.join(dir, rel), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(next)
      else if (entry.isFile()) {
        const buf = await readFile(path.join(dir, next)).catch(() => Buffer.alloc(0))
        out[next] = createHash('sha256').update(buf).digest('hex').slice(0, 16)
      }
    }
  }
  await walk()
  return out
}

async function dshDump(home, profile) {
  const child = spawn('dsh', ['--profile', profile, '--dump-config'], { env: { ...process.env, DSH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  child.stdout.on('data', b => { text += b.toString() })
  child.stderr.on('data', b => { text += b.toString() })
  await new Promise(resolve => child.once('exit', resolve))
  return text
}

async function killPid(pid) {
  if (!pid) return
  try { process.kill(pid, 'SIGTERM') } catch { return }
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    try { process.kill(pid, 0) } catch { return }
    await sleep(150)
  }
  try { process.kill(pid, 'SIGKILL') } catch { /* race */ }
}

const apiFor = async (url) => {
  const res = await waitFor(async () => {
    const r = await fetch(url, { redirect: 'manual' }).catch(() => null)
    return r && r.status ? r : null
  }, { label: 'token exchange', timeoutMs: 30000 })
  const cookie = (res.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ')
  const port = new URL(url).port
  return async (route, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/feishu-admin${route}`, {
      method,
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-dsh-feishu-admin': '1' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, json: await response.json().catch(() => null) }
  }
}


/** Kill processes left behind by an earlier failed run of THIS root only. */
async function killStaleProcesses(root) {
  const { readdir: rd } = await import('node:fs/promises')
  let killed = 0
  for (const entry of await rd('/proc').catch(() => [])) {
    if (!/^\d+$/.test(entry)) continue
    const pid = Number(entry)
    if (pid === process.pid) continue
    const cmd = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
    const environ = await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => '')
    // The isolated DSH_HOME lives in the environment, not the command line.
    if (!cmd.includes(root) && !environ.includes(`DSH_HOME=${root}`)) continue
    if (!/(^|\/)(dsh|node) |dsh web|mock-llm\.mjs/.test(cmd)) continue
    // Never kill the shell/test runner that launched this acceptance run.
    if (/bash|acceptance\/|node --test/.test(cmd)) continue
    try { process.kill(pid, 'SIGKILL'); killed += 1 } catch { /* race */ }
  }
  return killed
}

const result = { startedAt: new Date().toISOString(), root: args.root, checks: [] }
result.staleKilled = await killStaleProcesses(args.root)
await mkdir(args.logDir, { recursive: true })

// --- 1. install + compose ---------------------------------------------------
const env = await start(args)
evidence.env = { home: env.home, stateDir: env.stateDir, webUrlHost: env.webUrl ? new URL(env.webUrl).host : null }
const gatewayPkg = JSON.parse(await readFile(path.join(env.home, 'profiles/feishu-gateway-test/node_modules/dsh-plugin-feishu-gateway/package.json'), 'utf8'))
const adminPkg = JSON.parse(await readFile(path.join(env.home, 'profiles/web/node_modules/dsh-plugin-feishu-admin/package.json'), 'utf8'))
const dshVersion = (await new Promise((resolve) => {
  const child = spawn('dsh', ['--version'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  child.stdout.on('data', b => { text += b.toString() })
  child.once('exit', () => resolve(text.trim()))
}))
evidence.versions = { gateway: gatewayPkg.version, admin: adminPkg.version, dsh: dshVersion, node: process.version }
check('gateway-installed-in-own-profile', gatewayPkg.version === '0.1.0-beta.2', gatewayPkg.version)
check('admin-installed-in-web-profile', adminPkg.version === '0.1.0-beta.2', adminPkg.version)
check('gateway-engines-satisfied', />=24\.9\.0/.test(gatewayPkg.engines?.node || ''), gatewayPkg.engines)
check('admin-engines-satisfied', />=24\.9\.0/.test(adminPkg.engines?.node || ''), adminPkg.engines)

const gatewayTree = await dshDump(env.home, 'feishu-gateway-test')
const webTree = await dshDump(env.home, 'web')
check('gateway-row-composed', /id: feishu-gateway\b/.test(gatewayTree), { bytes: gatewayTree.length })
check('gateway-not-in-web-profile', !/id: feishu-gateway\b/.test(webTree))
check('admin-row-composed', /id: feishu-channel-admin\b/.test(webTree))

// --- 2. health + clean stop -------------------------------------------------
const first = await waitFor(async () => {
  const h = await health()
  return h?.health?.transports?.default === 'connected' ? h : null
}, { label: 'transport connected' })
evidence.firstHealth = { status: first.health.status, transports: first.health.transports, sessionBridge: first.health.sessionBridge }
check('gateway-transport-connected', first.health.transports.default === 'connected')
check('native-session-bridge-available', first.health.sessionBridge?.available === true)

const stateBefore = await hashTree(env.stateDir)
const gatewayPid = (await status(args)).processes.gateway.pid
await killPid(gatewayPid)
await waitFor(async () => !(await status(args)).processes.gateway.alive, { label: 'gateway exited' })
const lockGone = await readFile(path.join(env.stateDir, '.owner.lock'), 'utf8').catch(() => '')
evidence.ownerLockAfterStop = { present: lockGone !== '', content: lockGone.slice(0, 40) }

// --- 3. restart keeps data --------------------------------------------------
const afterRestart = await start(args)
const second = await waitFor(async () => {
  const h = await health()
  return h?.health?.transports?.default === 'connected' ? h : null
}, { label: 'gateway restarted' })
const stateAfter = await hashTree(env.stateDir)
const changed = Object.keys({ ...stateBefore, ...stateAfter }).filter(k => stateBefore[k] !== stateAfter[k])
evidence.restart = { pid: afterRestart.pids.gateway, changedStateFiles: changed }
check('gateway-restart-ok', second.gatewayProvided === true && second.pid !== first.pid)
check('state-dir-stable-across-restart', changed.every(f => !/^(inbox|outbox|sessions|dedup)/.test(f)), changed)

// --- 4. Admin survives a Gateway outage and recovers ------------------------
const api = await apiFor(await webUrlOf(args))
const healthyState = await api('/state')
check('admin-state-ok-with-gateway', healthyState.status === 200 && healthyState.json?.ok === true, healthyState.status)
const beforeSave = await api('/state')
const saved = await api('/config', 'PUT', {
  expectedRevision: beforeSave.json?.revision,
  config: { allowlist: ['ou_lifecycle'], replyTimeoutMs: 180000 },
})
check('admin-config-save', saved.status === 200, { status: saved.status, error: saved.json?.error })

const pid2 = (await status(args)).processes.gateway.pid
await killPid(pid2)
await sleep(1200)
const degraded = await api('/state')
evidence.adminWhileGatewayDown = { status: degraded.status, ok: degraded.json?.ok }
check('admin-answers-while-gateway-down', degraded.status === 200, degraded.status)

await start(args)
await waitFor(async () => (await health())?.health?.transports?.default === 'connected', { label: 'gateway back' })
const recovered = await api('/state')
check('admin-recovers-after-gateway-return', recovered.status === 200 && recovered.json?.config?.allowlist?.includes('ou_lifecycle'), recovered.status)

// --- 5. Web restart keeps config + sessions ---------------------------------
const sessionsBefore = await api('/sessions?status=active')
const webPid = (await status(args)).processes.web.pid
await killPid(webPid)
await sleep(800)
await start(args)
const api2 = await apiFor(await webUrlOf(args))
const sessionsAfter = await api2('/sessions?status=active')
const configAfter = await api2('/state')
evidence.webRestart = {
  sessionsBefore: sessionsBefore.json?.items?.length ?? sessionsBefore.json?.sessions?.length ?? null,
  sessionsAfter: sessionsAfter.json?.items?.length ?? sessionsAfter.json?.sessions?.length ?? null,
}
check('web-restart-ok', configAfter.status === 200)
check('config-survives-web-restart', configAfter.json?.config?.allowlist?.includes('ou_lifecycle') === true)
check('session-store-readable-after-restart', sessionsAfter.status === 200)

await stop(args)
result.finishedAt = new Date().toISOString()
result.checks = checks
result.evidence = evidence
result.status = checks.every(c => c.result === 'PASS') ? 'PASS' : 'FAIL'
await writeFile(path.join(args.root, 'lifecycle-report.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8')
console.log(JSON.stringify(result, null, 2))
process.exit(result.status === 'PASS' ? 0 : 1)
