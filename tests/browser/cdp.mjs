/**
 * Minimal Chrome DevTools Protocol driver (no third-party dependency).
 *
 * The repository has no Playwright/Puppeteer dependency and the acceptance
 * machine cannot reach the npm registry, so browser regression uses the
 * locally installed Google Chrome through CDP directly. Node >= 24 ships a
 * global WebSocket, which is all this needs.
 *
 * Everything here is test-only: it launches a throwaway headless Chrome with
 * its own --user-data-dir and never touches a user profile.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitForFile(file, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { return await readFile(file, 'utf8') } catch { /* not yet */ }
    await sleep(50)
  }
  throw new Error(`timeout waiting for ${file}`)
}

/** Launch headless Chrome with remote debugging on an ephemeral port. */
export async function launchChrome({ width = 1440, height = 960, deviceScaleFactor = 1 } = {}) {
  const profileDir = await mkdtemp(path.join(os.tmpdir(), 'beta3-chrome-'))
  const child = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--force-color-profile=srgb',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},${height}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })

  const portFile = path.join(profileDir, 'DevToolsActivePort')
  let port
  try {
    const [line] = (await waitForFile(portFile)).split('\n')
    port = Number(line)
    if (!Number.isInteger(port) || port <= 0) throw new Error(`bad DevTools port: ${line}`)
  } catch (error) {
    child.kill('SIGKILL')
    await rm(profileDir, { recursive: true, force: true })
    throw error
  }

  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
  return {
    port,
    browserWs: version.webSocketDebuggerUrl,
    profileDir,
    child,
    async close() {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      await sleep(120)
      await rm(profileDir, { recursive: true, force: true }).catch(() => undefined)
    },
  }
}

/** One browser page (tab) with a tiny CDP session wrapper. */
export async function openPage(browser, { width = 1440, height = 960, deviceScaleFactor = 1 } = {}) {
  const res = await fetch(`http://127.0.0.1:${browser.port}/json/new?about:blank`, { method: 'PUT' })
  const target = await res.json()
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })

  let nextId = 0
  const pending = new Map()
  const listeners = new Map()
  const events = []

  ws.addEventListener('message', (raw) => {
    let message
    try { message = JSON.parse(raw.data) } catch { return }
    if (message.id !== undefined) {
      const entry = pending.get(message.id)
      if (!entry) return
      pending.delete(message.id)
      if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message}`))
      else entry.resolve(message.result)
      return
    }
    events.push(message)
    for (const fn of listeners.get(message.method) || []) {
      try { fn(message.params) } catch { /* listener errors are test-visible */ }
    }
  })

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject, method })
    ws.send(JSON.stringify({ id, method, params }))
    setTimeout(() => {
      if (!pending.has(id)) return
      pending.delete(id)
      reject(new Error(`CDP timeout: ${method}`))
    }, 30_000).unref?.()
  })

  const on = (method, fn) => {
    const set = listeners.get(method) || new Set()
    set.add(fn)
    listeners.set(method, set)
    return () => set.delete(fn)
  }

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Network.enable')
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false })

  const consoleErrors = []
  const consoleAll = []
  const failedRequests = []
  const pageErrors = []
  on('Runtime.consoleAPICalled', (p) => {
    const text = (p.args || []).map(a => a.value ?? a.description ?? a.type).join(' ')
    const entry = { type: p.type, text }
    consoleAll.push(entry)
    if (p.type === 'error') consoleErrors.push(entry)
  })
  on('Runtime.exceptionThrown', (p) => {
    const d = p.exceptionDetails
    pageErrors.push({ text: d?.exception?.description || d?.text || 'exception' })
  })
  on('Log.entryAdded', (p) => {
    const entry = p.entry
    if (entry?.level === 'error') consoleErrors.push({ type: 'log', text: entry.text, url: entry.url })
    else consoleAll.push({ type: entry?.level, text: entry?.text })
  })
  on('Network.responseReceived', (p) => {
    const r = p.response
    if (r.status >= 400) failedRequests.push({ url: r.url, status: r.status })
  })
  on('Network.loadingFailed', (p) => {
    if (p.errorText === 'net::ERR_ABORTED') return
    failedRequests.push({ url: p.requestId, status: 0, error: p.errorText })
  })

  const evaluate = async (expression, { awaitPromise = true } = {}) => {
    const result = await send('Runtime.evaluate', {
      expression, awaitPromise, returnByValue: true, userGesture: true,
    })
    if (result.exceptionDetails) {
      throw new Error(`evaluate failed: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`)
    }
    return result.result.value
  }

  const waitFor = async (expression, { timeoutMs = 20000, intervalMs = 100, label = expression } = {}) => {
    const deadline = Date.now() + timeoutMs
    let last
    while (Date.now() < deadline) {
      try {
        last = await evaluate(expression)
        if (last) return last
      } catch (error) { last = error }
      await sleep(intervalMs)
    }
    throw new Error(`timeout waiting for ${label} (last=${last instanceof Error ? last.message : JSON.stringify(last)})`)
  }

  const goto = async (url, { timeoutMs = 45000 } = {}) => {
    const loaded = new Promise((resolve) => {
      const off = on('Page.loadEventFired', () => { off(); resolve() })
    })
    await send('Page.navigate', { url })
    await Promise.race([loaded, sleep(timeoutMs)])
  }

  const screenshot = async (file) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, Buffer.from(data, 'base64'))
    return file
  }

  const setViewport = (metrics) => send('Emulation.setDeviceMetricsOverride', metrics)

  const close = async () => {
    try { ws.close() } catch { /* ignore */ }
    await fetch(`http://127.0.0.1:${browser.port}/json/close/${target.id}`).catch(() => undefined)
  }

  return {
    send, on, evaluate, waitFor, goto, screenshot, setViewport, close,
    consoleErrors, consoleAll, failedRequests, pageErrors, events,
  }
}

/** Click the first element whose visible text equals `text`. */
export function clickByTextExpression(text) {
  return `(() => {
    const wanted = ${JSON.stringify(text)}
    const visible = el => el.getClientRects().length > 0 && !el.disabled
    const textOf = el => (el.innerText || el.textContent || '').trim()
    // Prefer real controls over layout wrappers: a click on an outer div does
    // not always reach the React handler bound to the inner button.
    const controls = Array.from(document.querySelectorAll(
      'button,[role="button"],[role="tab"],[role="menuitem"],a[href],label'))
    const others = Array.from(document.querySelectorAll('li,span,div'))
    // A nav button renders an icon glyph on its own line above the label:
    // compare per line so icons do not defeat the match, and never match a
    // whole-panel container.
    const matches = el => {
      const lines = textOf(el).split(String.fromCharCode(10)).map(s => s.trim()).filter(Boolean)
      return lines.includes(wanted) || lines.some(line => line.startsWith(wanted))
    }
    const hit = controls.find(el => visible(el) && matches(el))
      || others.find(el => visible(el) && matches(el))
    if (!hit) return false
    hit.click()
    return true
  })()`
}

/** Click a control by its aria-label (stable across layout changes). */
export function clickByLabelExpression(label) {
  return `(() => {
    const wanted = ${JSON.stringify(label)}
    const el = document.querySelector('[aria-label="' + wanted.replace(/"/g, '\\"') + '"]')
    if (!el) return false
    el.click()
    return true
  })()`
}

/** Horizontal/vertical overflow report for the current page. */
export const overflowExpression = `(() => {
  const doc = document.documentElement
  const body = document.body
  const overflowing = Array.from(document.querySelectorAll('*')).filter((el) => {
    const style = getComputedStyle(el)
    if (style.position === 'fixed' || style.overflowX === 'auto' || style.overflowX === 'scroll') return false
    return el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0
  }).slice(0, 8).map(el => ({ tag: el.tagName, cls: String(el.className).slice(0, 60), sw: el.scrollWidth, cw: el.clientWidth }))
  return {
    docScrollWidth: doc.scrollWidth, docClientWidth: doc.clientWidth,
    bodyScrollWidth: body.scrollWidth, bodyClientWidth: body.clientWidth,
    horizontalOverflow: doc.scrollWidth > doc.clientWidth + 2,
    overflowing,
  }
})()`
