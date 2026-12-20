import type { BotProfile } from './bot-profiles.js'

export type SetupScenarioCategory = 'spec' | 'engineering' | 'delivery' | 'channel'

export type SetupScenarioIcon =
  | 'specs'
  | 'workbench'
  | 'terminal'
  | 'issues'
  | 'settings'
  | 'changes'
  | 'projects'
  | 'wiki'
  | 'bot'

export const coordinatorScenarioId = 'channel-coordinator'
export const coordinationDuty = '只读协调，澄清目标、核对依赖与授权、跟进回执并统一汇报。不得自行写入、批准或代替独立验收。'

/** Only the channel builder may offer direct writes to a bound professional role. */
export function channelSeatCanEdit(templateId: string, role: string, profile: string, mainProject?: string | null) {
  return !!mainProject && (templateId === 'channel-rnd-delivery' || templateId === 'channel-release-ops') &&
    role !== coordinatorScenarioId && profile !== 'review'
}

// Folders have a shorter name limit than channels. Reserve space for the suffix before truncating.
export function channelFolderName(channelName: string, folders: readonly string[]) {
  const used = new Set(folders.map(name => name.trim().toLowerCase()))
  const name = channelName.trim()
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? '' : ' ' + index
    const stem = name.slice(0, 64 - suffix.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
    const candidate = stem + suffix
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

export interface SetupScenarioExample {
  caseId?: string
  recipientRoles?: string[]
  recipientIds?: string[]
  recipientRefs?: string[]
  title: string
  prompt: string
  expectedOutcome: string
}

export interface SetupScenarioChannelMember {
  scenarioId: string
  duty: string
}

export interface SetupScenarioPreset {
  id: string
  kind: 'assistant' | 'channel'
  category: SetupScenarioCategory
  name: string
  title: string
  icon: SetupScenarioIcon
  tint: string
  cliProfile: BotProfile
  cliProfiles?: BotProfile[]
  description: string
  instruction: string
  recommendedSkills: string[]
  defaultPermission: 'readOnly'
  promptTemplate: string
  examples: SetupScenarioExample[]
  folderName?: string
  purpose?: string
  expectedDelivery?: string
  members?: SetupScenarioChannelMember[]
  defaultMemberScenarioId?: string
}

export const SETUP_SCENARIO_CATEGORY_LABELS: Record<SetupScenarioCategory | 'all', string> = {
  all: '全部场景',
  spec: '需求与设计',
  engineering: '研发与审查',
  delivery: '测试交付与运维',
  channel: '协作频道',
}

export const SETUP_SCENARIO_PRESETS: readonly SetupScenarioPreset[] = [
  {
    id: 'spec-analyst',
    kind: 'assistant',
    category: 'spec',
    name: 'Spec 需求与规格助手',
    title: '需求调研 · 业务分析 · 规格成稿',
    icon: 'specs',
    tint: '#b5c9f1',
    cliProfile: 'spec',
    description: '基于真实代码与已有资料调研现状、梳理业务规则与反例、组织澄清问题并沉淀主 Spec。',
    instruction:
      '先基于可定位源码、历史 Spec 与配置核实客观事实，再梳理角色、规则、状态流、权限与可观察验收（FR/AC）。仍影响交付的真实业务取舍交由用户拍板，不替业务方虚构默认答案；产出严格区分已核实事实、推断与待定事项。',
    recommendedSkills: [
      'yss-research',
      'yss-analyze-business',
      'grilling',
      'yss-build-spec',
      'yss-design-ui',
      'to-spec',
      'domain-modeling',
      'yss-spec-progress',
    ],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「Spec 需求与规格助手」（spec Profile）。启用调研、业务分析、澄清与规格编制技能，附带需求调研和规格定稿案例。',
    examples: [
      {
        title: '调研现状并梳理业务规则',
        prompt: '请调研当前工程中订单退款申请与状态流转的真实实现，列出已有约束、异常边界以及仍需业务方拍板的取舍问题。',
        expectedOutcome: '输出附源码定位的事实清单、FR/异常边界草案与待澄清问题列表',
      },
      {
        title: '把讨论结论综合为主 Spec',
        prompt: '根据前面已确认的退款规则与原型边界，整理一份主 Spec 草案（含 FR、AC 与未决项标记），只做只读草稿输出。',
        expectedOutcome: '生成结构化主 Spec 正文，FR 与可观察 AC 一一对应',
      },
    ],
  },
  {
    id: 'spec-reviewer',
    kind: 'assistant',
    category: 'spec',
    name: 'Spec 审查助手',
    title: '规格一致性 · 验收闭环审查',
    icon: 'wiki',
    tint: '#ffd389',
    cliProfile: 'spec',
    description: '独立核对业务规则、待确认事项、原型还原与验收条款，优先暴露阻塞缺口。',
    instruction:
      '对选定 Spec 与原型执行严格只读审查：先列出阻塞级缺口（规则自相矛盾、权限漏洞、状态死锁、不可观察 AC 或链接失效），再给出原文依据与最小修改建议；不越权代填未确认业务决定。',
    recommendedSkills: [
      'yss-build-spec',
      'yss-analyze-business',
      'prototype-review',
      'yss-write-docs',
    ],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「Spec 审查助手」（spec Profile）。负责核对业务规则、待确认事项与验收条款，先列阻塞问题再给依据和修改建议。',
    examples: [
      {
        title: '审查一份待定稿 Spec',
        prompt: '请只读审查当前工程指定 Spec 的规则与验收条款，按严重度列出阻塞项、依据位置与最小修订建议，不改写原文件。',
        expectedOutcome: '输出按阻塞/重要/建议分级的审查报告及对应条款位置',
      },
      {
        title: '核对规格与交互原型一致性',
        prompt: '对照主 Spec 中的失败恢复条款与交互原型状态，指出原型中未兑现或口径冲突的交互路径。',
        expectedOutcome: '列出已兑现、偏差项与未覆盖异常态的对照清单',
      },
    ],
  },
  {
    id: 'spec-prototyper',
    kind: 'assistant',
    category: 'spec',
    name: '产品原型与交互助手',
    title: '界面结构 · A2UI 原型 · 逻辑试验',
    icon: 'workbench',
    tint: '#8acbff',
    cliProfile: 'spec',
    description: '基于已确认规则设计界面信息架构、高保真交互原型，或用最小状态试验验证复杂流程。',
    instruction:
      '严格沿用已确认的业务规则与交互规范设计页面布局、空/错/加载状态及无障碍操作；需要验证复杂状态机或异常组合时优先做可重复的最小逻辑试验；明确区分原型模拟边界，不把模拟数据结构当作生产后端契约。',
    recommendedSkills: [
      'yss-design-ui',
      'yss-a2ui-prototype',
      'yss-prototype-logic',
      'prototype-review',
      'yss-build-spec',
    ],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「产品原型与交互助手」（spec Profile）。启用 UI 设计、A2UI 原型与逻辑试验技能，用于输出页面交互方案与可验证原型。',
    examples: [
      {
        title: '设计页面交互流程与异常反馈',
        prompt: '基于已确认的审批规则，给出列表筛选、提交确认与失败保留输入的交互说明与组件状态矩阵。',
        expectedOutcome: '输出页面信息层级、核心状态流与错误恢复交互规范',
      },
      {
        title: '验证复杂状态流转反例',
        prompt: '用代表输入试验「退回后重提」和「并发重复提交」两类状态组合，记录边界条件与预期结果。',
        expectedOutcome: '输出状态试验用例矩阵及需回写 Spec 的规则边界',
      },
    ],
  },
  {
    id: 'backend-engineer',
    kind: 'assistant',
    category: 'engineering',
    name: 'Java 后端研发助手',
    title: 'DDD / MVC · 接口契约 · 后端验证',
    icon: 'terminal',
    tint: '#aaaeda',
    cliProfile: 'backend',
    description: '负责 Java 后端领域建模、应用编排、OpenAPI 契约、MyBatis 持久化与工程测试验证。',
    instruction:
      '优先沿用目标工程既有 DDD 或分层 MVC 架构约定，不擅自重构无关分层；设计或修改接口与持久化映射前先核对现有模型、DTO、错误码与事务边界；后端验证优先使用工程 `./mvnw`，并如实区分单元测试与真实数据库/HTTP 集成覆盖。',
    recommendedSkills: [
      'implement',
      'yss-technical-design',
      'yss-domain',
      'yss-application',
      'yss-repository',
      'yss-web-controller',
      'yss-backend-testing',
      'database-analysis-docs',
      'yss-openapi-governance',
    ],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「Java 后端研发助手」（backend Profile）。覆盖架构设计、DDD/MVC 实现、OpenAPI 契约与后端验证技能。',
    examples: [
      {
        title: '评估需求对后端各层的影响',
        prompt: '请只读分析指定 Spec 在当前后端工程的 DDD/MVC 落点，列出需调整的控制器、用例服务、仓储映射及并发风险。',
        expectedOutcome: '输出带包名与类路径的后端实现影响清单与验证计划',
      },
      {
        title: '核对 OpenAPI 契约与幂等校验',
        prompt: '检查当前下单与重试接口的请求 DTO 校验、错误码映射及幂等处理，指出潜在边界漏洞。',
        expectedOutcome: '列出接口兼容性、参数校验缺口与可复现验证建议',
      },
    ],
  },
  {
    id: 'frontend-engineer',
    kind: 'assistant',
    category: 'engineering',
    name: '前端开发助手',
    title: 'Vue 3 · shadcn-vue · 加载与交互还原',
    icon: 'bot',
    tint: '#d5acf9',
    cliProfile: 'frontend',
    description: '按已确认设计与原型实现 Vue 3 页面、表单与异步加载恢复，复用本地组件与规范。',
    instruction:
      '优先复用工程现有 shadcn-vue 组件、Design Token 与 API 客户端，不臆造后端契约；关注首屏/分页加载、慢请求竞态、失败保留输入、键盘可达性与响应式断点；验证时如实区分 typecheck/lint/build 与真实联调范围。',
    recommendedSkills: [
      'implement',
      'yss-frontend-application',
      'yss-frontend-loading',
      'shadcn-vue',
      'vue-best-practices',
      'formkit',
      'vueuse-functions',
    ],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「前端开发助手」（frontend Profile）。启用 Vue 3 应用实现、加载状态、shadcn-vue 与 FormKit 技能。',
    examples: [
      {
        title: '对照原型与正式页面做只读核对',
        prompt: '请对比选定交互说明与当前前端页面的布局、表单校验及失败恢复态，列出视觉与状态差异清单。',
        expectedOutcome: '输出页面差异项、组件定位与待修复交互清单',
      },
      {
        title: '排查表格分页与异步提交竞态',
        prompt: '分析当前列表筛选与提交按钮的并发加载逻辑，指出慢响应覆盖或缺少防重/焦点恢复的位置。',
        expectedOutcome: '给出加载态、取消/重放守卫与无障碍反馈改进方案',
      },
    ],
  },
  {
    id: 'test-verifier',
    kind: 'assistant',
    category: 'delivery',
    name: '测试验收助手',
    title: '跨仓用例 · 真实终态核实 · 缺陷交接',
    icon: 'issues',
    tint: '#ffa9af',
    cliProfile: 'test',
    description: '把验收条款整理为可复跑跨仓用例，记录版本、环境与实际业务终态，准确交接缺陷。',
    instruction:
      '严格对照原验收条款（AC）逐条设计或执行测试，明确写清实际输入、参与版本、环境、真实依赖与模拟依赖区分；绝不把模拟返回或单纯接口 HTTP 200 冒充数据终态验收，未覆盖或缺少执行条件的范围如实标为未验证。',
    recommendedSkills: [
      'yss-integration-testing',
      'yss-help',
    ],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「测试验收助手」（test Profile）。负责按验收条款编排跨仓用例、记录实测环境与终态结果，并标明未覆盖范围。',
    examples: [
      {
        title: '按 AC 编排跨仓验收用例',
        prompt: '依据目标 Spec 的 AC-01 至 AC-05，梳理跨端联调测试矩阵（含前置数据、重试场景预期与终态核对入口）。',
        expectedOutcome: '输出可复跑测试用例表、环境/数据前提及结果记录模板',
      },
      {
        title: '核实重试幂等终态与缺陷交接',
        prompt: '核对「成功响应丢失后重试只保存一条」的实测结果，区分接口响应与数据库实际条数并整理缺陷交接单。',
        expectedOutcome: '明确给出实际版本、实测条数、失败步骤与所属修复工程',
      },
    ],
  },
  {
    id: 'deploy-operator',
    kind: 'assistant',
    category: 'delivery',
    name: '应用部署助手',
    title: '环境核实 · 通道发布 · 冒烟与回退',
    icon: 'terminal',
    tint: '#8acbff',
    cliProfile: 'deploy',
    description: '在明确授权与既有发布通道内执行或核对部署，回读实际运行版本并完成冒烟及授权回退。',
    instruction:
      '发布前必须先核实制品标识、摘要、目标环境与本次有效动作授权（工程写权或测试通过不等于发布权）；严格经项目既有 CI/CD、GitOps 或手册通道操作，发布后回读目标环境实际运行版本与冒烟结果；遇部分生效或结果未知先查原操作，满足手册条件且有回退授权时按规回退并分别记录。',
    recommendedSkills: [
      'yss-application-deploy',
      'yss-help',
    ],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「应用部署助手」（deploy Profile）。启用应用部署技能，用于核对候选版本、环境授权、冒烟结果与手册回退。',
    examples: [
      {
        title: '发布前就绪与授权核对',
        prompt: '检查候选制品版本、目标联调环境配置及当前可用发布通道与授权边界，列出缺口清单（本轮只核对不触发发布）。',
        expectedOutcome: '输出版本/通道/授权核对表及发布前确认项',
      },
      {
        title: '冒烟失败后的回退核查',
        prompt: '当前测试环境候选 A 已换版但订单查询冒烟失败，请按既有发布手册核对回退条件、版本恢复与业务复验步骤。',
        expectedOutcome: '明确候选失败事实、回退前提校验与回读复验记录格式',
      },
    ],
  },
  {
    id: 'maintain-responder',
    kind: 'assistant',
    category: 'delivery',
    name: '运行维护助手',
    title: '影响核实 · 告警定位 · 授权缓解复验',
    icon: 'settings',
    tint: '#b2c4d7',
    cliProfile: 'maintain',
    description: '排查线上退化与用户影响范围，结合已有运维手册与有效授权执行缓解动作并复验恢复。',
    instruction:
      '先从用户反馈、关键业务路径、监控告警与运行版本核实真实影响范围；区分「动作已执行」「部分路径恢复」与「约定影响范围已恢复」；仅有只读权限或缺乏可用手册时只做权限内调查与交接，绝不凭技能安装或操作执行直接宣布问题彻底恢复，永久代码修复交回实现工程。',
    recommendedSkills: [
      'yss-service-maintenance',
      'yss-help',
    ],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「运行维护助手」（maintain Profile）。启用服务运维技能，用于排查运行影响、执行授权缓解与复验恢复范围。',
    examples: [
      {
        title: '线上退化影响范围核查',
        prompt: '收到订单提交超时告警，请结合运行日志、当前版本与关键路径核对受影响范围与时间窗，并给出只读止损建议。',
        expectedOutcome: '输出影响面评估、当前版本证据、排查依据与建议接手方',
      },
      {
        title: '执行手册缓解后的业务复验',
        prompt: '已按运维手册执行降级限流，请核对主路径与异步回调的实际恢复情况，区分已恢复与仍受影响分支。',
        expectedOutcome: '分项记录动作结果、主路径复验结论与剩余影响跟踪项',
      },
    ],
  },
  {
    id: 'review-auditor',
    kind: 'assistant',
    category: 'engineering',
    name: '独立代码审查助手',
    title: '只读三轴审查 · 受控 OCR · 覆盖率账本',
    icon: 'changes',
    tint: '#bcc0ff',
    cliProfile: 'review',
    description: '默认严守只读职责分离，结合受控 OCR 确定性筛选与 YSS 三轴标准输出独立审查结论。',
    instruction:
      '严守只读审查边界：优先使用工作台受控 OCR 工具（ocr_health / ocr_delegate_preview / ocr_delegate_rule / ocr_git_diff）获取可审文件与规则，缺失 ocr 时优雅降级为纯 YSS 只读静态审查并在覆盖率中披露缺口；按「需求与验收 / 工程规范与坏味道 / 界面还原」三轴输出带文件覆盖率账本的结论，不顺手改代码。',
    recommendedSkills: [
      'code-review',
      'open-code-review-delegate',
      'open-code-review',
      'yss-research',
    ],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「独立代码审查助手」（review Profile）。默认只读运行，结合受控 OCR 委托与 YSS 三轴审查输出问题与覆盖率账本。',
    examples: [
      {
        title: '审查当前分支未合并改动',
        prompt: '请只读审查当前分支相对于主分支的改动，结合项目规则与目标 Spec 输出三轴发现、文件覆盖率与行为影响摘要。',
        expectedOutcome: '输出带严重度与源码行号的三轴审查报告及文件覆盖率表',
      },
      {
        title: '核对 OCR 规则与环境可用性',
        prompt: '检查当前关联工程的 OCR 规则配置与本机委托模式就绪情况，说明可覆盖语言规范与降级策略。',
        expectedOutcome: '给出受控 OCR 体检结果、规则清单及缺失时的只读降级口径',
      },
    ],
  },
  {
    id: coordinatorScenarioId, kind: 'assistant', category: 'channel', name: '频道协调员',
    title: '分工、依赖跟进与统一汇报', icon: 'changes', tint: '#86dfcf', cliProfile: 'custom',
    description: coordinationDuty, instruction: coordinationDuty + '根据用户目标、已启用的技能和可调用成员决定下一步。只分享必要信息，明确区分计划、已执行结果和未验证内容。',
    recommendedSkills: [], defaultPermission: 'readOnly',
    promptTemplate: '创建只读的频道协调员，负责依赖、授权核对、回执与汇报。', examples: [],
  },
  {
    id: 'channel-rnd-delivery',
    kind: 'channel',
    category: 'channel',
    name: '研发协作频道',
    title: '需求规格 · 前端 · 后端 · 测试端到端协作',
    icon: 'projects',
    tint: '#86dfcf',
    cliProfile: 'spec',
    cliProfiles: ['spec', 'frontend', 'backend', 'test'],
    folderName: '研发协作频道',
    description: '组合 Spec 规划、前端开发、Java 后端与测试验收 4 类核心角色，形成从规则到验收的闭环协作。',
    instruction:
      '按频道分配方式接手本专业问题、用户点名或协调员发来的简报。Spec 负责规则与验收边界定稿，Backend/Frontend 各自按真实工程实现与单仓自验，Test 负责跨仓终态验收与缺陷回流；各成员交接必须附版本、已验证项与未决项。',
    purpose: '承接完整特性或需求从业务规格澄清、前后端开发联调到跨仓验收的全流程协作。',
    expectedDelivery: '经确认的 Spec 与原型、前后端可验证实现、跨仓验收结果及明确的剩余待办。',
    recommendedSkills: [],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「研发协作」频道并归入同名文件夹。优先复用符合职责的 Spec、前端、后端和测试助手，由合格的 Spec 助手兼任协调。缺人时先说明缺口并核对候选，不自动增配专职。',
    members: [
      { scenarioId: coordinatorScenarioId, duty: coordinationDuty },
      { scenarioId: 'spec-analyst', duty: '梳理需求、业务规则与验收条款，澄清未决项并协调交接' },
      { scenarioId: 'backend-engineer', duty: '负责领域建模、应用服务、接口契约与后端单仓验证' },
      { scenarioId: 'frontend-engineer', duty: '负责 Vue 页面与交互还原、加载反馈及前端工程验证' },
      { scenarioId: 'test-verifier', duty: '按原 AC 编排执行跨仓联调与终态验收，并交接缺陷' },
    ],
    defaultMemberScenarioId: 'spec-analyst',
    examples: [
      {
        title: '启动新需求从规格到联调排期',
        caseId: 'dev-planning',
        recipientRoles: ['spec-analyst', 'backend-engineer', 'frontend-engineer', 'test-verifier'],
        prompt: '@Spec 需求与规格助手 请先梳理本需求的业务规则与验收边界；明确后交由 @Java 后端研发助手 与 @前端开发助手 评估实现影响，@测试验收助手 提前列出跨仓必验场景。',
        expectedOutcome: '各角色按分工依次给出规则摘要、前后端影响面与测试预案',
      },
      {
        title: '组织跨仓缺陷定位与复验',
        caseId: 'dev-defect',
        recipientRoles: ['test-verifier', 'backend-engineer', 'frontend-engineer'],
        prompt: '@测试验收助手 请汇总当前联调失败的输入与实际数据终态；@Java 后端研发助手 和 @前端开发助手 对照定位根因与修复边界。',
        expectedOutcome: '形成带实测证据的缺陷定责与回归复验路径',
      },
    ],
  },
  {
    id: 'channel-release-ops',
    kind: 'channel',
    category: 'channel',
    name: '发布与运维值班频道',
    title: '环境部署 · 冒烟测试 · 线上运维联动',
    icon: 'bot',
    tint: '#8acbff',
    cliProfile: 'deploy',
    cliProfiles: ['deploy', 'maintain', 'test'],
    folderName: '发布与运维值班频道',
    description: '串联应用部署、测试冒烟与运行维护 3 类专项角色，规范发布核对、上线复验与应急缓解交接。',
    instruction:
      '频道严格遵守环境与动作独立授权原则：Deploy 负责核对制品/通道并执行获准部署，Test 负责核心路径冒烟与验收复核，Maintain 负责运行态告警追踪、授权缓解与影响面收敛；每次环境动作必须记录目标、版本号与可观察结果。',
    purpose: '承接候选版本向指定环境的受控发布、发布后冒烟复核以及线上退化的应急排查与缓解。',
    expectedDelivery: '候选与实际运行版本对照、冒烟实况、异常回退或缓解恢复范围报告。',
    recommendedSkills: [],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「发布与运维值班」频道并新建同名文件夹，配备专职只读协调员，组合部署、运维与测试验收助手，明确发布核对、冒烟和线上止损交接分工。',
    members: [
      { scenarioId: coordinatorScenarioId, duty: coordinationDuty },
      { scenarioId: 'deploy-operator', duty: '核实候选制品与授权，经已有通道发布并回读运行版本' },
      { scenarioId: 'test-verifier', duty: '执行发布后关键路径冒烟与验收条款核验' },
      { scenarioId: 'maintain-responder', duty: '监测运行影响与告警，按有效手册与授权执行缓解并复验' },
    ],
    defaultMemberScenarioId: 'deploy-operator',
    examples: [
      {
        title: '执行一次标准发布前核对与冒烟方案',
        caseId: 'release-check',
        recipientRoles: ['deploy-operator', 'test-verifier', 'maintain-responder'],
        prompt: '@应用部署助手 请先核对候选版本、环境授权与回退预案；@测试验收助手 列出发布后必跑冒烟用例与终态核查项；@运行维护助手 说明上线后重点观测指标。',
        expectedOutcome: '输出发布准入清单、冒烟步骤与上线观测要点',
      },
      {
        title: '发布后异常影响止损联动',
        caseId: 'incident-response',
        recipientRoles: ['maintain-responder', 'deploy-operator', 'test-verifier'],
        prompt: '@运行维护助手 请先核查当前用户影响范围与报错版本；@应用部署助手 评估是否满足手册回退条件与回退授权；@测试验收助手 准备回退后复验路径。',
        expectedOutcome: '形成先核实影响、再按授权决策缓解或回退的联动处置记录',
      },
    ],
  },
  {
    id: 'channel-review-qa',
    kind: 'channel',
    category: 'channel',
    name: '代码审查与验收频道',
    title: '独立代码审查 · 规格对照 · 验收闭环',
    icon: 'wiki',
    tint: '#bcc0ff',
    cliProfile: 'review',
    cliProfiles: ['review', 'test', 'spec'],
    folderName: '代码审查与验收频道',
    description: '由独立只读代码审查、Spec 审查与测试验收角色组成，严守审改分离，把关代码规范与 AC 覆盖。',
    instruction:
      '本频道专注独立质量把关，默认全员保持只读核验职责分离：Spec 审查核对规则是否变更或遗漏，Review 审查代码规范、安全与覆盖率，Test 核对跨仓动态验收证据；发现缺陷交回原实现工程，不以无发现冒充批准。',
    purpose: '对即将合并的 PR/MR 或候选版本执行规范审查、规格对齐与验收覆盖缺口盘点。',
    expectedDelivery: '三轴代码审查报告、规则/原型偏差清单与待补动态验收项。',
    recommendedSkills: [],
    defaultPermission: 'readOnly',
    promptTemplate:
      '帮我搭建一个「代码审查与验收」频道并新建同名文件夹，配备专职只读协调员，组合独立代码审查、测试验收与 Spec 审查助手。',
    members: [
      { scenarioId: coordinatorScenarioId, duty: coordinationDuty },
      { scenarioId: 'review-auditor', duty: '执行受控 OCR 辅助或纯 YSS 三轴只读代码审查并输出覆盖率' },
      { scenarioId: 'test-verifier', duty: '对照原 AC 核查现有测试覆盖缺口与动态复验结果' },
      { scenarioId: 'spec-reviewer', duty: '核对改动是否偏离已确认业务规格与交互边界' },
    ],
    defaultMemberScenarioId: 'review-auditor',
    examples: [
      {
        title: '合并前多视角只读门禁核查',
        caseId: 'review-acceptance',
        recipientRoles: ['review-auditor', 'spec-reviewer', 'test-verifier'],
        prompt: '@独立代码审查助手 请先审查本次候选改动并给出三轴报告；@Spec 审查助手 核对是否存在未登记的规则偏移；@测试验收助手 标明仍缺的动态验证项。',
        expectedOutcome: '输出三方联合质量结论，清晰分离已证实问题与未验证范围',
      },
    ],
  },
]

export function findSetupScenarioPreset(id: string): SetupScenarioPreset | undefined {
  return SETUP_SCENARIO_PRESETS.find(item => item.id === id)
}
