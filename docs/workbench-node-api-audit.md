# 工作台服务接口盘点

本机 Electron 候选版通过随包 Node.js 组件运行工作台。未迁移的请求得到 HTTP 501。无内嵌 Node.js 组件且未配置候选组件的 `yss workbench`，以及使用随包 `yss-dsh-sidecar` 的 DSH 插件，仍有 Rust 工作台入口。工程初始化、技能同步等独立 CLI 命令沿用原有发行方式。 [Electron 入口](../workbench-node/src/desktop.ts) · [CLI 入口](../src/cli.rs) · [DSH 组件清单](../plugins/dsh-workbench/package.json)

## 已接入 Node.js 的工作台能力

本轮新增 40 组 HTTP 方法和路径，另在既有 `POST /api/commands` 接入工程更新、归档与恢复登记、Spec 登记信息编辑、阶段记录、问题答复及支持范围内的内容确认。PR/MR 和 Issues 查询修复随相同候选版交付。

| 页面 | 本轮接入 |
| --- | --- |
| 首页和本机设置 | 刷新并发布读取序号、操作历史、Git 和平台客户端诊断、SQLite 用量及存储维护预览 |
| 产品工程与研发关联 | 工程更新、归档与恢复登记、Git 远端识别、研发关联登记及删除、GitHub 和 GitLab 关联查询与回执 |
| Spec | 正文和关联文档、问题答复、编辑基线与草稿、已有阶段及历史、简单本地材料确认、确认快照、差异及带摘要核对的文件读取 |
| Issues | 核对工单身份后查找本机已保存的关联轮次，读取留存的采用正文 |
| 执行记录与 Bot | 作业活动、NDJSON 事件续读、Spec 轮次的作业及成果接收状态、Bot 目录与会话、历史消息、草稿、终态提醒和已知作业回执 |

## 仍需迁移的工作台能力

| 功能 | Rust 服务的接口或调用面 |
| --- | --- |
| 工程维护 | `/api/engineering/catalog`、`inspect`、`preview`、`execute` 仍需模板 Bundle、预览指纹与工程作业执行契约。 |
| 备份、还原、存储写入 | `/api/backups`、`/api/restore-preview`、`/api/restore`、`/api/storage/maintain` 仍需兼容存量备份格式及完整的归档、提交与恢复流程。 |
| 生命周期协作 | `/api/specs/:id/lifecycle-sync`、工单轮次的远端读取与写入、`/api/commands` 中的共享目标、进展、人工验收和同步动作。 |
| 复杂材料与影响核查 | `/api/specs/:id/preview`、`/api/confirmations/:id/preview`、`/api/specs/:id/impact` 及带外部资料、关联原型或共享依赖的版本核查。 |
| Bot 配置和工程交付 | `/api/bots/creations/*`、`assistants/*/configuration`、`checkout`、`rounds` 派发及 `trace`、`evidence`，以及 `/api/bots/deliveries/*` 的完整流程。 |
| 在途运行与历史成果办理 | `/api/jobs/:id/cancel`、`input`、`citations` 和旧 Agent 的 `diff`、`acceptance`、`verify-acceptance`、`accept` 等。Node.js 已读回历史活动及已保存的接收记录。 |

Rust 工作台仍保有旧桌面进程控制、通知、工具诊断和历史 Agent 专用入口。Electron 的窗口、连接和通知由桌面主进程管理。旧 Pi 启动、原生会话及 Bot 工程交付按 DSH 迁移规格核对。 [Rust API](../src/workbench/api.rs) · [桌面迁移规格](spec/2026-12-06-workbench-electron-migration/2026-12-06-workbench-electron-migration-spec.md)

本机专项验证使用了真实 GitHub 和自建 GitLab 读接口。写入、冲突和回执重放在隔离目录验证，覆盖确认前源文件更新、编辑版本冲突、SQLite 快照与旧格式 Bot 消息。候选构建以 `7c840fc` 为基线，带入两轮桌面接口修复，沿用已核验的 PR/MR 界面资源。
