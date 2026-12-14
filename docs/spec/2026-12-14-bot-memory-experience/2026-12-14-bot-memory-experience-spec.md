# MEM5　已验证工作经验复用

<!-- yss-spec
{
  "schemaVersion": 1,
  "scope": "在工程共享事实中提炼、补证和审核经验，核对环境与版本后按需提供给同工程 Bot。",
  "contentStatus": "ready",
  "resources": [
    {
      "kind": "interaction",
      "label": "已验证工作经验复用交互说明",
      "targetType": "local",
      "target": "docs/spec/2026-12-14-bot-memory-experience/2026-12-14-bot-memory-experience-interaction.md"
    },
    {
      "kind": "prototype",
      "label": "四期交互原型 · 已验证工作经验复用",
      "targetType": "local",
      "target": "prototypes/2026-12-14-bot-memory-enhancements/dist/index.html"
    }
  ],
  "questions": []
}
-->

2026 年 12 月 14 日　·　[上期范围](../2026-12-14-bot-memory-evolution/2026-12-14-bot-memory-evolution-spec.md)　·　[操作说明](2026-12-14-bot-memory-experience-interaction.md)　·　[打开本期演练](../../../prototypes/2026-12-14-bot-memory-enhancements/dist/index.html#mem5)

在工程共享事实中提炼、补证和审核经验，核对环境与版本后按需提供给同工程 Bot。 继承 [MEM3 的权限边界及 AC-01～AC-12](../2026-12-14-bot-claude-mem-search/2026-12-14-bot-claude-mem-search-spec.md#验收场景)。YSS 保存原件和人工决定。Claude-Mem 只在 macOS Apple 芯片桌面端对所选工程内的已确认资料进行本机检索。停用时立即停止读写并核实清理，保留原件。

## FR-01　从真实工作提议

沿用 /learn、验收后提炼和结案候选，也可在项目事实主动提出工作经验。只在明确提炼时生成候选。拒绝后沿用原抑重规则。候选或普通说明不能冒充已验证经验。

## FR-02　逐项审核

标题、现象、适用条件、解法与结果都必填。原因未证实时标注待核实，有限制时补充不适用条件。验证方式选择本工程最新通过记录或人工补充依据。不得附带会话原文、凭据和原始工具日志。审核后成为非驻留的共享事实。

## FR-03　按条件复用

普通单聊和频道均按工程核对条件。条件以逗号分隔，要求各项均符合且未命中排除条件。条件不清或冲突时不得直接给出可套用的解法，应提示核对。权限和批准结果不随经验转移。版本、修订、冲突与撤回继承上一期规则。

## 验收场景

- **AC-01**　两次失败一次成功时，只确认有依据的成功方案。无证据、跨工程验收或直接绕过候选确认均不得通过。
- **AC-02**　同工程两名助手可在满足条件时按需检索，版本不同、条件缺失、命中排除项或工程不同均不直接套用。
- **AC-03**　已确认经验可在工作经验筛选中查看验证依据，修订或归档后旧详情、引用和副本失效。

## 异常处理

停止复用不确定的方案，归档或提交替代核对。保留原任务和人工验证事实，不恢复旧授权。
