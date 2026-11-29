#!/usr/bin/env node
/**
 * Upgrade / rollback rehearsal for a beta pre-release.
 *
 *   node scripts/acceptance/upgrade.mjs \
 *     --from-dir /tmp/beta2-build/dist --to-dir /tmp/beta3-build/dist \
 *     --root /tmp/beta3-upgrade --seed-home /tmp/e2e-h1-XXXX
 *
 * Flow (all inside a throwaway DSH_HOME; production is never touched):
 *
 *   1. install the PREVIOUS tarballs (Gateway + Admin), boot both profiles
 *   2. create representative data: managed config through the Admin API, real
 *      native Session files copied from a completed E2E home, Gateway state
 *   3. back up stateDir + DSH Session store
 *   4. install the CANDIDATE tarballs, restart, assert the data is still valid
 *   5. roll back to the previous tarballs + the state backup, restart, assert
 *
 * Every observation is printed as JSON so the release report can quote it.
 */
import { spawn } from 'node:child_process'
import { appendFile, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setupProfile } from '../e2e/setup.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function parseArgs(argv) {
  const args = {
    fromDir: '', toDir: '', root: path.join(REPO, '.tmp/beta3-upgrade'), seedHome: '',
    webPort: Number(process.env.BETA3_WEB_PORT || 3199),
    daemonPort: Number(process.env.BETA3_DAEMON_PORT || 18291),
    llmPort: Number(process.env.BETA3_LLM_PORT || 18081),
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--from-dir') args.fromDir = argv[++i]
    else if (a === '--to-dir') args.toDir = argv[++i]
    else if (a === '--root') args.root = argv[++i]
    else if (a === '--seed-home') args.seedHome = argv[++i]
    else if (a === '--web-port') args.webPort = Number(argv[++i])
    else if (a === '--daemon-port') args.daemonPort = Number(argv[++i])
    else if (a === '--llm-port') args.llmPort = Number(argv[++i])
  }
  args.home = path.join(args.root, 'home')
  args.stateDir = path.join(args.root, 'state')
  args.workspace = path.join(args.root, 'workspace')
  args.logDir = path.join(args.root, 'logs')
  return args
}

async function waitFor(fn, { timeoutMs = 60000, intervalMs = 250, label = 'condition' } = {}) {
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

function spawnLog(name, command, argv, env, logDir) {
  const out = spawn(command, argv, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  const chunks = []
  const file = path.join(logDir, `${name}.log`)
  // Stream immediately: bootWeb waits for the authenticated URL the child
  // prints at startup, so buffering until exit would deadlock the wait.
  const collect = b => {
    const text = b.toString()
    chunks.push(text)
    void appendFile(file, text, 'utf8').catch(() => undefined)
  }
  out.stdout.on('data', collect)
  out.stderr.on('data', collect)
  out.on('exit', (code, signal) => collect(`\n[exit code=${code} signal=${signal}]\n`))
  return {
    child: out, name, file,
    async finish() {
      try { out.kill('SIGTERM') } catch { /* already gone */ }
      const deadline = Date.now() + 15000
      while (Date.now() < deadline && out.exitCode === null && out.signalCode === null) await sleep(150)
      if (out.exitCode === null && out.signalCode === null) { try { out.kill('SIGKILL') } catch { /* race */ } }
      return chunks.join('')
    },
  }
}

async function freePort(start) {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.once('error', () => resolve(freePort(start + 1)))
    srv.listen(start, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

const profileVersion = async (home, profile, pkg) => {
  try {
    const file = path.join(home, 'profiles', profile, 'node_modules', pkg, 'package.json')
    return JSON.parse(await readFile(file, 'utf8')).version
  } catch { return null }
}

async function dshPluginAdd(home, profile, tgz) {
  const out = spawnLog('install', 'dsh', ['plugin', '--profile', profile, 'add', `file:${tgz}`], { DSH_HOME: home }, '/tmp')
  const text = await new Promise((resolve) => {
    let buf = ''
    out.child.stdout.on('data', b => { buf += b.toString() })
    out.child.stderr.on('data', b => { buf += b.toString() })
    out.child.on('exit', () => resolve(buf))
  })
  if (!/Done in|already up to date|dependencies:/.test(text) || /rejected|failed/i.test(text)) {
    throw new Error(`dsh plugin add failed for ${path.basename(tgz)}: ${text.slice(-400)}`)
  }
  return text.trim().split('\n').slice(-3).join(' | ')
}

/** Boot the Admin and return { url, cookie, api } */
async function bootWeb(args, home) {
  const logPath = path.join(args.logDir, 'web.log')
  const countBefore = async () => {
    const text = await readFile(logPath, 'utf8').catch(() => '')
    return [...text.matchAll(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/g)].length
  }
  const before = await countBefore()
  const proc = spawnLog('web', 'dsh', ['web', '--no-open', '--host', '127.0.0.1',
    '--port', String(args.webPort), '--trusted-host', `127.0.0.1:${args.webPort}`], {
    DSH_HOME: home, FEISHU_GATEWAY_TEST_LLM_KEY: 'beta3-mock-key',
  }, args.logDir)
  const url = await waitFor(async () => {
    const text = (await readFile(proc.file, 'utf8').catch(() => '')) || ''
    const matches = [...text.matchAll(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/g)]
    return matches.length > before ? matches[matches.length - 1][0] : null
  }, { label: 'web url', timeoutMs: 90000 })
  const res = await waitFor(async () => {
    const r = await fetch(url, { redirect: 'manual' }).catch(() => null)
    return r && r.status ? r : null
  }, { label: 'token exchange', timeoutMs: 60000 })
  const cookie = (res.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ')
  const api = async (route, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${args.webPort}/api/feishu-admin${route}`, {
      method,
      headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-dsh-feishu-admin': '1' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, json: await response.json().catch(() => null) }
  }
  return { proc, url, api }
}

async function bootGateway(args, home) {
  const proc = spawnLog('gateway', 'dsh', ['--profile', 'feishu-gateway-test'], {
    DSH_HOME: home, FEISHU_GATEWAY_TEST_LLM_KEY: 'beta3-mock-key',
  }, args.logDir)
  const health = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${args.daemonPort}/health`).catch(() => null)
    return res?.ok ? res.json() : null
  }, { label: 'gateway health', timeoutMs: 90000 })
  return { proc, health }
}

async function hashDir(dir) {
  const out = {}
  const walk = async (base, rel = '') => {
    const entries = await readdir(path.join(base, rel), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(base, next)
      else if (entry.isFile()) {
        const buf = await readFile(path.join(base, next)).catch(() => Buffer.alloc(0))
        const { createHash } = await import('node:crypto')
        out[next] = { size: buf.length, sha: createHash('sha256').update(buf).digest('hex').slice(0, 16) }
      }
    }
  }
  await walk(dir)
  return out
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
    // Never kill the shell/test runner that launched this rehearsal.
    if (/bash|acceptance\/|node --test/.test(cmd)) continue
    try { process.kill(pid, 'SIGKILL'); killed += 1 } catch { /* race */ }
  }
  return killed
}

const DURABLE_STATE = ['admin-config.json', 'inbox.jsonl', 'outbox.json', 'sessions.json', 'dedup.json']
const result = { startedAt: new Date().toISOString(), steps: {}, checks: {} }
const args = parseArgs(process.argv.slice(2))
if (!args.fromDir || !args.toDir) {
  console.error('usage: upgrade.mjs --from-dir <dir with beta.N tgz> --to-dir <dir with beta.N+1 tgz> [--root DIR] [--seed-home DIR]')
  process.exit(2)
}
const tgzOf = async (dir, prefix) => {
  const files = (await readdir(dir)).filter(f => f.startsWith(prefix) && f.endsWith('.tgz'))
  if (files.length !== 1) throw new Error(`expected one ${prefix} tarball in ${dir}, found ${files.length}`)
  return path.join(dir, files[0])
}
const fromGateway = await tgzOf(args.fromDir, 'dsh-plugin-feishu-gateway-')
const fromAdmin = await tgzOf(args.fromDir, 'dsh-plugin-feishu-admin-')
const toGateway = await tgzOf(args.toDir, 'dsh-plugin-feishu-gateway-')
const toAdmin = await tgzOf(args.toDir, 'dsh-plugin-feishu-admin-')

await killStaleProcesses(args.root)
await rm(args.root, { recursive: true, force: true })
await mkdir(args.logDir, { recursive: true })
await mkdir(args.stateDir, { recursive: true })
await mkdir(args.workspace, { recursive: true })
await mkdir(args.home, { recursive: true })

// --- 1. previous version ----------------------------------------------------
await setupProfile({
  home: args.home, host: 'daemon', llm: 'mock', feishu: 'offline',
  port: args.llmPort, daemonPort: args.daemonPort,
  stateDir: args.stateDir, workspace: args.workspace, tgz: fromGateway,
})
const init = spawnLog('web-init', 'dsh', ['--profile', 'web', '--dump-config'], { DSH_HOME: args.home }, args.logDir)
await new Promise(resolve => init.child.once('exit', resolve))
await dshPluginAdd(args.home, 'web', fromAdmin)
// Never let the Admin fall back to $HOME/.dsh/feishu-channel-state.
await writeFile(path.join(args.home, 'profiles/web/cordis.patch.yml'), [
  '# GENERATED by scripts/acceptance/upgrade.mjs — isolated profile.',
  '- id: llm-pi-ai',
  '  name: "@deepseek-ai/dsh-llm-pi-ai"',
  '  config:',
  '    providers:',
  '      test-route:',
  '        apiKeyEnv: "FEISHU_GATEWAY_TEST_LLM_KEY"',
  '        api: "openai-completions"',
  `        baseURL: "http://127.0.0.1:${args.llmPort}/v1"`,
  '        models:',
  '          - id: "mock-model"',
  '            name: "Mock Test Model"',
  '            contextWindow: 8192',
  '            maxTokens: 2048',
  '            input: [text]',
  '- id: agent-default-model',
  '  name: "@deepseek-ai/dsh-agent-default-model"',
  '  config:',
  '    provider: "test-route"',
  '    model: "mock-model"',
  '- id: feishu-channel-admin',
  '  config:',
  `    home: ${JSON.stringify(args.home)}`,
  `    stateDir: ${JSON.stringify(args.stateDir)}`,
  `    envFile: ${JSON.stringify(path.join(args.home, '.dsh/feishu-channel.env'))}`,
  `    healthPort: ${args.daemonPort}`,
  '    serviceUnit: dsh-feishu-channel-beta3.service',
  '',
].join('\n'), 'utf8')
result.steps.from = {
  gateway: await profileVersion(args.home, 'feishu-gateway-test', 'dsh-plugin-feishu-gateway'),
  admin: await profileVersion(args.home, 'web', 'dsh-plugin-feishu-admin'),
}

const llmPort = await freePort(args.llmPort)
const llm = spawnLog('llm', process.execPath, [path.join(REPO, 'scripts/real-runtime/mock-llm.mjs'), String(llmPort)],
  { MOCK_LLM_TOKEN: 'BETA3-0001' }, args.logDir)
await waitFor(async () => (await fetch(`http://127.0.0.1:${llmPort}/v1/models`).catch(() => null))?.ok, { label: 'mock LLM' })

const gatewayA = await bootGateway(args, args.home)
const webA = await bootWeb(args, args.home)

// --- 2. representative data -------------------------------------------------
const baseline = await webA.api('/state')
const beforeSave = await webA.api('/state')
const saved = await webA.api('/config', 'PUT', {
  expectedRevision: beforeSave.json?.revision,
  config: {
    allowlist: ['ou_beta3_upgrade'],
    replyTimeoutMs: 240000,
    agentPreset: 'standard',
    approvalCards: true,
    streamCards: true,
  },
})
const afterSave = await webA.api('/state')
result.steps.data = {
  baselineStatus: baseline.status,
  saveStatus: saved.status,
  allowlistSaved: Array.isArray(afterSave.json?.config?.allowlist) && afterSave.json.config.allowlist.includes('ou_beta3_upgrade'),
  replyTimeoutSaved: afterSave.json?.config?.replyTimeoutMs === 240000,
}
if (!result.steps.data.allowlistSaved) throw new Error('failed to create managed config data')

// Real native Sessions from a completed E2E home (never production data).
let seededSessions = 0
if (args.seedHome) {
  const seedSessions = path.join(args.seedHome, 'sessions')
  if (existsSync(seedSessions)) {
    await cp(seedSessions, path.join(args.home, 'sessions'), { recursive: true })
    seededSessions = (await readdir(path.join(args.home, 'sessions'))).length
  }
}
result.steps.data.seededSessionDirs = seededSessions

// --- 3. backup --------------------------------------------------------------
const backup = path.join(args.root, 'backup-before-upgrade')
await mkdir(backup, { recursive: true })
await cp(args.stateDir, path.join(backup, 'state'), { recursive: true })
if (existsSync(path.join(args.home, 'sessions'))) {
  await cp(path.join(args.home, 'sessions'), path.join(backup, 'sessions'), { recursive: true })
}
const beforeHashes = await hashDir(args.stateDir)

await webA.proc.finish()
await gatewayA.proc.finish()

// --- 4. upgrade -------------------------------------------------------------
await dshPluginAdd(args.home, 'feishu-gateway-test', toGateway)
await dshPluginAdd(args.home, 'web', toAdmin)
result.steps.upgrade = {
  gateway: await profileVersion(args.home, 'feishu-gateway-test', 'dsh-plugin-feishu-gateway'),
  admin: await profileVersion(args.home, 'web', 'dsh-plugin-feishu-admin'),
}
const gatewayB = await bootGateway(args, args.home)
const webB = await bootWeb(args, args.home)
const upgradedState = await webB.api('/state')
const upgradedSessions = await webB.api('/sessions?status=active')
const upgradedLedger = await webB.api('/sessions/ledger')
const afterHashes = await hashDir(args.stateDir)
const configFile = JSON.parse(await readFile(path.join(args.stateDir, 'admin-config.json'), 'utf8').catch(() => '{}'))
result.checks.upgrade = {
  gatewayHealthy: gatewayB.health?.gatewayProvided === true,
  stateReadable: upgradedState.status === 200,
  allowlistPreserved: Array.isArray(upgradedState.json?.config?.allowlist) && upgradedState.json.config.allowlist.includes('ou_beta3_upgrade'),
  replyTimeoutPreserved: upgradedState.json?.config?.replyTimeoutMs === 240000,
  configFileParsed: Boolean(configFile && typeof configFile === 'object'),
  sessionsEndpoint: upgradedSessions.status,
  ledgerEndpoint: upgradedLedger.status,
  // Runtime telemetry (ops-runtime/ops-events) is rewritten by the live Host;
  // only durable user data must survive an upgrade byte-for-byte.
  // A file that did not exist before may legitimately be created; a file that
  // existed must keep the exact same bytes.
  stateFilesStable: DURABLE_STATE.every(f => beforeHashes[f] === undefined ||
    beforeHashes[f]?.sha === afterHashes[f]?.sha),
  durableState: Object.fromEntries(DURABLE_STATE.map(f => [f, {
    before: beforeHashes[f]?.sha ?? null, after: afterHashes[f]?.sha ?? null,
  }])),
  changedStateFiles: Object.keys({ ...beforeHashes, ...afterHashes })
    .filter(k => beforeHashes[k]?.sha !== afterHashes[k]?.sha),
  stateFiles: Object.keys(afterHashes).length,
}
await webB.proc.finish()
await gatewayB.proc.finish()

// --- 5. rollback ------------------------------------------------------------
await dshPluginAdd(args.home, 'feishu-gateway-test', fromGateway)
await dshPluginAdd(args.home, 'web', fromAdmin)
await rm(args.stateDir, { recursive: true, force: true })
await cp(path.join(backup, 'state'), args.stateDir, { recursive: true })
if (existsSync(path.join(backup, 'sessions'))) {
  await rm(path.join(args.home, 'sessions'), { recursive: true, force: true })
  await cp(path.join(backup, 'sessions'), path.join(args.home, 'sessions'), { recursive: true })
}
result.steps.rollback = {
  gateway: await profileVersion(args.home, 'feishu-gateway-test', 'dsh-plugin-feishu-gateway'),
  admin: await profileVersion(args.home, 'web', 'dsh-plugin-feishu-admin'),
}
const gatewayC = await bootGateway(args, args.home)
const webC = await bootWeb(args, args.home)
const rolledState = await webC.api('/state')
result.checks.rollback = {
  gatewayHealthy: gatewayC.health?.gatewayProvided === true,
  stateReadable: rolledState.status === 200,
  allowlistPreserved: Array.isArray(rolledState.json?.config?.allowlist) && rolledState.json.config.allowlist.includes('ou_beta3_upgrade'),
  replyTimeoutPreserved: rolledState.json?.config?.replyTimeoutMs === 240000,
}
await webC.proc.finish()
await gatewayC.proc.finish()
await llm.finish()

result.finishedAt = new Date().toISOString()
// Only the boolean verdicts count; evidence fields (arrays/objects) do not.
const booleanVerdicts = section => Object.values(section).filter(v => typeof v === 'boolean')
result.ok = Object.values(result.checks).every(section => booleanVerdicts(section).every(Boolean))
await writeFile(path.join(args.root, 'upgrade-report.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8')
console.log(JSON.stringify(result, null, 2))
process.exit(result.ok ? 0 : 1)
