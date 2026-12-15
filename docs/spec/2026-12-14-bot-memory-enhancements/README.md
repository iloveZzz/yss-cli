# YSS Bot 记忆增强四期

[原有 MEM3 业务规格](../2026-12-14-bot-claude-mem-search/2026-12-14-bot-claude-mem-search-spec.md)　·　[离线交互演练](../../../prototypes/2026-12-14-bot-memory-enhancements/dist/index.html)

| 阶段 | 用户可以完成的工作 | 交互 |
|---|---|---|
| [MEM3.1 检索可靠性与本机资源](../2026-12-14-bot-memory-reliability/2026-12-14-bot-memory-reliability-spec.md) | 在原检索页核验可见范围、区分主要结果和线索，支持增量同步、休眠与异常回退。 | [说明](../2026-12-14-bot-memory-reliability/2026-12-14-bot-memory-reliability-interaction.md) · [原型](../../../prototypes/2026-12-14-bot-memory-enhancements/dist/index.html#mem31) |
| [MEM4 最新结论与决策追溯](../2026-12-14-bot-memory-evolution/2026-12-14-bot-memory-evolution-spec.md) | 通过明确替代和已确认旧称找到现行结论，显示有依据的变更记录并阻断冲突版本。 | [说明](../2026-12-14-bot-memory-evolution/2026-12-14-bot-memory-evolution-interaction.md) · [原型](../../../prototypes/2026-12-14-bot-memory-enhancements/dist/index.html#mem4) |
| [MEM5 已验证工作经验复用](../2026-12-14-bot-memory-experience/2026-12-14-bot-memory-experience-spec.md) | 在工程共享事实中提炼、补证和审核经验，核对环境与版本后按需提供给同工程 Bot。 | [说明](../2026-12-14-bot-memory-experience/2026-12-14-bot-memory-experience-interaction.md) · [原型](../../../prototypes/2026-12-14-bot-memory-enhancements/dist/index.html#mem5) |
| [MEM6 本机记忆治理与效果分析](../2026-12-14-bot-memory-governance/2026-12-14-bot-memory-governance-spec.md) | 在治理与协同工具中按当前工程和助手查看健康度、检索效果与索引运行信息。 | [说明](../2026-12-14-bot-memory-governance/2026-12-14-bot-memory-governance-interaction.md) · [原型](../../../prototypes/2026-12-14-bot-memory-enhancements/dist/index.html#mem6) |

四期采用累积版本。当前工程的 YSS 记录、人工确认、权限及生命周期始终优先。只有单工程内的有效共享事实与有权的工程私用记忆可进入本机增强。原始对话、工具输出、通用偏好与未经确认的经验不纳入。普通单聊按当前助手核验，频道只增强共享事实。全部工程保留原搜索。交付、委派、事项、移动端等不扩大增强范围。

四期交互样例只在页面内运行，模拟数据不会写入工作台。实际业务入口和异常处理见各期说明。

## MEM6 增量

[MEM6.1 记忆检索纠错与 Bot 召回](../2026-12-14-bot-memory-relevance/2026-12-14-bot-memory-relevance-spec.md)　·　[交互说明](../2026-12-14-bot-memory-relevance/2026-12-14-bot-memory-relevance-interaction.md)　·　[独立离线原型](../../../prototypes/2026-12-14-bot-memory-enhancements/mem61/dist/index.html)

手动检索将可作答的主要结果和供核对的线索分组。Bot 只取适用的主要结果。查询、选入与引用分别统计，保留以上四期原型供对照。

## 中文检索增量

[MEM6.1 检索纠错](../2026-12-14-bot-memory-relevance/2026-12-14-bot-memory-relevance-spec.md) · [MEM6.2 中文记忆理解与检索可靠性](../2026-12-14-bot-memory-chinese/2026-12-14-bot-memory-chinese-spec.md) · [交互说明](../2026-12-14-bot-memory-chinese/2026-12-14-bot-memory-chinese-interaction.md) · [离线原型](../../../prototypes/2026-12-14-bot-memory-enhancements/mem62/dist/index.html)
