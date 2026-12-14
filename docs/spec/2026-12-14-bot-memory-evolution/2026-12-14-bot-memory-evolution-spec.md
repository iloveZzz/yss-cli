# MEM4　最新结论与决策追溯

<!-- yss-spec
{
  "schemaVersion": 1,
  "scope": "通过明确替代和已确认旧称找到现行结论，显示有依据的变更记录并阻断冲突版本。",
  "contentStatus": "ready",
  "resources": [
    {
      "kind": "interaction",
      "label": "最新结论与决策追溯交互说明",
      "targetType": "local",
      "target": "docs/spec/2026-12-14-bot-memory-evolution/2026-12-14-bot-memory-evolution-interaction.md"
    },
    {
      "kind": "prototype",
      "label": "四期交互原型 · 最新结论与决策追溯",
      "targetType": "local",
      "target": "prototypes/2026-12-14-bot-memory-enhancements/dist/index.html"
    }
  ],
  "questions": []
}
-->

2026 年 12 月 14 日　·　[上期范围](../2026-12-14-bot-memory-reliability/2026-12-14-bot-memory-reliability-spec.md)　·　[操作说明](2026-12-14-bot-memory-evolution-interaction.md)　·　[打开本期演练](../../../prototypes/2026-12-14-bot-memory-enhancements/dist/index.html#mem4)

通过明确替代和已确认旧称找到现行结论，显示有依据的变更记录并阻断冲突版本。 继承 [MEM3 的权限边界及 AC-01～AC-12](../2026-12-14-bot-claude-mem-search/2026-12-14-bot-claude-mem-search-spec.md#验收场景)。YSS 保存原件和人工决定。Claude-Mem 只在 macOS Apple 芯片桌面端对所选工程内的已确认资料进行本机检索。停用时立即停止读写并核实清理，保留原件。

## FR-01　区分修订与替代

普通修改保持原件身份并推进版本。替代提案须指定同一工程内的现行目标、替代理由和可检索的旧称。禁止自指、循环、跨域、锁定或失效目标。不得仅凭相似度连结两项。

## FR-02　待核对期间暂停

提交替代后旧项标为冲突待核对，新项保持待审。二者都不能作为结论使用。人工驳回后按原范围和有效期复核旧项。确认后旧项退出可用范围，新项成为现行结论。

## FR-03　控制历史可见性

按同工程、同助手和相互对应的前后关系显示可核验的时间、版本、来源类别与变更原因。查询经人工确认的旧称只返回新版。历史缺口应明确提示。敏感撤回清除别名、关联来源及可恢复旧资料的入口，不把旧正文发送给语义服务。

## 验收场景

- **AC-01**　搜索旧称 CSV 只返回当前 XLSX。来源显示两个可核验节点，旧正文不进入增强。
- **AC-02**　提议期间两版不返回。驳回恢复符合条件的原件。无权限或跨工程请求不得展开。
- **AC-03**　敏感撤回后用旧称、原引用和旧版本回执不能取回原文。缺少记录时不推断变更。

## 异常处理

发现关系无法核实时暂停使用，保留冲突提案交由人工核对。回退界面不得让已撤回、已替代的结论重新生效。
