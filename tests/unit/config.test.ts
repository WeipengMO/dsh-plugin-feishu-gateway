import { describe, expect, it } from 'vitest'
import {
  Config,
  implicitEnvNames,
  redactedConfigSummary,
  resolveBotCredentials,
  normalizeAgentRoute,
  resolveConfig,
} from '../../src/config.js'

describe('resolveConfig', () => {
  it('applies secure defaults', () => {
    const config = resolveConfig(undefined)
    expect(config.bots).toEqual([])
    expect(config.allowlist).toEqual([])
    expect(config.allowGroups).toBe(false)
    expect(config.offline).toBe(process.env.FEISHU_GATEWAY_OFFLINE === '1')
    expect(config.autoConnect).toBe(true)
    expect(config.sendRetries).toBe(3)
    expect(config.replyTimeoutMs).toBe(300_000)
    expect(config.maxReplyDurationMs).toBe(1_800_000)
    expect(config.networkProxy).toEqual({
      enabled: false, urlEnv: 'FEISHU_CHANNEL_PROXY_URL', fallbackDirect: true,
      noProxy: 'localhost,127.0.0.1,::1',
    })
    expect(config.replyFormat).toBe('text')
    expect(config.workspace).toBe(process.cwd())
  })

  it('resolves the turn time zone from the Profile or Host and rejects invalid overrides', () => {
    expect(resolveConfig({ timeZone: ' Asia/Shanghai ' }).timeZone).toBe('Asia/Shanghai')
    expect(resolveConfig({ timeZone: 'UTC' }).timeZone).toBe('UTC')
    expect(resolveConfig({ timeZone: '' }).timeZone).toBe(resolveConfig(undefined).timeZone)
    expect(() => resolveConfig({ timeZone: 'Invalid/Zone' })).toThrow('invalid gateway timeZone')
    expect(redactedConfigSummary(resolveConfig({ timeZone: 'Asia/Shanghai' })).timeZone).toBe('Asia/Shanghai')
  })

  it('clamps per-turn idle and absolute runtime limits independently', () => {
    const config = resolveConfig({ replyTimeoutMs: 5_000, maxReplyDurationMs: 60_000 })
    expect(config.replyTimeoutMs).toBe(5_000)
    expect(config.maxReplyDurationMs).toBe(60_000)
    expect(resolveConfig({ replyTimeoutMs: 0, maxReplyDurationMs: 0 }).maxReplyDurationMs).toBe(30_000)
    expect(resolveConfig({ replyTimeoutMs: 10_000_000, maxReplyDurationMs: 10_000_000 }).maxReplyDurationMs)
      .toBe(3_600_000)
  })

  it('normalizes an explicit primary route and a distinct fallback route', () => {
    const config = resolveConfig({ agent: {
      provider: 'magpie', model: 'group/deepseek',
      fallback: { provider: 'magpie', model: 'group/hy4-free' },
    } })
    expect(config.agent).toEqual({
      provider: 'magpie', model: 'group/deepseek',
      fallback: { provider: 'magpie', model: 'group/hy4-free' },
    })
    // A fallback equal to the primary can never rescue the turn: drop it.
    expect(normalizeAgentRoute({ provider: 'magpie', model: 'm',
      fallback: { provider: 'magpie', model: 'm' } }).fallback).toBeUndefined()
    // Partial fallbacks and invalid ids are ignored instead of half-applied.
    expect(normalizeAgentRoute({ fallback: { provider: 'magpie' } }).fallback).toBeUndefined()
    expect(normalizeAgentRoute({ fallback: { provider: 'bad provider', model: 'm' } }).fallback)
      .toBeUndefined()
    expect(normalizeAgentRoute({ provider: 'magpie', model: 'group/deepseek',
      fallback: null }).fallback).toBeUndefined()
    expect(normalizeAgentRoute(undefined)).toEqual({})
  })

  it('passes through a trimmed agent preset id and omits an empty one', () => {
    expect(resolveConfig({ agentPreset: 'planner' }).agentPreset).toBe('planner')
    expect(resolveConfig({ agentPreset: '  ' }).agentPreset).toBeUndefined()
    expect(resolveConfig({ agentPreset: '' }).agentPreset).toBeUndefined()
    expect(resolveConfig({}).agentPreset).toBeUndefined()
  })

  it('normalizes ordered fallback arrays and ignores duplicates or primary route', () => {
    const config = resolveConfig({ agent: {
      provider: 'magpie', model: 'primary',
      fallbacks: [
        { provider: 'openai', model: 'a' },
        { provider: 'magpie', model: 'primary' },
        { provider: 'openai', model: 'a' },
        { provider: 'openai', model: 'b' },
      ],
    } })
    expect(config.agent?.fallbacks).toEqual([
      { provider: 'openai', model: 'a' },
      { provider: 'openai', model: 'b' },
    ])
    expect(normalizeAgentRoute({ fallback: { provider: 'openai', model: 'a' },
      fallbacks: [] })).toEqual({ fallbacks: [] })
  })

  it('supports opt-in Markdown without changing the default', () => {
    expect(resolveConfig({ replyFormat: 'markdown' }).replyFormat).toBe('markdown')
    expect(resolveConfig(undefined).replyFormat).toBe('text')
  })

  it('supports proxy configuration without leaking the actual URL', () => {
    const config = resolveConfig({ networkProxy: {
      enabled: true, urlEnv: 'HTTPS_PROXY', fallbackDirect: true,
    } })
    expect(config.networkProxy.enabled).toBe(true)
    expect(config.networkProxy.urlEnv).toBe('HTTPS_PROXY')
    const summary = JSON.stringify(redactedConfigSummary(config))
    expect(summary).toContain('HTTPS_PROXY')
    expect(summary).not.toContain('http://example.invalid:3000')
  })

  it('honours FEISHU_GATEWAY_OFFLINE as a hard offline switch', () => {
    const previous = process.env.FEISHU_GATEWAY_OFFLINE
    process.env.FEISHU_GATEWAY_OFFLINE = '1'
    try {
      expect(resolveConfig({ offline: false }).offline).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.FEISHU_GATEWAY_OFFLINE
      else process.env.FEISHU_GATEWAY_OFFLINE = previous
    }
  })

  it('normalizes bots and never invents credentials', () => {
    const config = resolveConfig({
      bots: [{ id: 'ops', enabled: false, domain: 'lark', appIdEnv: 'OPS_ID' }],
      allowlist: ['ou_alice'],
    })
    expect(config.bots[0]).toMatchObject({ id: 'ops', enabled: false, domain: 'lark', appIdEnv: 'OPS_ID' })
    expect(config.allowlist).toEqual(['ou_alice'])
  })

  it('exposes a Standard-Schema validator as Config', () => {
    expect(Config).toBeDefined()
    expect(typeof (Config as { '~standard': { validate: unknown } })['~standard'].validate).toBe('function')
  })
})

describe('implicitEnvNames', () => {
  it('produces POSIX-safe uppercased names', () => {
    expect(implicitEnvNames('my-bot.2')).toEqual({
      appId: 'FEISHU_GATEWAY_MY_BOT_2_APP_ID',
      appSecret: 'FEISHU_GATEWAY_MY_BOT_2_APP_SECRET',
    })
  })
})

describe('resolveBotCredentials', () => {
  const bot = { id: 'default', enabled: true, domain: 'feishu' as const }

  it('reads explicit env-var names first', () => {
    const env = { CUSTOM_ID: 'cli_custom', CUSTOM_SECRET: 'sec_custom' }
    const result = resolveBotCredentials({ ...bot, appIdEnv: 'CUSTOM_ID', appSecretEnv: 'CUSTOM_SECRET' }, env)
    expect(result.credentials).toEqual({ appId: 'cli_custom', appSecret: 'sec_custom', domain: 'feishu' })
    expect(result.source).toContain('env:CUSTOM_ID')
    expect(result.missing).toEqual([])
  })

  it('falls back to implicit names', () => {
    const result = resolveBotCredentials(bot, {
      FEISHU_GATEWAY_DEFAULT_APP_ID: 'cli_implicit',
      FEISHU_GATEWAY_DEFAULT_APP_SECRET: 'sec_implicit',
    })
    expect(result.credentials?.appId).toBe('cli_implicit')
    expect(result.source).toContain('env:FEISHU_GATEWAY_DEFAULT_APP_ID')
  })

  it('rejects missing secrets instead of falling back to config literals', () => {
    const result = resolveBotCredentials(bot, {})
    expect(result.credentials).toBeUndefined()
    expect(result.missing).toContain('FEISHU_GATEWAY_DEFAULT_APP_SECRET')
  })

  it('fails closed and reports missing names without exposing values', () => {
    const result = resolveBotCredentials(bot, { FEISHU_GATEWAY_DEFAULT_APP_ID: 'cli_only' })
    expect(result.credentials).toBeUndefined()
    expect(result.missing).toContain('FEISHU_GATEWAY_DEFAULT_APP_SECRET')
    expect(JSON.stringify(result)).not.toContain('cli_only')
  })

  it('rejects invalid env var names', () => {
    const result = resolveBotCredentials({ ...bot, appIdEnv: 'BAD;NAME' }, {})
    expect(result.credentials).toBeUndefined()
    expect(result.missing.join(' ')).toContain('invalid env var name')
  })

  it('keeps the lark domain', () => {
    const result = resolveBotCredentials(
      { ...bot, domain: 'lark' },
      { FEISHU_GATEWAY_DEFAULT_APP_ID: 'cli', FEISHU_GATEWAY_DEFAULT_APP_SECRET: 'sec' },
    )
    expect(result.credentials?.domain).toBe('lark')
  })
})

describe('redactedConfigSummary', () => {
  it('never includes secrets or allowlist contents', () => {
    const config = resolveConfig({
      bots: [{ id: 'default', enabled: true, domain: 'feishu', appIdEnv: 'APP_ID', appSecretEnv: 'APP_SECRET' }],
      allowlist: ['ou_secret_person'],
    })
    const summary = JSON.stringify(redactedConfigSummary(config))
    expect(summary).not.toContain('SUPER_SECRET')
    expect(summary).not.toContain('cli_x')
    expect(summary).not.toContain('ou_secret_person')
    expect(summary).toContain('"allowlistSize":1')
  })
})
