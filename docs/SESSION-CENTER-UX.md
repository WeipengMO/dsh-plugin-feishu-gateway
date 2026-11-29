# 飞书会话管理

入口：**DSH Web → 飞书管理 → 会话管理**。保留统一管理后台与页面内确认弹窗。

| 页面 | 操作 |
| --- | --- |
| 对话历史 | 归档、移入回收站 |
| 已归档 | 恢复、移入回收站 |
| 回收站 | 恢复至进入前状态、永久删除（需安全删除服务） |
| 自动整理 | 按可靠最后活跃时间自动归档、回收站保留期限与到期预览、工作区整理 |
| 上下文管理 | 原生压缩引擎状态、默认策略和已观察的压缩统计 |
| 飞书聊天关联 | 独立解绑，不删除聊天历史 |

支持多选（每批最多 20 条）、预览、一次性确认令牌和逐条安全检查。归档不删除正文，回收站只增加可恢复索引；旧版回收站条目独立显示。永久删除不可恢复，仅在回收站 UI 提供，要求推荐安装的 [archive-manager](https://github.com/MichengAI/dsh-archive-manager) 在 web Profile 中加载，并能查询原生 live Session 状态。旧归档删除 API 暂保留兼容性。正在运行、绑定、定时任务、待审批/消息和已知父子引用都会阻止永久删除。缺乏跨进程 writer 排他协议时，自动永久删除仍不开放，回收站期限只用于预览；人工删除也须真实环境验证。不会估算虚假释放空间。

```bash
dsh plugin --profile web add @michengai/dsh-archive-manager
dsh --profile web --dump-config
```

自动归档默认关闭，启用后按可靠最后使用日期判断。上下文压缩由 feishu-channel Profile 的 DSH 原生 compaction-basic 引擎负责，与归档、回收站、磁盘清理不同。兼容引擎公开配置时可显示自动开关、默认阈值与预留；旧版本显示未知。使用 /context 和 /compact 查看和手动触发。详见 [上下文压缩](CONTEXT-COMPACTION.md) 和 [Session 生命周期](SESSION-LIFECYCLE.md)。
