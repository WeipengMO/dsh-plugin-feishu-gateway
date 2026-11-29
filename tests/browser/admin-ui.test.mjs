import { strict as assert } from 'node:assert'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  clickByLabelExpression, clickByTextExpression, launchChrome, openPage, overflowExpression,
} from './cdp.mjs'
import { imageStats } from './png.mjs'

/**
 * Browser regression for the real Web Admin inside a real DSH Web Host.
 *
 * This suite is OPT-IN because it needs a running, isolated DSH Web with the
 * Admin plugin installed and an authenticated URL:
 *
 *   node scripts/acceptance/env.mjs start --root /tmp/beta3-env
 *   DSH_ADMIN_BROWSER=1 DSH_ADMIN_WEB_URL="$(node scripts/acceptance/env.mjs url --root /tmp/beta3-env)" \
 *     node --test tests/browser/admin-ui.test.mjs
 *
 * It is deliberately NOT part of `pnpm run verify`: CI has no DSH Web Host, and
 * a browser test that silently skips would be a false PASS.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')
const SHOTS = process.env.DSH_ADMIN_SHOTS || path.join(REPO, 'research/beta3-screenshots')
const WEB_URL = process.env.DSH_ADMIN_WEB_URL || ''
const ENABLED = process.env.DSH_ADMIN_BROWSER === '1' && WEB_URL !== ''

const PAGES = [
  { id: 'overview', label: '总览' },
  { id: 'sessions', label: '会话管理' },
  { id: 'conversations', label: '任务与消息', tabs: ['实时任务', '消息投递'] },
  { id: 'automation', label: '定时任务' },
  { id: 'channels', label: '接入与权限', tabs: ['机器人', '群聊管理', '安全与权限'] },
  { id: 'agent-profile', label: 'Agent 档案' },
  { id: 'skills', label: 'Skills 技能' },
  { id: 'external-tools', label: 'MCP / 外部工具' },
  { id: 'analytics', label: '用量与审计', tabs: ['Token 用量', '审批审计'] },
  { id: 'operations', label: '运维与诊断', tabs: ['告警中心', '连接与日志'] },
  { id: 'advanced', label: '模型与连接' },
]

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

describe('Web Admin browser regression (real DSH Web)', { skip: ENABLED ? false : 'set DSH_ADMIN_BROWSER=1 and DSH_ADMIN_WEB_URL' }, () => {
  let browser
  let page
  const report = { startedAt: new Date().toISOString(), webUrlHost: (() => { try { return new URL(WEB_URL).host } catch { return '' } })(), pages: {}, interactions: {}, shots: [] }
  let seenConsole = 0
  let seenFailed = 0

  const newIssues = () => {
    const consoleErrors = page.consoleErrors.slice(seenConsole)
    const failed = page.failedRequests.slice(seenFailed)
    seenConsole = page.consoleErrors.length
    seenFailed = page.failedRequests.length
    return { consoleErrors, failed, pageErrors: page.pageErrors.slice() }
  }

  const click = async (label, { settle = 700 } = {}) => {
    const ok = await page.evaluate(clickByTextExpression(label))
    await sleep(settle)
    return ok
  }

  const shot = async (name) => {
    const file = path.join(SHOTS, `${name}.png`)
    await page.screenshot(file)
    const stats = imageStats(await readFile(file))
    report.shots.push({ name, file: path.relative(REPO, file), ...stats })
    assert.ok(stats.distinctColors > 8, `${name}: screenshot looks blank (${stats.distinctColors} colors)`)
    return stats
  }

  const openPageLabel = async (label) => {
    assert.equal(await click(label), true, `nav entry ${label} is clickable`)
    await page.waitFor(
      `(() => { const h = document.querySelector('h1'); return h && h.innerText.trim() === ${JSON.stringify(label)} })()`,
      { label: `page ${label}`, timeoutMs: 15000 })
  }

  before(async () => {
    await mkdir(SHOTS, { recursive: true })
    browser = await launchChrome({ width: 1440, height: 960 })
    page = await openPage(browser, { width: 1440, height: 960 })
    await page.goto(WEB_URL)
    await page.waitFor('!!document.body.innerText', { label: 'DSH Web shell' })
    await sleep(2500)
    // The preview notice is a first-run modal of the DSH shell, not our plugin.
    await click('Continue', { settle: 800 })
    assert.equal(await click('飞书管理'), true, 'Feishu Admin entry is reachable from the sidebar')
    await page.waitFor(`!!document.querySelector('.fgw-root')`, { label: 'admin workbench mounted', timeoutMs: 20000 })
    await sleep(1200)
    report.interactions.mounted = true
    newIssues()
  })

  after(async () => {
    if (page) await page.close()
    if (browser) await browser.close()
    await writeFile(path.join(SHOTS, 'browser-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  })

  it('renders every page without console errors or layout overflow (light, desktop)', async () => {
    for (const entry of PAGES) {
      await openPageLabel(entry.label)
      const overflow = await page.evaluate(overflowExpression)
      const stats = await shot(`light-desktop-${entry.id}`)
      const issues = newIssues()
      report.pages[entry.id] = { label: entry.label, overflow, stats, issues: issues.consoleErrors.length + issues.failed.length }
      assert.equal(overflow.horizontalOverflow, false,
        `${entry.label}: page must not overflow horizontally (${JSON.stringify(overflow)})`)
      assert.deepEqual(issues.consoleErrors, [], `${entry.label}: no console errors`)
      assert.deepEqual(issues.failed, [], `${entry.label}: no failed requests`)
      assert.deepEqual(issues.pageErrors, [], `${entry.label}: no uncaught exceptions`)
      for (const tab of entry.tabs || []) {
        assert.equal(await click(tab), true, `${entry.label} → ${tab} is clickable`)
        await sleep(600)
        const tabOverflow = await page.evaluate(overflowExpression)
        await shot(`light-desktop-${entry.id}-${tab}`)
        const tabIssues = newIssues()
        assert.equal(tabOverflow.horizontalOverflow, false, `${entry.label} → ${tab}: no horizontal overflow`)
        assert.deepEqual(tabIssues.consoleErrors, [], `${entry.label} → ${tab}: no console errors`)
      }
    }
  })

  it('keeps the dark theme consistent and readable', async () => {
    await openPageLabel('总览')
    const lightStats = await shot('theme-light-overview')
    // Switch the theme the way a user does: the host follows the OS color
    // scheme, so emulate that preference instead of injecting a CSS class.
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'dark' }],
    })
    await sleep(1200)
    const darkStats = await shot('theme-dark-overview')
    const applied = await page.evaluate(`getComputedStyle(document.querySelector('.fgw-root')).colorScheme`)
    assert.match(applied, /dark/, 'admin root follows the host dark color-scheme')
    assert.ok(darkStats.meanLuma < lightStats.meanLuma - 20,
      `dark theme must be visibly darker (light=${lightStats.meanLuma.toFixed(1)} dark=${darkStats.meanLuma.toFixed(1)})`)
    for (const label of ['会话管理', '用量与审计', '模型与连接']) {
      await openPageLabel(label)
      const stats = await shot(`dark-desktop-${label}`)
      const issues = newIssues()
      assert.deepEqual(issues.consoleErrors, [], `${label} (dark): no console errors`)
      assert.ok(stats.meanLuma < 140, `${label} (dark): rendered dark (${stats.meanLuma.toFixed(1)})`)
    }
    await page.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }],
    })
    await sleep(800)
  })

  it('stays usable at mobile width', async () => {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await sleep(900)
    for (const label of ['总览', '会话管理', '定时任务', '模型与连接']) {
      await openPageLabel(label)
      const overflow = await page.evaluate(overflowExpression)
      const stats = await shot(`mobile-${label}`)
      const issues = newIssues()
      report.pages[`mobile-${label}`] = { overflow, stats, issues: issues.consoleErrors.length + issues.failed.length }
      assert.equal(overflow.horizontalOverflow, false,
        `mobile ${label}: no page-level horizontal overflow (${JSON.stringify(overflow)})`)
      assert.deepEqual(issues.consoleErrors, [], `mobile ${label}: no console errors`)
    }
    await page.setViewport({ width: 1440, height: 960, deviceScaleFactor: 1, mobile: false })
    await sleep(600)
  })

  it('opens the native-schedule dialog and reports validation feedback', async () => {
    await openPageLabel('定时任务')
    const opened = await click('+ 新建任务', { settle: 1200 })
    const dialogText = await page.evaluate(`(() => {
      const d = document.querySelector('[role="dialog"], dialog, .fgw-modal, [aria-modal="true"]')
      return d ? d.innerText : ''
    })()`)
    report.interactions.scheduleDialog = { opened, text: dialogText.slice(0, 400) }
    if (!opened || !dialogText) {
      // A profile without the native schedule service must degrade honestly
      // instead of offering a fake form; record that state instead of failing.
      const body = await page.evaluate(`(document.querySelector('.fgw-root')||document.body).innerText`)
      assert.match(body, /原生定时任务服务不可用|新建定时任务/,
        'schedule page either manages the native service or says it is unavailable')
      return
    }
    assert.match(dialogText, /新建定时任务|创建任务/, 'schedule dialog renders its form')
    const submitted = await click('创建任务', { settle: 1200 })
    const afterSubmit = await page.evaluate(`(() => {
      const d = document.querySelector('[role="dialog"], dialog, .fgw-modal, [aria-modal="true"]')
      return d ? d.innerText : document.body.innerText
    })()`)
    report.interactions.scheduleValidation = { submitted, text: afterSubmit.slice(0, 400) }
    assert.match(afterSubmit, /必填|不能为空|请填写|请选择|无效|错误|任务名称/,
      'empty submit surfaces a field-level validation message')
    await page.evaluate(`(() => {
      const d = document.querySelector('[role="dialog"], dialog, .fgw-modal, [aria-modal="true"]')
      const btn = d && Array.from(d.querySelectorAll('button')).find(b => /取消|关闭/.test(b.innerText || ''))
      if (btn) btn.click()
      return Boolean(btn)
    })()`)
    await sleep(500)
  })

  it('keeps the model picker and usage chart operable by keyboard and pointer', async () => {
    await openPageLabel('模型与连接')
    const picker = await page.evaluate(`(() => {
      const el = document.querySelector('[aria-label="搜索主模型"]')
      if (!el) return null
      el.focus()
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      return el.value || el.getAttribute('aria-label')
    })()`)
    await sleep(800)
    const options = await page.evaluate(`(() => {
      const list = document.querySelector('[role="listbox"]')
      return list ? Array.from(list.querySelectorAll('[role="option"]')).map(o => (o.innerText || '').trim()).slice(0, 8) : []
    })()`)
    report.interactions.modelPicker = { picker, options }
    assert.ok(picker, 'primary-model control is present')
    assert.ok(Array.isArray(options) && options.length > 0, 'model picker exposes selectable options')
    await page.evaluate(`(() => {
      const el = document.querySelector('[aria-label="搜索主模型"]')
      if (el) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      return true
    })()`)
    await sleep(400)

    await openPageLabel('用量与审计')
    const chart = await page.evaluate(`(() => {
      const nodes = Array.from(document.querySelectorAll('svg,canvas,[data-chart],[role="img"]'))
      return nodes.length
    })()`)
    report.interactions.usageCharts = chart
    const tooltip = await page.evaluate(`(() => {
      const svg = document.querySelector('.fgw-root svg')
      if (!svg) return null
      const rect = svg.getBoundingClientRect()
      const target = svg.querySelector('rect,path,circle') || svg
      const x = rect.left + Math.max(8, Math.min(rect.width - 8, rect.width / 2))
      const y = rect.top + Math.max(8, Math.min(rect.height - 8, rect.height / 2))
      for (const type of ['pointermove', 'mousemove']) {
        target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }))
      }
      return true
    })()`)
    await sleep(700)
    const tooltipText = await page.evaluate(`(() => {
      const el = document.querySelector('[role="tooltip"], .fgw-tooltip, [data-tooltip]')
      return el ? el.innerText : ''
    })()`)
    report.interactions.usageTooltip = { tooltip, text: tooltipText.slice(0, 200) }
    const issues = newIssues()
    assert.deepEqual(issues.consoleErrors, [], 'chart inspection emits no console errors')
  })
})
