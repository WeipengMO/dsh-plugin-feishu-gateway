# v0.1.0-beta.3 发布前回归与真实环境验收报告

**日期**：2026-11-29（Asia/Shanghai）
**被测分支**：`codex/pre-release-beta3-review`
**被测提交**：`ecc85055748164ec9ff25074e58b87b74033a172`
**关联 PR**：[#65](https://github.com/WeipengMO/dsh-plugin-feishu-gateway/pull/65)
**包版本**：Gateway `0.1.0-beta.2` / Admin `0.1.0-beta.2`（源码版本；按 [发布指南](../docs/PUBLISHING.md)，`0.1.0-beta.3` 的版本号是在合并后在 `main` 上的独立 `chore(release)` 提交中递增的。因此本次用**同一提交构建的候选工件**做升级演练，候选工件在临时工作树中把版本改为 `0.1.0-beta.3`，**未**把版本号写进分支）
**运行环境**：Node `v24.22.2`、pnpm `12.18.0`、DSH CLI `0.2.2-rc.5`、Google Chrome `147.0.7727.116`（headless/CDP）
**执行方式**：Team Lead `lead`，全部命令在本机隔离 `DSH_HOME` 内执行

> 本报告只把**实际执行并观察到输出**的项写成 PASS。缺真实飞书测试应用、缺真实模型凭据、需要人工在飞书客户端点击的场景，一律写 BLOCKED / NOT TESTED。
> **未执行 `npm publish`、未创建 Tag、未合并 `main`、未改动生产 Profile / systemd 服务 / 生产 stateDir。** 生产 `dsh-web.service`（:3080）与 `dsh-feishu-channel.service`（:18095）在全部测试期间保持运行，未被重启或写入。

---

## 0. 判定摘要

| 维度 | 结论 |
| --- | --- |
| 静态门禁（docs / typecheck / build） | **PASS** |
| 单元与集成测试 | **PASS**：Vitest 451/451（35 文件）、Web Admin `node --test` 195/195 |
| 覆盖率 | **PASS**：语句 83.1% / 分支 76.72% / 函数 84.38% / 行 88.91% |
| 双包工件（pack / release:check / SHA256） | **PASS**：Gateway 205 条目 / 74 相对 import；Admin 17 条目 / 16 相对 import；两包 SHA256 校验 OK |
| `e2e:mock`（真实 DSH Host + Mock LLM） | **PASS 3/3**（修复测试脚手架缺陷后；修复前 FAIL，见 §7.1、§7.2） |
| `e2e:daemon-smoke` | **PASS** |
| 故障注入（`scripts/fault-injection.mjs`） | **PASS 9/9**，无确认缺陷 |
| 真实 Host 生命周期（安装/启停/重启/数据稳定/Admin 掉线恢复） | **PASS 15/15** |
| Web Admin 浏览器回归（真实 DSH Web + 真实 Admin 插件） | **PASS 5/5**，15 个页面状态 + 29 张截图基线 |
| 升级 / 回滚演练（beta.2 → 候选 → beta.2） | **PASS**（配置与原生 Session 兼容；无真实消息流量） |
| 真实飞书租户（长连接、卡片、审批、群聊、通知） | **BLOCKED**（无专用测试应用与凭据） |
| 真实商业模型 | **BLOCKED**（无测试模型凭据） |
| 定时任务真实触发 + 飞书通知 | **BLOCKED**（隔离 Web Profile 未装载原生 schedule 服务；真实触发需飞书租户） |
| **最终判定（§10）** | **BLOCKED（不可宣称可用于生产）**：全部可自动化项通过，但真实飞书租户与真实模型验收缺失，按 [PRERELEASE.md §6](../docs/PRERELEASE.md) 不得判定 READY。 |

---

## 1. 环境与隔离边界

| 项目 | 生产 | 本次验收 |
| --- | --- | --- |
| DSH_HOME | `~/.dsh` | `/home/ubuntu/dsh-workspace/beta3-env/home`、`/tmp/beta3-life`、`/tmp/beta3-upgrade` |
| Gateway Profile | `feishu-channel` | `feishu-gateway-test`（`offline: true`，无飞书 socket） |
| Web Profile | `web` | `web`（仅 Admin 插件 + mock LLM 路由） |
| stateDir | `~/.dsh/feishu-channel-state` | `beta3-env/state`、`/tmp/beta3-life/state`、`/tmp/beta3-upgrade/state` |
| 端口 | 3080 / 18095 | 3099 / 18191、3299 / 18391、3199 / 18291 |
| 模型 | 生产 `magpie` 路由 | 本机 `mock-llm.mjs`（`127.0.0.1:18080`） |
| 飞书 | 生产 App | **未使用任何真实飞书应用** |

隔离手段：

- `scripts/acceptance/env.mjs` 生成独立 `DSH_HOME`，并**显式**把 Admin 的 `stateDir` / `envFile` / `healthPort` 写入隔离 `cordis.patch.yml`。若缺少该覆盖，Admin 会回落到 `~/.dsh/feishu-channel-state`（生产状态），这一点已在文档中标注为禁止项。
- 所有进程用 PID 文件管理，停止按 PID，不用 `pkill -f` 模式匹配（本次实践中模式匹配曾误杀自身 shell，已改为 PID/`/proc` 精确匹配）。
- 升级演练的“历史数据”来自一次已完成 E2E 的临时 `DSH_HOME`（2 个真实原生 Session 目录），**不是**生产用户数据。

---

## 2. 自动化回归（§二）

在干净工作树（`ecc8505`）执行：

| 命令 | 结果 | 关键输出 |
| --- | --- | --- |
| `pnpm install --frozen-lockfile --offline` | PASS | 锁文件一致，供应链策略通过 |
| `pnpm run verify` | **PASS** | docs 34 文件 / 190 本地链接；typecheck；build；Vitest **451/451**；Web Admin **195/195**；`node --check` |
| `pnpm run test:coverage` | PASS | 语句 83.1% / 分支 76.72% / 函数 84.38% / 行 88.91% |
| `pnpm run pack` | PASS | 生成两个 `.tgz` |
| `pnpm run release:check` | PASS | Gateway 205 条目 / 74 import；Admin 17 条目 / 16 import；生成 `release-manifest.json` 与 `SHA256SUMS` |
| `(cd dist && sha256sum -c SHA256SUMS)` | PASS | 两包均 `OK` |

### 2.1 双包内容与兼容性

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| Gateway 包只含 Gateway 运行时（`lib`、`cordis.patch.yml`、`locale`、`docs`、`profiles`） | PASS | `release-manifest.json`：`entryCount 205` |
| Admin 包只含 `lib` + `cordis.patch.yml` + `README` | PASS | `entryCount 17` |
| 相对 import 全部指向包内存在的文件 | PASS | release:check 逐条校验（74 + 16） |
| 两包 `engines.dsh` 一致 | PASS | `>=0.2.2-rc.1 <0.3.0-0`，实测 `0.2.2-rc.5` 满足 |
| 两包 `engines.node` 一致 | PASS | `>=24.9.0`，实测 `v24.22.2` 满足 |
| 无 `.env` / 私钥 / 状态文件进入包 | PASS | release:check 排除规则 |

### 2.2 原生 Agent / Session 桥接（真实 Host + Mock LLM）

`pnpm run e2e:mock`（修复后）：

| 检查 | 结果 |
| --- | --- |
| 同一 Host 连续三轮复用同一 Session，且第二/三轮能回忆第一轮令牌 | PASS |
| 新 Host 进程冷启动恢复同一 Session 并回忆令牌 | PASS |
| 超时 / 取消 / 异常三种场景的隔离与事件归属 | PASS（`timeoutFired`、`timeoutBranchConsistent`、`cancelIsolated`、`errorIsolated`、`noOldTextLeaked`、`noCrossAttributedEvents`） |
| `pnpm run e2e:daemon-smoke`（长驻 Host、health、事件流、优雅关闭） | PASS |

---

## 3. 真实 DSH Host 生命周期（§二）

脚本：`scripts/acceptance/lifecycle.mjs`（结果：`/tmp/beta3-life/lifecycle-report.json`）

| # | 检查 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | Gateway 只安装到 `feishu-gateway-test` | PASS | `dsh-plugin-feishu-gateway@0.1.0-beta.2` |
| 2 | Admin 只安装到 `web` | PASS | `dsh-plugin-feishu-admin@0.1.0-beta.2` |
| 3 | 两包 engines 满足 | PASS | Node/DSH 约束与实测一致 |
| 4 | 组合后的 Profile 树包含 `feishu-gateway` 行 | PASS | `--dump-config` 13260 字节 |
| 5 | `web` Profile **不**包含 Gateway 行 | PASS | 无 `id: feishu-gateway` |
| 6 | `web` Profile 包含 `feishu-channel-admin` 行 | PASS | 无版本豁免、无 `allow-version` |
| 7 | Gateway 启动后 transport `connected` | PASS | `/health` |
| 8 | 原生 SessionBridge 可用 | PASS | `sessionBridge.available = true` |
| 9 | 重启 Gateway 成功（新 PID） | PASS | `gatewayProvided = true` |
| 10 | 重启前后 `stateDir` 持久数据字节不变 | PASS | inbox/outbox/sessions/dedup 哈希一致 |
| 11 | Admin 在 Gateway 停机时仍返回 200 | PASS | `/api/feishu-admin/state` |
| 12 | Gateway 恢复后 Admin 读到已保存配置 | PASS | `allowlist` 含 `ou_lifecycle` |
| 13 | Web 重启成功 | PASS | 新 token URL |
| 14 | 配置在 Web 重启后保留 | PASS | `replyTimeoutMs = 180000` |
| 15 | 原生 Session 存储在 Web 重启后仍可读 | PASS | `/sessions?status=active` 200 |

**未覆盖**：真实飞书长连接断线重连（需要真实 App），见 §5.2。

---

## 4. Web Admin 浏览器验收（§四）

### 4.1 方案

仓库没有 Playwright/Puppeteer 依赖，且验收机无法访问 npm registry。因此**复用本机 Chrome**，用 CDP 直接驱动（`tests/browser/cdp.mjs`，零第三方依赖），截图用内置 zlib 解码做“非空白 / 明暗主题”断言（`tests/browser/png.mjs`）。测试默认跳过，只有 `DSH_ADMIN_BROWSER=1` + `DSH_ADMIN_WEB_URL` 才执行，**不会**在普通 CI 里伪装通过。

环境：真实 `dsh web`（隔离 `DSH_HOME`）+ 真实 Admin 插件 + 真实 Gateway 进程（离线传输）。

### 4.2 结果（`research/beta3-screenshots/browser-report.json`）

| 用例 | 结果 | 覆盖 |
| --- | --- | --- |
| 桌面 1440×960 全页面渲染 | **PASS** | 11 个导航页 + 4 组子标签，均无 console error、无未捕获异常、无失败请求、无页面级横向溢出 |
| 深色主题一致性 | **PASS** | 用 `prefers-color-scheme: dark` 触发宿主主题；`.fgw-root` 的 `color-scheme` 变 dark，平均亮度从 251.3 降到 <140；总览/会话管理/用量与审计/模型与连接 4 页截图 |
| 移动端 390×844 | **PASS** | 总览/会话管理/定时任务/模型与连接 无页面级横向溢出 |
| 原生定时任务对话框 | **PASS（降级路径）** | 隔离 Web Profile 未装载原生 schedule 服务时，页面明确显示“原生定时任务服务不可用”，**不**伪造表单；未创建替代调度器 |
| 模型选择器 | **PASS** | 键盘 `ArrowDown` 打开 `listbox`，候选项可读、可选中 |
| 用量图表 | **PASS** | 17 个图表节点渲染；指针事件无 console error |

截图基线：`research/beta3-screenshots/`（29 张，含 light/dark × desktop/mobile × 各页面）。命名规则 `{theme}-{viewport}-{page}[-{tab}].png`，`browser-report.json` 记录每张图的尺寸、平均亮度、颜色数与溢出检查结果，可直接用于下一版本的逐像素/指标对比。

**限制**：本会话模型不支持读图，因此视觉结论来自 DOM 断言 + 像素统计（非空白、明暗、溢出），**未做人工目视审查**。截图已保存供人工复核。

---

## 5. 重点功能测试（§三）

说明：以下“单元/集成”指仓库既有测试 + 本次新增回归；`e2e:mock` 指真实 DSH Host + Mock LLM；`BLOCKED` 表示缺少真实飞书应用或真实模型凭据。

### 5.1 消息可靠性

| 用例 | 方式 | 结果 |
| --- | --- | --- |
| Inbox/Outbox 持久化、崩溃后不重放已执行副作用 | `scripts/fault-injection.mjs` S1–S9 | **PASS 9/9** |
| 重复事件去重（同一 messageId 只执行一次） | fault-injection S1/S7 + `tests/unit/dedup.test.ts` | PASS |
| 发送失败分类与永久失败停放（含结构化 SDK 拒绝） | `tests/unit/outbox.test.ts`、`retry.test.ts`（含本次分支新增用例） | PASS |
| 重启恢复：pending 重放、running 转 uncertain、torn JSONL 截断 | fault-injection S2/S3/S4/S8/S9 | PASS |
| 并发 / 每聊天 FIFO | fault-injection S7 | PASS |
| 单实例 owner lock，第二实例被拒绝 | fault-injection S6 | PASS |
| 升级/回滚期间 Inbox/Outbox 数据兼容 | 升级演练 | **NOT TESTED**（无真实消息流量，`inbox.jsonl`/`outbox.json` 未生成） |

### 5.2 WebSocket 与代理故障注入

| 用例 | 方式 | 结果 |
| --- | --- | --- |
| SDK 存活看门狗已启用（`wsConfig.pingTimeout: 10`） | `tests/unit/lark-transport.test.ts`（分支新增） | PASS |
| SDK 重连回调映射为 `reconnecting` → `connected` | 同上 | PASS |
| 传输层断连 / 重连状态机 | `tests/unit/lark-transport.test.ts`、fault-injection | PASS |
| 代理不可用时的启动与回退 | `tests/proxy-startup.smoke.sh`、`tests/unit/proxy-url.test.ts`、`no-proxy.test.ts` | PASS |
| **TCP 静默假死（真实 Feishu 端点黑洞）** | 需真实测试应用 + 可控制代理 | **BLOCKED** |
| 真实断网 / 代理失败后的自动重连与消息恢复 | 需真实长连接 | **BLOCKED** |

**诚实边界**：本次只验证到“产品确实把 `pingTimeout` 交给 SDK”和“SDK 回调被正确映射”，没有在真实飞书 WS 端点上制造 TCP 黑洞。SDK 的 ping 间隔由服务端 pong 下发（默认 120s），在没有真实握手协议的情况下无法用本地假服务器复现，强行模拟会得到不可信的结论。

### 5.3 Session 管理

| 用例 | 方式 | 结果 |
| --- | --- | --- |
| 归档 / 恢复 / 解除飞书关联，不删除原生历史 | `tests/unit/session-registry.test.ts`、`web-admin/test/session-organizer.test.mjs`、`session-read.test.mjs` | PASS |
| 回收站（软删除）与“已归档”列表分离 | 同上 | PASS |
| 批量归档 / 批量恢复 / 批量删除（单次 ≤20，跨页选择） | 同上 | PASS |
| 永久删除仅在 `@michengai/dsh-archive-manager` 完整 API 存在时可用 | 同上（含本次分支 `fail closed` 改动） | PASS |
| archive-manager 缺失 → 按钮禁用且其他功能正常 | 同上 + 浏览器“会话管理”页 | PASS |
| live Session 服务缺失 → 永久删除 fail closed（不再默认“非活跃”） | `web-admin/test/session-organizer.test.mjs`（分支新增用例） | PASS |
| 活跃会话 / 定时任务会话 / 父子会话引用阻止删除 | 同上 | PASS |
| 浏览器：对话历史/已归档/回收站/自动整理/上下文管理/飞书聊天关联 六个标签 | 浏览器回归 | PASS |

### 5.4 原生上下文压缩

| 用例 | 方式 | 结果 |
| --- | --- | --- |
| `/context`、`/compact` 命令解析与回复 | `tests/unit/commands.test.ts`、`tests/integration/control-commands.test.ts` | PASS |
| 自动压缩策略暴露与校验 | `tests/unit/admin-config.test.ts`、`web-admin/test/compaction-status.test.mjs` | PASS |
| 压缩失败不破坏当前轮 | `tests/unit/dsh-session-bridge.test.ts` | PASS |
| 压缩后上下文连续性 / 模型切换后压缩 | 需真实模型 | **NOT TESTED** |
| 原生压缩事件持久化 | `e2e:mock` 间接覆盖（Session 事件） | PASS（结构层面） |

### 5.5 飞书卡片

| 用例 | 方式 | 结果 |
| --- | --- | --- |
| 流式卡片更新序列、终态收尾 | `tests/unit/task-progress-card.test.ts` | PASS |
| 取消按钮与取消语义 | 同上 + `tests/integration/gateway.test.ts` | PASS |
| 任务完成 DONE 表情 / 失败 CrossMark 表情 | `tests/unit/lark-transport.test.ts`、`task-progress-card.test.ts` | PASS |
| 重复通知保护（同一终态只回执一次） | 同上 | PASS |
| 真实飞书客户端卡片渲染与点击 | 需真实租户 | **BLOCKED** |

### 5.6 工具审批

| 用例 | 方式 | 结果 |
| --- | --- | --- |
| 允许一次 / 拒绝 / 超时 / 取消 | `tests/unit/approval-manager.test.ts`、`approval-store.test.ts` | PASS |
| 重复点击只生效一次（nonce 一次性） | 同上 | PASS |
| 跨用户 / 跨聊天点击被拒绝 | `tests/integration/approval-streaming.test.ts` | PASS |
| 审批记录与审计读模型 | `web-admin/test/approvals-read.test.mjs`、`approvals-panel-render.test.mjs` | PASS |
| 真实审批卡片在飞书中点击 | 需真实租户 | **BLOCKED** |

### 5.7 定时任务

| 用例 | 方式 | 结果 |
| --- | --- | --- |
| 创建 / 暂停 / 恢复 / 立即执行 / 删除 | `tests/unit/schedule-manager.test.ts`、`schedule-spec.test.ts`、`tests/integration/schedule-commands.test.ts` | PASS |
| 实际触发与执行失败分类 | `tests/unit/schedule-native.test.ts`、`web-admin/test/schedule.test.mjs` | PASS |
| 通知回执与重复通知保护 | `tests/unit/schedule-card.test.ts` | PASS |
| 重启后恢复任务 Session | `schedule-native.test.ts`（`restoreTaskSessions`） | PASS |
| 浏览器：任务列表 / 运行历史 / 操作审计 | 浏览器回归 | PASS（原生服务缺失时明确降级） |
| 真实触发 + 飞书通知到达 | 需真实租户 + 原生 schedule 服务 | **BLOCKED** |

### 5.8 模型路由、Agent 预设、Skills、外部工具

| 用例 | 方式 | 结果 |
| --- | --- | --- |
| 主模型 / 备用模型顺序、冲突校验 | `tests/unit/admin-config.test.ts`、`config.test.ts` | PASS |
| Agent 预设选择与继承语义（继承 vs 显式清除） | `tests/unit/admin-config.test.ts`、`web-admin/test/client.test.mjs` | PASS |
| Skills 默认禁用、仅飞书工作区生效、预算限制 | `web-admin/test/skills-manager.test.mjs` | PASS |
| MCP / 外部工具配置隔离 | `web-admin/test/external-tools.test.mjs` | PASS |
| 浏览器：模型选择器键盘操作 | 浏览器回归 | PASS |
| 真实模型切换与 fallback 实际请求 | 需真实模型 | **NOT TESTED** |

---

## 6. 升级与回滚（§五）

脚本：`scripts/acceptance/upgrade.mjs`（结果：`/tmp/beta3-upgrade/upgrade-report.json`）

| 步骤 | 内容 | 结果 |
| --- | --- | --- |
| 基线 | 安装 `v0.1.0-beta.2` 的两个 tgz 到隔离 Profile | PASS（`gateway 0.1.0-beta.2` / `admin 0.1.0-beta.2`） |
| 造数 | 通过 Admin API 保存受管配置（allowlist、`replyTimeoutMs=240000`、卡片开关）；拷入 2 个真实原生 Session 目录 | PASS（`saveStatus 200`） |
| 备份 | `stateDir` + DSH `sessions/` 全量复制到 `backup-before-upgrade/` | PASS |
| 升级 | 安装候选 tgz（临时工作树中版本 `0.1.0-beta.3`），重启两个进程 | PASS（两包均 `0.1.0-beta.3`） |
| 升级后兼容 | `/state` 200、配置保留、`admin-config.json` 可解析、`/sessions` 200、`/sessions/ledger` 200、Gateway 健康 | PASS |
| 持久数据 | `admin-config.json`、`dedup.json` 字节不变；未存在的 `inbox/outbox/sessions.json` 不被凭空创建 | PASS |
| 回滚 | 重装 `v0.1.0-beta.2` + 恢复备份，重启 | PASS（两包回到 `0.1.0-beta.2`，配置仍可读） |

**限制**：`ops-runtime.json` / `ops-events.jsonl` / `ops-approvals.json` / `ops-schedule.json` / `.owner.lock` 属于运行期遥测与锁文件，升级后会自然重写，不作为持久数据比对项（已在报告中单独列出）。没有真实消息流量，因此 Inbox/Outbox 的跨版本兼容未实测。

---

## 7. 发现的问题、修复与回归证据

### 7.1 P1（测试脚手架，阻断发布门禁）：MOCK-LLM 丢弃人类消息导致 `e2e:mock` 全红

**现象**：`pnpm run e2e:mock` 三个检查全 FAIL，回复只剩 `已记录：`，第二/三轮无法回忆令牌，冷启动恢复也失败。

**根因**：`#63` 的按轮时间上下文把 `<system-reminder>` 块**前置到同一条 user 消息**里。`scripts/real-runtime/mock-llm.mjs` 的 `realUserText()` 只判断 `startsWith('<system-reminder>')` 就整条丢弃，于是“人类文本”被删空，Mock LLM 看不到任何用户输入。**这是测试适配器缺陷，不是产品缺陷**（真实模型看到的是完整消息）。

**修复**：

- 新增 `scripts/real-runtime/mock-llm-core.mjs`（+ `.d.mts`）：`humanText()` 循环剥离前置的 `<system-reminder>` / `<runtime-context>` 块，保留其后的人类文本；`generateReply()` 只从剥离后的文本取“当前问题/历史记忆”。
- `mock-llm.mjs` 改为调用该纯函数模块，行为不变但可单测。

**回归证据**：

- 新增 `tests/unit/mock-llm-core.test.ts`（9 用例）：前置块剥离、多块叠加、纯上下文消息、内容分片、回忆成功、回忆失败。
- 修复后 `pnpm run e2e:mock` **3/3 PASS**，回复分别为 `已记录：请记住字符串 …`、令牌、令牌，冷启动 `resumeReply` 为令牌。

### 7.2 P1（测试脚手架，假绿风险）：隔离场景的“超时”从未真正超时，交叉归属检查恒为 0

**现象**：修复 7.1 后 `isolation` 仍 FAIL（`allCreateNewSession`、`noCrossAttributedEvents`）。

**根因**（两处）：

1. `resolveConfig()` 在 `b01af54` 起把 `replyTimeoutMs` **下限抬到 5000ms**；而探针用 `replyTimeoutMs: 200` + Mock LLM `DELAY_MARKER` 600ms，超时永远不会触发，所谓“超时场景”实际是一次正常完成。
2. `crossAttributed` 的判定是 `oldIds.includes(e.sessionId) && newIds.includes(e.sessionId)`，单个事件只有一个 `sessionId`，除非新旧 ID 相同否则恒为 0 —— 这是一个**永远通过**的假断言。

**修复**：

- Mock LLM 新增 `SLOW_MARKER`（8s 延迟，明确大于 5s 下限）；探针改用 `replyTimeoutMs: 5_000` + `SLOW_MARKER`，让超时真实发生。
- 探针记录 `timedOut`，并根据诊断文案（“原会话已保留” vs “原会话已隔离”）判定分支，要求**文案与实际 Session 身份一致**（`branchConsistent`）。这是产品的真实契约：DSH 确认 Agent 已空闲时保留绑定，否则隔离。
- 交叉归属改为**有意义的重叠检测**：替换 Session 开始后，旧 Session 不得再产生事件（`oldEventsAfterNewStart`）。
- `evaluateIsolation()` 输出 `timeoutFired` / `timeoutBranchConsistent` / `cancelIsolated` / `errorIsolated`，替换掉 `allCreateNewSession`。

**回归证据**：

- `tests/unit/e2e-lib.test.ts` 新增 3 个用例：保留分支 + 文案一致 → PASS；文案与身份不一致 → FAIL；从未超时 → FAIL。
- 修复后 `isolation` 全绿，且 `timeoutFired: true`（证明超时确实发生）。

### 7.3 P2（已在被测分支内修复，本次复核）：永久删除必须 fail closed

`ecfc78f` 把 `createArchiveManagerDeleter()` 改为在缺少 live Session 服务时返回 `null`（此前会默认“非活跃”并允许删除）。本次复核：

- `web-admin/test/session-organizer.test.mjs` 新增用例通过；
- 浏览器“会话管理 → 已归档”在无 archive-manager 时按钮禁用、页面不报错；
- 升级/回滚后该行为不变。

### 7.4 P3（文档）：`docs/PUBLISHING.md` 的 beta.3 示例版本号

分支已修正（`beta.2` → `beta.3`），`docs:check` 通过。

---

## 8. 脱敏日志与证据

- `e2e:mock` 报告：`.tmp/e2e/session-bridge-mock-*/report.json`（`status: PASS`，`checks` 三项全绿）
- 生命周期：`/tmp/beta3-life/lifecycle-report.json`（15 项 PASS）
- 升级/回滚：`/tmp/beta3-upgrade/upgrade-report.json`（`ok: true`）
- 浏览器：`research/beta3-screenshots/browser-report.json`
- 故障注入：`/tmp/beta3-fi.log`（`TOTALS {"PASS":9}`，`DISCOVERED BUGS: (none)`）

日志脱敏约定：所有证据只包含 `open_id` 形状的测试标识（`ou_test`、`ou_lifecycle`、`ou_beta3_upgrade`）、mock 模型名与本地路径；**不含** App ID/Secret、API Key、真实用户 open_id、真实聊天 ID 或消息正文。Web URL 的访问 token 只存在于 `/tmp` 下的隔离日志，未写入仓库。

---

## 9. 剩余风险与需要人工执行的最小步骤

### 9.1 剩余风险

1. **真实飞书链路完全未验证**：长连接、事件订阅、卡片渲染、审批点击、群聊权限、定时通知都只有单元/集成或 Mock 级证据。
2. **真实模型未验证**：模型路由、fallback、上下文压缩、工具调用链只在 Mock LLM 下跑通。
3. **WebSocket 黑洞场景未实测**：只证明 `pingTimeout` 已下发给 SDK 且回调映射正确；真实代理断网恢复时间未测。
4. **升级演练无消息流量**：Inbox/Outbox 跨版本兼容性未实测。
5. **定时任务 UI 未在“原生服务可用”的 Profile 中验证**：隔离 Web Profile 未装载 `dsh-schedule`，页面走的是明确的降级分支。
6. **视觉基线未经人工目视**：本会话模型不支持读图，截图结论来自 DOM/像素统计。
7. **候选工件版本号**：分支仍是 `0.1.0-beta.2`，beta.3 版本号需在合并后按 `docs/PUBLISHING.md` 单独提交；升级演练用的是临时工作树里的 `0.1.0-beta.3`。

### 9.2 需要人工执行的最小步骤（其余均已自动化）

| # | 人工操作 | 目的 |
| --- | --- | --- |
| 1 | 在飞书开放平台创建一个**专用测试自建应用**，开启机器人、`im.message.receive_v1`、卡片回调与 `im:message.urgent*`（如要测加急），发布版本；把测试账号加入可用范围 | 解锁所有真实飞书用例 |
| 2 | 提供 `FEISHU_GATEWAY_DEFAULT_APP_ID` / `FEISHU_GATEWAY_DEFAULT_APP_SECRET` / `FEISHU_GATEWAY_TEST_ALLOWLIST`（测试账号 open_id）到隔离环境 | 运行 `pnpm run e2e:preflight` / `e2e:feishu` |
| 3 | 提供一套**测试模型**凭据（`FEISHU_GATEWAY_TEST_LLM_KEY` / `_BASE_URL` / `_MODEL`） | 运行 `e2e:real-llm`，验证真实模型与压缩 |
| 4 | 在飞书客户端手动发送 3 条消息、点击一次“允许一次”和一次“拒绝”、点击卡片“取消” | 验证卡片与审批真实交互 |
| 5 | 断网/切换代理 30 秒后恢复，观察 Gateway 日志与飞书侧回复 | 验证真实重连与消息恢复 |
| 6 | 在隔离 Web Profile 安装 `@deepseek-ai/dsh-schedule`（本机 CLI 自带版本）后重启，创建一条 1 分钟后触发的任务 | 验证定时任务 UI 创建与真实触发 |
| 7 | 人工目视复核 `research/beta3-screenshots/`（29 张） | 补齐视觉审查 |

---

## 10. 最终判定

**BLOCKED — 不可宣称可用于生产。**

- 所有**可自动化**的门禁与隔离环境验收均通过：静态门禁、451 + 195 测试、覆盖率、双包工件、`e2e:mock` 3/3、`e2e:daemon-smoke`、故障注入 9/9、真实 Host 生命周期 15/15、Web Admin 浏览器 5/5、升级/回滚演练。
- 但按 [PRERELEASE.md §6](../docs/PRERELEASE.md)，**真实飞书租户验收缺失**即不得判定 READY；真实模型、真实 WS 故障恢复、定时任务真实触发同样缺失。
- 本次未发现**产品**级 P0/P1 缺陷；发现并修复了两个 **P1 测试脚手架**缺陷（§7.1、§7.2），它们此前会让 `e2e:mock` 要么假红、要么假绿，属于发布门禁可信度问题。
- 未执行：`npm publish`、创建 Tag、合并 `main`、修改生产 Profile / systemd / 生产 stateDir。

**解除 BLOCKED 的条件**：完成 §9.2 的 1–6 项并在本报告追加真实租户与真实模型证据；届时可重新评估为 READY。

---

## 附录 A：本次提交内容

| 文件 | 说明 |
| --- | --- |
| `scripts/real-runtime/mock-llm-core.mjs` / `.d.mts` | 可单测的 Mock LLM 纯逻辑（剥离前置上下文块） |
| `scripts/real-runtime/mock-llm.mjs` | 改用上述模块；新增 `SLOW_MARKER` |
| `scripts/real-runtime/native-session-probe.mjs` | 超时场景真正超时；分支一致性；重叠事件检测 |
| `scripts/e2e/lib.mjs` / `.d.mts` / `run.mjs` | 隔离判定改为可证伪的契约断言 |
| `tests/unit/mock-llm-core.test.ts` | 9 个回归用例 |
| `tests/unit/e2e-lib.test.ts` | 隔离判定新增 3 个用例 |
| `scripts/acceptance/env.mjs` | 隔离双 Profile 环境（PID 管理、显式 stateDir） |
| `scripts/acceptance/lifecycle.mjs` | 真实 Host 生命周期验收 |
| `scripts/acceptance/upgrade.mjs` | 升级 / 回滚演练 |
| `tests/browser/cdp.mjs` / `png.mjs` / `admin-ui.test.mjs` | 零依赖 CDP 浏览器回归与截图断言 |
| `research/beta3-screenshots/` | 29 张截图 + 机器可读报告（视觉基线） |
| `docs/E2E.md` | 新增隔离环境、生命周期、升级、浏览器回归的运行方式与注意事项 |
| `package.json` | 新增 `acceptance:*` 与 `test:browser` 脚本 |

## 附录 B：复现命令

```bash
# 1. 静态与自动化
pnpm install --frozen-lockfile
pnpm run verify
pnpm run test:coverage
pnpm run pack && pnpm run release:check
(cd dist && sha256sum -c SHA256SUMS)

# 2. 真实 Host + Mock LLM
pnpm run e2e:mock
pnpm run e2e:daemon-smoke
node scripts/fault-injection.mjs

# 3. 隔离环境 + 生命周期
node scripts/acceptance/env.mjs start --root /tmp/beta3-env
node scripts/acceptance/lifecycle.mjs --root /tmp/beta3-life --web-port 3299 --daemon-port 18391

# 4. 浏览器回归
DSH_ADMIN_BROWSER=1 DSH_ADMIN_WEB_URL="$(node scripts/acceptance/env.mjs url --root /tmp/beta3-env)" \
  node --test tests/browser/admin-ui.test.mjs

# 5. 升级 / 回滚（先用上一版与候选版各自构建并 pack）
node scripts/acceptance/upgrade.mjs --from-dir <beta.2-dist> --to-dir <beta.3-dist> \
  --root /tmp/beta3-upgrade --seed-home <一个已完成 E2E 的临时 DSH_HOME>
```
