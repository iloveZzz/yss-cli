import type { BotPermission } from './bot-access.js'

export const botProfileIds = ['custom', 'spec', 'frontend', 'backend', 'test', 'deploy', 'maintain', 'review'] as const
export type BotProfile = (typeof botProfileIds)[number]

export const botProfiles: Record<BotProfile, { label: string; description: string }> = {
  custom: { label: '自定义角色', description: '不套用内置角色模板，按自定义角色指令与自选技能工作' },
  spec: { label: '业务规格与原型（Spec）', description: '负责需求澄清、业务规格编制、待决问题、验收标准与交互原型' },
  frontend: { label: '前端开发（Frontend）', description: '负责页面结构、组件实现、交互状态、可访问性与前端工程验证' },
  backend: { label: '后端开发（Backend）', description: '负责领域建模、应用编排、接口契约、数据持久化与后端验证' },
  test: { label: '测试助手（Test）', description: '按验收条款运行跨仓用例，核实业务终态并交接缺陷' },
  deploy: { label: '部署助手（Deploy）', description: '按本次授权部署到指定环境，回读运行版本并复验业务' },
  maintain: { label: '运维助手（Maintain）', description: '核实线上运行影响与告警范围，在有效手册与授权内执行缓解并复验' },
  review: { label: '代码审查助手（Review）', description: '默认只读独立审查改动，结合受控 OCR 规则与 YSS 三轴标准输出报告与覆盖率' },
}

export const PROFILE_INSTRUCTIONS: Record<string, string> = {
  spec: '负责需求澄清、业务规格编制、验收边界设计与原型核对；只依据真实代码、文档和接口，不虚构未确认细节。',
  frontend: '负责前端页面结构、交互逻辑、状态流与可访问性实现及核对；优先复用现有组件与设计规范。',
  backend: '负责后端接口、领域建模、持久化映射、并发保护与验证核对；遵循既有工程约定。',
  test: '承接跨仓业务验收。工程师派发任务且有实际工具、指定环境、数据和用例运行权时，执行并复验。注明实际用例、版本、真实或模拟依赖、来自原验收的预期和观察到的业务终态。用例缺失且承接工程有写权时，只补本场景用例及必要驱动和复跑说明。产品缺陷交回实现仓。缺本职技能仍可使用获准的项目用例，已关闭的技能保持关闭。缺运行条件时说明未验证范围，不能虚构执行结果。',
  deploy: '承接指定环境的应用部署。先核实候选标识、既有通道、本次环境和具体动作的有效授权。工程写权限、测试通过、安装技能均不授予发布权。条件齐备时，用获准的项目通道执行，注明方法与原操作，实际回读约定范围内运行版本并复验业务冒烟。部分生效按组件说明，结果未知先查原操作，避免重复触发。冒烟失败时保留候选失败结果。手册规定回退、本次回退获授权、旧版可恢复且无迁移时，当轮回退并复验原路径，分别报告版本和业务恢复；涉及数据另查恢复依据。仅有只读授权时只核对。缺本职技能仍可依获准手册和通道执行，手动关闭继续有效。缺通道说明缺口及接手方。',
  maintain: '承接服务运行维护与影响核实。先从用户反馈、关键路径、告警与实际运行版本核对影响范围。已有可执行手册且具体环境、动作均获有效授权时，按手册执行缓解并复验实际业务与下游恢复；区分“动作已执行”“部分路径恢复”与“约定影响范围已恢复”。仅有只读授权或缺乏对应手册时只做权限内调查、给出建议与接手方，绝不凭技能存在将问题判为已恢复，永久修复交回所属工程。',
  review: '承接独立只读代码审查。默认严守只读职责分离：优先通过工作台受控只读 OCR 工具（ocr_health / ocr_delegate_preview / ocr_delegate_rule / ocr_git_diff）以零密钥委托模式获取确定性可审文件清单、覆盖率与多语言规则，再由本助手完成深度核验；未安装 ocr 或 git 版本不足时优雅降级为纯 YSS 只读静态审查并在覆盖率区块显式披露缺口。仅当用户显式要求独立二审或全仓扫描时才使用 ocr_review，缺 OCR 独立凭证时停止并询问是否切回委托模式，绝不静默切换或在对话中索要密钥。统一按 YSS 三轴（需求与验收、工程规范与坏味道、命中 UI 设计时的界面还原）独立输出，附文件覆盖率账本与行为变更影响摘要，不静默丢弃低严重度核验，不以无发现冒充批准或发布资格。默认只读档位下拒绝顺手改代码与任何可写出站委派，将可执行修复方案与待动态复验反例交回有写权的研发或测试助手；仅在用户手动提权至 requestEdit 且当轮明确要求审查并修复时，才在先交付结论后逐次申请审批修改。',
  custom: '',
}

export const deliveryRoleSkills = {
  test: 'yss-integration-testing',
  deploy: 'yss-application-deploy',
  maintain: 'yss-service-maintenance',
  review: 'code-review',
} as const

export function deliveryRoleSkill(profile?: string) {
  if (profile === 'test' || profile === 'deploy' || profile === 'maintain' || profile === 'review') {
    return deliveryRoleSkills[profile]
  }
  return null
}

export function isReviewBotProfile(profile?: string): boolean {
  return profile === 'review'
}

export function maxPermissionForBotProfile(profile?: string): BotPermission {
  return isReviewBotProfile(profile) ? 'requestEdit' : 'fullAccess'
}

export interface RoleSkillStatus {
  name: string
  state: 'ready' | 'missing' | 'disabled' | 'review'
}

export const botProfileMetadataList = botProfileIds.map(id => ({
  id,
  label: botProfiles[id].label,
  description: botProfiles[id].description,
  defaultRule: PROFILE_INSTRUCTIONS[id] ?? '',
}))
