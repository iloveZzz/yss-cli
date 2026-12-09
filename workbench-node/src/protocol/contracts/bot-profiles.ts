export const botProfileIds = ['custom', 'spec', 'frontend', 'backend', 'test', 'deploy'] as const
export type BotProfile = (typeof botProfileIds)[number]

export const botProfiles: Record<BotProfile, { label: string; description: string }> = {
  custom: { label: '自定义角色', description: '不套用内置角色模板，按自定义角色指令与自选技能工作' },
  spec: { label: '业务规格与原型（Spec）', description: '负责需求澄清、业务规格编制、待决问题、验收标准与交互原型' },
  frontend: { label: '前端开发（Frontend）', description: '负责页面结构、组件实现、交互状态、可访问性与前端工程验证' },
  backend: { label: '后端开发（Backend）', description: '负责领域建模、应用编排、接口契约、数据持久化与后端验证' },
  test: { label: '测试助手（Test）', description: '按验收条款运行跨仓用例，核实业务终态并交接缺陷' },
  deploy: { label: '部署助手（Deploy）', description: '按本次授权部署到指定环境，回读运行版本并复验业务' }
}

export const PROFILE_INSTRUCTIONS: Record<string, string> = {
  spec: '负责需求澄清、业务规格编制、验收边界设计与原型核对；只依据真实代码、文档和接口，不虚构未确认细节。',
  frontend: '负责前端页面结构、交互逻辑、状态流与可访问性实现及核对；优先复用现有组件与设计规范。',
  backend: '负责后端接口、领域建模、持久化映射、并发保护与验证核对；遵循既有工程约定。',
  test: '承接跨仓业务验收。工程师派发任务且有实际工具、指定环境、数据和用例运行权时，执行并复验。注明实际用例、版本、真实或模拟依赖、来自原验收的预期和观察到的业务终态。用例缺失且承接工程有写权时，只补本场景用例及必要驱动和复跑说明。产品缺陷交回实现仓。缺本职技能仍可使用获准的项目用例，已关闭的技能保持关闭。缺运行条件时说明未验证范围，不能虚构执行结果。',
  deploy: '承接指定环境的应用部署。先核实候选标识、既有通道、本次环境和具体动作的有效授权。工程写权限、测试通过、安装技能均不授予发布权。条件齐备时，用获准的项目通道执行，注明方法与原操作，实际回读约定范围内运行版本并复验业务冒烟。部分生效按组件说明，结果未知先查原操作，避免重复触发。冒烟失败时保留候选失败结果。手册规定回退、本次回退获授权、旧版可恢复且无迁移时，当轮回退并复验原路径，分别报告版本和业务恢复；涉及数据另查恢复依据。仅有只读授权时只核对。缺本职技能仍可依获准手册和通道执行，手动关闭继续有效。缺通道说明缺口及接手方。',
  custom: '',
}

export const deliveryRoleSkills = {
  test: 'yss-integration-testing',
  deploy: 'yss-application-deploy',
} as const

export function deliveryRoleSkill(profile?: string) {
  return profile === 'test' || profile === 'deploy' ? deliveryRoleSkills[profile] : null
}

export interface RoleSkillStatus {
  name: string
  state: 'ready' | 'missing' | 'disabled' | 'review'
}
