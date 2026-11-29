#!/usr/bin/env node
/**
 * Isolated acceptance environment for a beta pre-release check.
 *
 *   node scripts/acceptance/env.mjs start   [--root DIR] [--web-port 3099] [--daemon-port 18191]
 *   node scripts/acceptance/env.mjs stop
 *   node scripts/acceptance/env.mjs status
 *   node scripts/acceptance/env.mjs url
 *
 * The environment is a throwaway DSH_HOME with TWO profiles, mirroring the
 * documented topology:
 *
 *   feishu-gateway-test  -> Gateway plugin (offline transport + mock LLM)
 *   web                  -> Web Admin plugin, sharing the same DSH_HOME so the
 *                           Admin can read the same native Session store
 *
 * Nothing here touches $HOME/.dsh, the production `web`/`feishu-channel`
 * profiles, the production stateDir, systemd units or real Feishu credentials.
 * Every process is tracked by PID file so `stop` never has to pattern-kill.
 */
import { spawn } from 'node:child_process'
import { appendFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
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
    root: process.env.BETA3_ROOT || path.join(REPO, '.tmp/beta3-env'),
    webPort: Number(process.env.BETA3_WEB_PORT || 3099),
    daemonPort: Number(process.env.BETA3_DAEMON_PORT || 18191),
    llmPort: Number(process.env.BETA3_LLM_PORT || 18080),
    tgz: process.env.BETA3_GATEWAY_TGZ || '',
    adminTgz: process.env.BETA3_ADMIN_TGZ || '',
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--root') args.root = argv[++i]
    else if (a === '--web-port') args.webPort = Number(argv[++i])
    else if (a === '--daemon-port') args.daemonPort = Number(argv[++i])
    else if (a === '--llm-port') args.llmPort = Number(argv[++i])
    else if (a === '--tgz') args.tgz = argv[++i]
    else if (a === '--admin-tgz') args.adminTgz = argv[++i]
  }
  args.home = path.join(args.root, 'home')
  args.stateDir = path.join(args.root, 'state')
  args.workspace = path.join(args.root, 'workspace')
  args.pidDir = path.join(args.root, 'pids')
  args.logDir = path.join(args.root, 'logs')
  return args
}

const pidFile = (args, name) => path.join(args.pidDir, `${name}.pid`)

async function tokenCount(args) {
  const text = await readFile(logFile(args, 'web'), 'utf8').catch(() => '')
  return [...text.matchAll(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/g)].length
}

async function findDistTarball(prefix) {
  const dir = path.join(REPO, 'dist')
  const files = (await readdir(dir).catch(() => [])).filter(f => f.startsWith(prefix) && f.endsWith('.tgz')).sort()
  return files.length ? path.join(dir, files[files.length - 1]) : null
}
const logFile = (args, name) => path.join(args.logDir, `${name}.log`)

async function readPid(args, name) {
  try {
    const pid = Number((await readFile(pidFile(args, name), 'utf8')).trim())
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch { return null }
}

function alive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

async function freePort(start) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', () => resolve(freePort(start + 1)))
    srv.listen(start, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
    setTimeout(() => reject(new Error('port scan timeout')), 5000)
  })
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

function spawnTracked(args, name, command, argv, env) {
  const out = spawn(command, argv, {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  const chunks = []
  // Stream straight to the log file: a caller may wait on a line the child
  // prints at startup (the authenticated Web URL), so buffering until exit
  // would deadlock the wait.
  const target = logFile(args, name)
  const collect = b => {
    const text = b.toString()
    chunks.push(text)
    void appendFile(target, text, 'utf8').catch(() => undefined)
  }
  out.stdout.on('data', collect)
  out.stderr.on('data', collect)
  out.on('exit', (code, signal) => { collect(`\n[exit code=${code} signal=${signal}]\n`) })
  return { child: out, chunks, writeLog: () => writeFile(target, chunks.join(''), 'utf8') }
}

async function start(args) {
  await mkdir(args.pidDir, { recursive: true })
  await mkdir(args.logDir, { recursive: true })
  await mkdir(args.stateDir, { recursive: true })
  await mkdir(args.workspace, { recursive: true })

  const running = {}
  for (const name of ['llm', 'gateway', 'web']) {
    const pid = await readPid(args, name)
    running[name] = alive(pid) ? pid : null
  }

  // 1. Mock LLM -------------------------------------------------------------
  if (!running.llm) {
    const llmPort = await freePort(args.llmPort)
    args.llmPort = llmPort
    const proc = spawnTracked(args, 'llm', process.execPath,
      [path.join(REPO, 'scripts/real-runtime/mock-llm.mjs'), String(llmPort)],
      { MOCK_LLM_TOKEN: process.env.MOCK_LLM_TOKEN || 'BETA3-0001', MOCK_LLM_LOG: path.join(args.root, 'llm-requests.jsonl') })
    await writeFile(pidFile(args, 'llm'), String(proc.child.pid))
    await waitFor(async () => (await fetch(`http://127.0.0.1:${llmPort}/v1/models`).catch(() => null))?.ok,
      { label: 'mock LLM', timeoutMs: 15000 })
    proc.writeLog()
  }

  // 2. Gateway profile (isolated DSH_HOME) ----------------------------------
  const gatewayProfile = path.join(args.home, 'profiles/feishu-gateway-test')
  if (!existsSync(path.join(gatewayProfile, 'package.json'))) {
    await setupProfile({
      home: args.home, host: 'daemon', llm: 'mock', feishu: 'offline',
      port: args.llmPort, daemonPort: args.daemonPort,
      stateDir: args.stateDir, workspace: args.workspace,
      tgz: args.tgz || undefined, skipInstall: false,
    })
  }

  // 3. Web profile (Admin only) --------------------------------------------
  const webProfile = path.join(args.home, 'profiles/web')
  if (!existsSync(path.join(webProfile, 'package.json'))) {
    const proc = spawnTracked(args, 'web-init', 'dsh', ['--profile', 'web', '--dump-config'], { DSH_HOME: args.home })
    await new Promise(resolve => proc.child.once('exit', resolve))
    const adminTgz = args.adminTgz || await findDistTarball('dsh-plugin-feishu-admin-')
    if (!adminTgz) throw new Error('no Admin tarball: run `pnpm run pack` or pass --admin-tgz')
    const add = spawnTracked(args, 'web-add', 'dsh',
      ['plugin', '--profile', 'web', 'add', `file:${adminTgz}`], { DSH_HOME: args.home })
    await new Promise(resolve => add.child.once('exit', resolve))
    // Point the Admin at THIS isolated stateDir/health port. Without this it
    // would fall back to `$HOME/.dsh/feishu-channel-state` (production).
    await writeFile(path.join(webProfile, 'cordis.patch.yml'), [
      '# GENERATED by scripts/acceptance/env.mjs — isolated acceptance profile.',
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
  }

  // 4. Gateway daemon -------------------------------------------------------
  if (!running.gateway) {
    const proc = spawnTracked(args, 'gateway', 'dsh', ['--profile', 'feishu-gateway-test'], {
      DSH_HOME: args.home,
      FEISHU_GATEWAY_TEST_LLM_KEY: process.env.FEISHU_GATEWAY_TEST_LLM_KEY || 'beta3-mock-key',
    })
    await writeFile(pidFile(args, 'gateway'), String(proc.child.pid))
    await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${args.daemonPort}/health`).catch(() => null)
      return res?.ok ? res.json() : null
    }, { label: 'gateway daemon health', timeoutMs: 90000 })
    proc.writeLog()
  }

  // 5. Web Admin ------------------------------------------------------------
  if (!running.web) {
    // The log is appended across restarts, so wait for a NEW token line rather
    // than accepting a stale URL from the previous instance.
    const before = await tokenCount(args)
    const proc = spawnTracked(args, 'web', 'dsh', ['web', '--no-open', '--host', '127.0.0.1',
      '--port', String(args.webPort), '--trusted-host', `127.0.0.1:${args.webPort}`], {
      DSH_HOME: args.home,
      FEISHU_GATEWAY_TEST_LLM_KEY: process.env.FEISHU_GATEWAY_TEST_LLM_KEY || 'beta3-mock-key',
    })
    await writeFile(pidFile(args, 'web'), String(proc.child.pid))
    const url = await waitFor(async () => {
      const text = await readFile(logFile(args, 'web'), 'utf8').catch(() => '')
      const matches = [...text.matchAll(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/g)]
      return matches.length > before ? matches[matches.length - 1][0] : null
    }, { label: 'web URL', timeoutMs: 90000 })
    // The token URL answers with a redirect (or 200) once the session cookie is
    // issued; a bare `/` is 401 by design, so only a transport failure counts.
    await waitFor(async () => {
      const res = await fetch(url, { redirect: 'manual' }).catch(() => null)
      return res && res.status > 0 ? res.status : null
    }, { label: 'web reachable', timeoutMs: 60000 })
    proc.writeLog()
  }

  const url = await webUrlOf(args) || null
  return {
    root: args.root, home: args.home, stateDir: args.stateDir, workspace: args.workspace,
    webUrl: url, daemonPort: args.daemonPort, llmPort: args.llmPort,
    pids: {
      llm: await readPid(args, 'llm'),
      gateway: await readPid(args, 'gateway'),
      web: await readPid(args, 'web'),
    },
  }
}

async function stop(args) {
  const stopped = {}
  for (const name of ['web', 'gateway', 'llm']) {
    const pid = await readPid(args, name)
    if (!alive(pid)) { stopped[name] = 'already-stopped'; continue }
    try { process.kill(pid, 'SIGTERM') } catch { /* race */ }
    const deadline = Date.now() + 15000
    while (Date.now() < deadline && alive(pid)) await sleep(150)
    if (alive(pid)) { try { process.kill(pid, 'SIGKILL') } catch { /* race */ } }
    stopped[name] = 'stopped'
    await rm(pidFile(args, name), { force: true })
  }
  return stopped
}

async function status(args) {
  const out = { root: args.root, processes: {} }
  for (const name of ['llm', 'gateway', 'web']) {
    const pid = await readPid(args, name)
    out.processes[name] = { pid, alive: alive(pid) }
  }
  out.health = await fetch(`http://127.0.0.1:${args.daemonPort}/health`).then(r => r.json()).catch(() => null)
  return out
}

export { parseArgs, start, stop, status }
export const webUrlOf = async (args) => {
  const text = await readFile(logFile(args, 'web'), 'utf8').catch(() => '')
  // The log is appended across restarts; the newest token is the live one.
  const matches = [...text.matchAll(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/g)]
  return matches.length ? matches[matches.length - 1][0] : ''
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv.slice(2))
  const command = process.argv[2]
  if (command === 'start') console.log(JSON.stringify(await start(args), null, 2))
  else if (command === 'stop') console.log(JSON.stringify(await stop(args), null, 2))
  else if (command === 'status') console.log(JSON.stringify(await status(args), null, 2))
  else if (command === 'url') console.log(await webUrlOf(args))
  else {
    console.error('usage: env.mjs <start|stop|status|url> [--root DIR] [--web-port N] [--daemon-port N]')
    process.exit(2)
  }
}
