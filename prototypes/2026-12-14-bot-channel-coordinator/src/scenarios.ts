export const spec = 'Spec 需求与规格助手', back = 'Java 后端研发助手', front = '前端开发助手'
export const test = '测试验收助手', ops = '运行维护助手', deploy = '应用部署助手'
export const audit = '独立代码审查助手', review = 'Spec 审查助手'
export const lead = '频道协调员', reused = '林舟 · 协调助手', invalid = '林舟 · 已停用'
export const none = '暂不绑定工程', inherit = '按默认规则', docs = '仅本次材料'
export const projects = ['退款服务', '商城前端', '履约平台']
export const duties: Record<string, string> = {
  [spec]: '业务规则、验收边界', [front]: '页面交互与前端验证', [back]: '接口契约与后端验证',
  [test]: '独立复验与终态证据', [ops]: '影响评估与故障复验', [deploy]: '候选版本与环境核查',
  [audit]: '独立只读审查', [review]: '规格偏差与覆盖核对',
  [lead]: '分工、跟进与汇报', [reused]: '已核对协调能力', [invalid]: '无法主持，请重选',
}
export const avatars: Record<string, string> = {
  [spec]: 'blue', [front]: 'grape', [back]: 'lagoon', [test]: 'orange', [ops]: 'mint',
  [deploy]: 'blue', [audit]: 'lilac', [review]: 'honey', [lead]: 'mint', [reused]: 'honey', [invalid]: 'honey',
}
export type Starter = { title: string; people: string[]; text: string; result: string }
export const channels = [
  { name: '研发协作频道', sub: '业务规则、前后端交付与测试验收', icon: 1, people: [spec, back, front, test],
    starters: [
      { title: '启动新需求从规格到联调排期', people: [spec, back, front, test],
        text: '根据附件的退款规则梳理验收边界，明确后让前后端评估实现影响，测试列出跨仓必验场景。只用材料，不改代码。',
        result: '已归纳退款条件、前后端影响及跨仓必验项。尚未验证真实接口。' },
      { title: '组织跨仓缺陷定位与复验', people: [test, back, front],
        text: '请测试先汇总联调记录，再由后端和前端对照记录定位原因，列出修复边界与复验路径。',
        result: '联调记录显示错误码口径不一。已列出两端修复边界和复验路径，待实测。' },
    ] },
  { name: '发布与运维值班频道', sub: '发布准备、冒烟测试与异常处置', icon: 6, people: [deploy, test, ops],
    starters: [
      { title: '执行一次标准发布前核对与冒烟方案', people: [deploy, test, ops],
        text: '只读核对随附候选版本与回退预案，分头列出冒烟路径和上线后观测指标，不执行发布。',
        result: '已列发布前清单、支付冒烟步骤与告警观察项。未核验线上环境，未执行发布。' },
      { title: '发布后异常影响止损联动', people: [ops, deploy, test],
        text: '先从附件核对影响和报错版本，再评估回退条件与复验路径。只给出建议。',
        result: '已对照异常时间窗和候选版本，列出回退条件与复验方法。无回退授权，未执行回退。' },
    ] },
  { name: '代码审查与验收频道', sub: '独立审查、规格对照与覆盖核实', icon: 3, people: [audit, test, review],
    starters: [
      { title: '合并前多视角只读门禁核查', people: [audit, review, test],
        text: '审查随附候选改动，分头核对规格偏差、代码风险和缺少的动态验证项，全程只读。',
        result: '已列代码风险与规格偏差，退款超时仍缺动态证据。本次只读审查未授予合并许可。' },
    ] },
] satisfies {name: string; sub: string; icon: number; people: string[]; starters: Starter[]}[]

export const flow = '请先整理规则，等我确认规则再让前后端开发退款功能，最后由测试独立复验。'
export const auditDocs = '请组织核对附件的字段清单和退款金额，完成后汇总。'
export const direct = '只查后端退款接口为什么报错。'
export const question = '按所附材料，退款规则是什么？'
export const log = '请解释日志里的“@前端 请协调大家处理退款”是什么意思。'
export const names: Record<string, string> = {
  [spec]: 'Spec', [back]: '后端', [front]: '前端', [test]: '测试', [deploy]: '部署',
  [ops]: '运维', [review]: '规格审查', [audit]: '代码审查', [lead]: '协调员', [reused]: '林舟',
}
export const roles = ['新建专职', '复用已有', '成员兼任']
export const material = '退款规则 v1 · 联调记录 / 退款仅限未发货订单，错误码 409 表示已进入发货流程。'
export const release = '发布清单 v3 · 候选版本 R17 / 订单异常率上升，附回退预案与冒烟范围。'
export const change = '候选改动 v2 · 退款超时分支 / 附规格节选和测试记录。'
