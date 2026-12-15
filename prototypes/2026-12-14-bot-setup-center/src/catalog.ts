import {
  SETUP_SCENARIO_PRESETS, coordinatorScenarioId, type SetupScenarioPreset,
} from '../../../workbench-node/src/protocol/contracts/bot-setup-scenarios'

export type Scenario = SetupScenarioPreset
export const catalog = SETUP_SCENARIO_PRESETS
export const lead = coordinatorScenarioId
export const findTemplate = (id: string) => catalog.find(item => item.id === id)!
export const channels = catalog.filter(item => item.kind === 'channel')
export const profiles = ['spec', 'frontend', 'backend', 'test', 'deploy', 'maintain', 'review']
export const unbound = '暂不绑定工程'
export const projects = [unbound, '订单服务', '客户工作台', '支付网关']
export const groupNames = { spec:'需求与设计', engineering:'研发与审查', delivery:'测试与运维', channel:'协作角色' }

export function matches(item: Scenario, term: string, profile: string) {
  const eligible = !profile || [item.cliProfile, ...(item.cliProfiles ?? [])].some(p => p === profile)
  const terms = [item.name, item.description, item.title, item.cliProfile, ...item.recommendedSkills,
    ...(item.members ?? []).flatMap(m => [m.duty, findTemplate(m.scenarioId).name, ...findTemplate(m.scenarioId).recommendedSkills])]
  return eligible && terms.join(' ').toLowerCase().includes(term.trim().toLowerCase())
}

export type Bot = { id: string; role: string; name: string; project: string }
export const examples: Bot[] = [
  { id:'spec', role:'spec-analyst', name:'产品需求助手', project:unbound },
  { id:'java', role:'backend-engineer', name:'订单后端助手', project:'订单服务' },
  { id:'host', role:lead, name:'研发协调员', project:unbound },
]
export type Member = Bot & { reuse: boolean; override?: string }
export interface Setup {
  template: string
  name: string
  project: string
  members: Member[]
  reply?: string
  coordinator?: string
  starter?: string
  runtime: string
}

export function uniqueName(base: string, used: string[]) {
  let n = 2, candidate = base
  while (used.some(name => name.toLowerCase() === candidate.toLowerCase())) {
    const suffix = ' ' + n++
    candidate = base.slice(0, 128 - suffix.length).trimEnd() + suffix
  }
  return candidate
}

// A bot's preferred project is not permission to read it in an unbound channel.
export function memberProject(main: string, bot?: Bot, override?: string) {
  if (main === unbound) return unbound
  return override || (bot && bot.project !== unbound ? bot.project : main)
}

export function needsFrontend(setup: Setup) {
  return setup.template === 'frontend-engineer' || setup.members.some(m => m.role === 'frontend-engineer' && !m.reuse)
}

export function initialSetup(item: Scenario, project: string, runtime: string, bots: Bot[]): Setup {
  const members = (item.members ?? []).map(({ scenarioId: role }) => {
    const existing = role !== lead ? bots.find(b => b.role === role) : undefined
    return existing ? { ...existing, project:memberProject(project, existing), reuse:true } : {
      id:'', role, reuse:false, project:role === lead ? unbound : project,
      name:uniqueName(findTemplate(role).name, bots.map(b => b.name)),
    }
  })
  return { template:item.id, name:item.name, project, members, runtime,
    reply:item.defaultMemberScenarioId, coordinator:item.kind === 'channel' ? lead : undefined }
}

export function starterText(plan: Setup) {
  const scenario = findTemplate(plan.template)
  const example = scenario.examples.find(e => e.title === plan.starter)
  if (!example) return ''
  // Resolve the original mentions once, even when a reused name contains another role name.
  const mentions = new Map(plan.members.map(m => ['@' + findTemplate(m.role).name, '@' + m.name]))
  if (!mentions.size) return example.prompt
  const pattern = [...mentions.keys()].map(name => name.replace(/[.*+?^$()|[\]\\]/g, '\\$&')).join('|')
  return example.prompt.replace(new RegExp(pattern, 'g'), token => mentions.get(token) ?? token)
}
export function description(plan: Setup) {
  const scenario = findTemplate(plan.template)
  const lines = [scenario.promptTemplate, '名称为「' + plan.name + '」。', '工程范围为「' + plan.project + '」。']
  if (plan.members.length) {
    lines[0] = '请按「' + scenario.name + '」模板生成频道提案。'
    for (const m of plan.members) {
      const role = [m.reuse ? '复用' : '新建', m.role === plan.reply ? '默认答复' : '',
        m.role === plan.coordinator ? '协调员' : '', m.role === lead ? '' :
          plan.project === unbound || m.project === unbound ? '仅本次材料' : m.project].filter(Boolean)
      lines.push('- ' + m.name + '（' + role.join('、') + '）')
    }
  }
  if (plan.starter) lines.push('首条草稿采用「' + plan.starter + '」，不要自动发送。')
  return lines.join('\n')
}

// Keep the identity of the selected template while editing the generated text.
// Member IDs and case recipients must never be guessed from the role labels.
export function resolveDraft(text:string, source:Setup | undefined, bots:Bot[]): { setup?:Setup; error?:string } {
  if (!source) return {}
  const original = description(source).split('\n')
  const lines = text.trim().split('\n')
  if (!lines.includes(original[0])) return {}
  const name = text.match(/^名称为「(.+)」。?$/m)?.[1].trim()
  const project = text.match(/^工程范围为「(.+)」。?$/m)?.[1].trim()
  if (!name || name.length > 128) return { error:'请填写 1 至 128 个字符的名称，并保留「名称为」这一行的格式。' }
  if (!project || !projects.includes(project)) return { error:'请保留工程范围，或从工程列表中选择有效工程。' }
  const choices = (rows:string[]) => rows.filter(row => /^(?:- |首条草稿采用)/.test(row)).join('\n')
  if (choices(lines) !== choices(original)) {
    return { error:'成员和案例需要在模板中选择。请返回模板调整后重新填入定制。' }
  }
  const members = source.members.map(m => ({
    ...m, project:m.role === lead ? unbound : memberProject(project, bots.find(b => b.id === m.id), m.override),
  }))
  return { setup:{ ...source, name, project, members } }
}

export function guessTemplate(text: string) {
  // A request for a channel frequently lists several assistants by their full names.
  const channel = channels.find(item => text.includes(item.name))
  if (channel) return channel
  const intent = text.replaceAll('频道协调员', '协调员')
  if (/频道|前后端协作|协作团队/.test(intent)) {
    return /发布|运维/.test(intent) ? channels[1] : /审查|验收/.test(intent) ? channels[2] : channels[0]
  }
  const exact = catalog.find(item => text.includes(item.name))
  if (exact) return exact
  const rules: [RegExp, string][] = [
    [/协调员|主持人/, lead], [/频道|协作|前后端|团队/, /发布|运维/.test(text) ? channels[1].id : /审查|验收/.test(text) ? channels[2].id : channels[0].id],
    [/原型|交互/, 'spec-prototyper'], [/规格审查|需求审查/, 'spec-reviewer'], [/审查|审计|review/i,'review-auditor'],
    [/前端|vue/i,'frontend-engineer'], [/后端|java/i,'backend-engineer'], [/测试|验收/, 'test-verifier'],
    [/运维|维护/,'maintain-responder'], [/部署|发布/, 'deploy-operator'], [/需求|规格|spec/i,'spec-analyst'],
  ]
  const match = rules.find(([pattern]) => pattern.test(text))
  return match && findTemplate(match[1])
}
