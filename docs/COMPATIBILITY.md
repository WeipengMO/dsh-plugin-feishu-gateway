# 版本兼容性分析

> **版本兼容性参考**：下文环境和依赖版本是记录时的快照，并非最新 npm 发布或生产部署状态。当前要求以 [Gateway](../package.json) 和 [Admin](../web-admin/package.json) 的 `engines` 为准，当前安装流程见 [首次部署](GETTING-STARTED.md)。不要通过版本豁免忽略真实不兼容问题。

> 目标：说明本插件与当前 DSH 运行时、Node、Cordis、飞书 SDK 的兼容边界，以及
> **如何在不使用 `allow-version` 的前提下通过官方兼容性检查**。

---

## 1. 实测环境（本机）

| 组件 | 版本 | 来源 |
| --- | --- | --- |
| DSH CLI / `dsh-app-boot` | `0.2.2-rc.1` | `/home/ubuntu/.npm-global/lib/node_modules/@deepseek-ai/dsh/package.json` |
| `@deepseek-ai/cordis` | `4.1.0` | `cordis/package.json` |
| `@deepseek-ai/schemastery` | `3.19.0` | `schemastery/package.json` |
| `@deepseek-ai/dsh-session` / `dsh-agent` / `dsh-api-session-controller` / `dsh-package-manifest` | `0.2.2-rc.1` | 各包 `package.json` |
| Node.js | `v24.22.2` | `node -v` |
| pnpm | `12.18.0` | `pnpm -v` |
| npm | `11.13.0` | `npm -v` |
| `@larksuiteoapi/node-sdk` | `1.76.0`（记录时的锁定版本；不代表当前最新版） | `npm view` / `pnpm-lock.yaml` |
| TypeScript | 历史版本 `5.9.3`；当前源码 `7.0.2` | `devDependencies` |
| Vitest | 历史版本 `3.2.7`；当前源码 `4.1.12` | `devDependencies` |

DSH CLI 自身声明 `"engines": { "node": ">=24.9.0" }`，本插件因此也声明 `>=24.9.0`
（不是 Cordis 文档里更宽松的 `>=22.19.0` —— 运行 DSH 的约束更严格）。

---

## 2. DSH 官方兼容性检查到底怎么工作

入口：`@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility()`
（`lib/index.js:1094-1145`，类型见 `lib/types/plugin-compatibility.d.ts`）。

```
runtimeVersion = getDshRuntimeVersion()      // 读 dsh-app-boot/package.json 的 version = 0.2.2-rc.1

if (manifest.engines.dsh 存在):
    semver.satisfies(runtimeVersion, engines.dsh, { includePrerelease: true })
    → 不满足 => requirements = { "engines.dsh": range }，拒绝安装/启动
    → peerDependencies 被完全忽略
else:
    遍历 peerDependencies 中名字为 `@deepseek-ai/dsh` 或 `@deepseek-ai/dsh-*` 的项，
    逐项与 runtimeVersion 比较（workspace:^ / ~ / * 视为当前运行时）
```

关键点：

1. **预发布版本参与范围比较**（`includePrerelease: true`）。`^0.2.2` **不匹配**
   `0.2.2-rc.1`（实测 `semver.satisfies('0.2.2-rc.1','^0.2.2',{includePrerelease:true}) === false`），
   这是一个容易踩的坑。
2. **安装前检查 + 启动时检查**各做一次；本地路径安装会直接读该目录的 `package.json`。
3. 拒绝码 `incompatible-version`，CLI 退出码 1。
4. 唯一「合法绕过」是 `dsh plugin --profile <p> allow-version <pkg@version> --dsh-version <exact> --accept-risk`，
   它写入 profile 的 `compatibility.json`，且要求精确版本对 + 显式风险确认。**插件代码无法自授豁免。**

### 本项目的声明

```json
"engines": {
  "node": ">=24.9.0",
  "dsh": ">=0.2.2-rc.1 <0.4.0-0"
}
```

选 `<0.4.0-0` 而不是 `<0.4.0` 的原因与 `<0.3.0-0` 相同：开启 `includePrerelease` 后，
`>=0.2.2-rc.1 <0.4.0` 会意外把 `0.4.0-rc.1` 判为满足，而 `<0.4.0-0` 不会。
实测：

| 版本 | `>=0.2.2-rc.1 <0.4.0-0` |
| --- | --- |
| `0.2.2-rc.1` | ✅ |
| `0.2.3` | ✅ |
| `0.3.0-rc.2`（本机，已适配并验证） | ✅ |
| `0.4.0-rc.1` | ❌ |

因为 `engines.dsh` 存在，我们的 `peerDependencies` 只有 `@deepseek-ai/cordis: ~4.1.0`，
**不声明任何 `@deepseek-ai/dsh*` peer**，从而彻底避免与运行时版本检查的交叉影响。

> ⚠️ 如实说明：本机已在 `0.3.0-rc.2` 上完成适配并通过 `pnpm run verify`
> （`pnpm test` 455 项 + web-admin 196 项）。范围 `>=0.2.2-rc.1 <0.4.0-0` 表示
> 「按 0.2.x / 0.3.x 的公开 API 编写、预期兼容这两个主版本」，**不代表已对每个补丁版本做过实测**。
> 升级 DSH 后应重跑 `pnpm run verify` 并按新的 `dsh --version` 复核本文件。

### DSH 0.3 的浏览器会话校验变更

0.3 移除了 `connection.requestRejection` / `connection.admit`，改为由 WebServer 在路由
分发前完成准入（`webserver/authorize`），并把 `Peer` 作为 handler 的第三个参数传入。

- Gateway（`dsh-plugin-feishu-gateway`）不直接处理 HTTP 准入，无需改动。
- Admin（`dsh-plugin-feishu-admin`）路由声明 `auth: 'required'`，用 handler 的 `peer`
  做定时任务权限判断；同时保留 0.2 的 `requestRejection`/`admit` 分支以兼容旧运行时。

**本项目没有、也不会使用 `dsh plugin allow-version`、没有创建 `compatibility.json`，
没有设置任何版本豁免。** 运行时主版本升级时，正确做法是发布适配后的插件版本并更新
`engines.dsh`，而不是申请豁免。

---

## 3. Cordis / 插件框架兼容

| 约束 | 本插件做法 |
| --- | --- |
| Cordis `4.1.0` 插件形状 | 命名导出 `name` / `inject` / `Config` / `apply`，另有等价 default 对象 |
| `Config` 必须是 Standard Schema | `schemastery@3.19.0` 的 `Schema.object(...)` 自带 `~standard` |
| 生命周期 | 只用 `ctx.effect` / `ctx.on` / `ctx.provide` / `ctx.get`；**不用** 4.1.0 中不存在的 `ready`/`dispose` 事件、`ctx.scope`、`Context.service` |
| `apply()` 返回值 | 返回 `void`（返回普通对象会被 `Fiber._execute` 判为非法 effect） |
| 服务注入 | `inject: ['agents','agentLoop','sessions','llm']`；缺失时插件不激活而非崩溃 |
| ESM | `"type": "module"`，`module/moduleResolution: NodeNext`，相对导入带 `.js` 后缀 |

`@deepseek-ai/cordis` 声明为 `peerDependencies: { "~4.1.0" }`，
`@deepseek-ai/schemastery` 声明为 `dependencies`（与官方 `dsh-schedule` 等包一致）。

---

## 4. 飞书 SDK 兼容

`@larksuiteoapi/node-sdk@1.76.0`（MIT）固定为**精确版本** `1.76.0`，不写 `^`。
使用到的公共 API（全部来自该包自带的 `types/index.d.ts`）：

| API | 用途 |
| --- | --- |
| `new WSClient({ appId, appSecret, domain, autoReconnect, onReady/onError/onReconnecting/onReconnected })` | 长连接客户端 |
| `ws.start({ eventDispatcher })` / `ws.close({ force })` | 连接生命周期 |
| `new EventDispatcher({}).register({ 'im.message.receive_v1': handler })` | 事件订阅 |
| `new Client({ appId, appSecret, domain })` | REST 客户端 |
| `client.im.message.reply({ data: { content, msg_type, uuid }, path: { message_id } })` | 回复私聊 |
| `client.im.message.create({ data: { receive_id, msg_type, content, uuid }, params: { receive_id_type: 'chat_id' } })` | 主动发送 |
| `Domain.Feishu` / `Domain.Lark` | 域名枚举 |

SDK 通过**动态 import** 加载，因此 offline / 测试 profile 无需真正初始化 SDK。
`domain: 'feishu' | 'lark'` 对应 `Domain.Feishu` / `Domain.Lark`。

SDK 依赖 `protobufjs`（有 postinstall）与 `ws`；pnpm 12 的构建脚本白名单在
`pnpm-workspace.yaml` 的 `allowBuilds` 中显式列出 `esbuild`、`protobufjs`，
使 `pnpm install --frozen-lockfile` 在 CI 中可重复且不报 `ERR_PNPM_IGNORED_BUILDS`。

---

## 5. TypeScript / 构建兼容

- `target: ES2023`、`module: NodeNext`、`moduleResolution: NodeNext`、`strict: true`。
- 源码中相对 import 一律带 `.js` 后缀 → 编译产物可被 Node ESM 直接加载；
  Vitest/Vite 会把 `.js` 回退解析到 `.ts`（已由 `tests/smoke.test.ts` 验证）。
- 构建用纯 `tsc`：`lib/**/*.js` + `lib/types/**/*.d.ts`，无打包器、无运行时生成器。
- `declarationDir: lib/types` 与官方 `lib/index.js` + `lib/types/index.d.ts` 布局一致。
- `Config` / default 导出使用不透明类型标注，避免 TS2742 把 pnpm 内部的
  `.pnpm/@deepseek-ai+cosmokit@...` 路径泄漏进公开 `.d.ts`。

---

## 6. 已知不兼容 / 风险

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| DSH 升级到新主版本 | 官方 `engines.dsh` 检查会拒绝安装 | 已发布适配 0.3 的版本并更新范围；**不申请豁免** |
| `ctx.agents` / `agent/assistant-stream` 在 0.3.x 变更 | 原生 Session 桥接失效 | `DshSessionBridge.available` 会变 false，插件降级为诊断回复而非崩溃；升级时按新 `.d.ts` 复核 |
| 飞书 SDK 大版本升级改动 `WSClient` | 连接失败 | SDK 精确锁版本；升级前跑集成测试并核对 `types/index.d.ts` |
| 未加载 `dsh-agent-loop`（`agentLoop` 服务缺失） | 插件不激活 | 测试 Profile 包含 `dsh-base`；`health()` 报告 `degraded` |
| 无真实凭据 | 未做真实 E2E | 文档明确声明；`offline: true` 用 Mock 验证全链路 |
| Node < 24.9.0 | DSH 本身不支持 | `engines.node` 声明 + CI 固定 Node 24 |

---

## 7. 复核命令

以下版本号为历史实例。发布 RC 前还需核对当前两个 package.json 的 engines 与测试机真实 DSH 版本，并参照 [测试版发布检查](PRERELEASE.md) 记录双包验收。

```bash
dsh --version                       # 记录实际输出；不得假定仍为 0.2.2-rc.1
node -p "require('./package.json').engines"
pnpm run verify                     # typecheck + build + tests（数量以 CI 为准）
pnpm run pack                       # 分别生成 Gateway 与 Admin 两个 tarball
pnpm run release:check              # 检查双包入口、版本、文件与哈希
# 如需复核历史 DSH 0.2.2-rc.1 的兼容性判定（只读）：
node -e "const s=require('semver'); console.log(s.satisfies('0.2.2-rc.1','>=0.2.2-rc.1 <0.3.0-0',{includePrerelease:true}))"
```
