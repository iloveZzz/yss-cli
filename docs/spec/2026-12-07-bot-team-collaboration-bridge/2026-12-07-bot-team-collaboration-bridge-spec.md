# 团队 Spec 协作 × Bot 工程交付桥接（Wave 2 立项草案）

<!-- yss-spec
{
  "schemaVersion": 1,
  "scope": "将单机 Bot 工程交付、有界 Mandate 自驱、无损冻结候选与验证证据桥接至 Spec 生命周期团队协作共享轮次，保留团队轮次单一共享写者与逐 AC 团队签收收敛边界",
  "contentStatus": "draft",
  "resources": [],
  "questions": [
    "团队成员跨设备复核另一成员产出的冻结候选差异（.patch）与凭证原文时，哪些材料允许随共享轮次上传团队仓/服务端，哪些仍留在执行者本机工作台？",
    "当团队项目开启团队共享轮次后，同一工程同一 Spec 是否同时允许纯手工团队成员上报与 Bot Mandate 托管子轮并行，抑或沿用单工程互斥锁？",
    "Bot 自动只读核对报告（auto_review / review 轮次）作为团队共享轮次的证据提交时，是否沿用现有离线待提交报告重试队列并标明执行者本机身份？"
  ]
}
-->

2026-12-07 · Wave 2 预立项业务规格草案（基于本轮已确认的 Q7 / Q8 与 [《Spec 生命周期团队协作》](../2026-12-07-spec-lifecycle-team-collaboration/2026-12-07-spec-lifecycle-team-collaboration-spec.md) 起草，待正式澄清与评审）

## 目标与立项依据

Wave 0 与 Wave 1 已打通单本机双入口（独立 Electron 桌面 + DSH 插件 `0.1.35`）的 Bot 工程交付、无损冻结 `.patch`、受控 Seatbelt 验证及 GitLab/GitHub 双平台 CI 凭证核验。与此同时，[《Spec 生命周期团队协作》](../2026-12-07-spec-lifecycle-team-collaboration/2026-12-07-spec-lifecycle-team-collaboration-spec.md) 已确立无主工单的团队共享 Spec 轮次、按项目授权与逐项签收规则。

Wave 2 的目标是打通两条主线的交汇断点：**让本机 Bot（含 DSH 插件与 Electron 桌面端）在遵守团队工程边界的前提下，承接并交付团队共享 Spec 轮次中的子任务，将无损冻结候选摘要/补丁、原生 Seatbelt 验证凭证、CI 核验结果及只读核对报告直接上送共享团队轮次**，同时严格守住多角色签收权与架构兼容红线。

## 初步范围与角色/权限分界（已确认 Q8 原则）

| 场景 | Bot / DSH 插件职责 | Electron 桌面 / 浏览器职责 | CLI 职责 |
| --- | --- | --- | --- |
| **个人本机单人 Bot 交付** | 继续保持与 Electron **同权**，可直接执行冻结、凭证关联与人工验收回执 | 同权办理（新建、自驱 Mandate、冻结、验收、导出 `.patch`） | 只读查询与无损 `.patch` 取件 |
| **启用团队共享轮次的项目 / Spec（Q8 已确立）** | **仅产出候选并上报事实**：在授权成员本机创建候选工作区、运行受控/手工轮次、冻结无损候选并将证据摘要/凭证上送至团队共享轮次；**不提供直接团队签收/退回结案入口** | 在「规格详情 → 团队生命周期」执行开轮、冲突裁决、**逐条 AC 团队签收/退回**与轮次结案 | 只读查询团队轮次、离线待提交队列重连上送与取件 |

## 候选功能方向（待澄清与细化）

1. **FR-01 · 团队共享轮次绑定与防重开**：Bot 发起 Spec 工程交付前检查该 Spec 是否存在在办团队轮次；存在则将执行产出的证据目标自动关联至该团队轮次及目标版本（`targetVersion`），按团队授权拒绝未获准成员的交付上送。
2. **FR-02 · 无损冻结候选与 `.patch` 跨团队复核**：将 Wave 0/1 建立的 `losslessTreeOid`、文件清单与可重放 `.patch` 接入团队共享证据契约，使团队验收人在 Electron / 浏览器逐条核对 AC 时能比对精确的基线、候选树与文件变更，不依赖执行者本机私有 worktree 路径。
3. **FR-03 · 受控验证凭证与 CI 核验证据回流团队轮次**：支持将 Seatbelt 原生验证摘要、GitLab CI / GitHub Actions 核验 `ciResult`（含唯一 `runUrl` / `treeOid` 验证）结构化上报至团队共享轮次对应 AC 条目。
4. **FR-04 · 离线待提交证据队列与 DSH 办理收敛**：若团队共享端短暂离线或成员在本机断网完成 Bot 冻结，复用团队离线待提交报告边界保留待上送队列，恢复在线并核对 `specDigest` / 团队轮次版本未漂移后再提交；在 DSH 插件内对启用团队共享轮次的 Spec 展示明确指引（「已由 Bot 产出候选与凭证并提交团队轮次，请至 Electron 桌面或浏览器执行团队签收」）。
5. **FR-05 · `workbench-node` Rust 侧车彻底退役与 SQLite WAL 前置衔接**：在 `0.1.35+` 双端稳态及团队桥接落地前，保持 `delete` 模式兼容；同步推进 [《Node 服务底层架构演进》](../2026-12-07-workbench-node-architecture-foundation/2026-12-07-workbench-node-architecture-foundation-spec.md) 剩余 Rust 接口迁入与后续独立 PR 退役旧 Rust 工作台入口。

## 下一步

待在后续专项澄清中敲定上述 `questions` 中的 3 项团队共享材料范围、单工程并行与离线报告上送细节后，补充完整 `AC-01～AC-xx` 验收表并提交正式审查。
