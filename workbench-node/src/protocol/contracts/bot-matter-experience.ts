import { z } from 'zod'
import type { AudienceChoice, AudiencePreview, ChannelMatter } from './bot-matter.js'

// The immutable combination includes the matter and ordered candidate ids.
// Neither the Spec version nor the mutable card revision identifies a delivery.
export function deliveryIdentity(m: ChannelMatter) {
  const rows = m.checks.map(c => m.evidence.find(e => e.id === c.evidenceId && e.checkId === c.id))
  const digest = rows[0]?.combination?.digest
  if (digest && rows.every(e => e?.combination?.digest === digest && e.combination.specDigest === m.specSource?.version &&
      e.independent && e.measured && e.passed && !e.stale && !e.unavailable?.length)) return digest
}

export function deliveryManifest(m:ChannelMatter, snapshots:string[], contents:string[]) {
  const inherited = m.repairSource ? [m.repairSource.deliveryId,contents] : []
  return JSON.stringify([m.id,m.specSource?.version,m.isolation?.reviewerHead,snapshots,...inherited])
}

const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const matterFeedback = z.object({
  id: digest,
  conversationId: z.string().min(1), matterId: z.string().min(1), deliveryId:digest,
  action: z.enum(['record','repair']), requestId: z.string().min(1).max(128),
  note: z.string().trim().min(1).max(2048), checkIds: z.array(z.string().min(1)).min(1),
  operator: z.string().min(1), at: z.iso.datetime({ offset: true }), repairId: z.string().optional(),
  compareWith: z.object({ matterId:z.string().min(1),deliveryId:digest.optional() }).optional(),
})
export type MatterFeedback = z.infer<typeof matterFeedback>
export type FeedbackInput = Pick<MatterFeedback,'note' | 'requestId'> &
  ({ action:'record' } | { action:'repair'; audience?: AudienceChoice })
export interface ExperienceState {
  matterId: string
  deliveryId: string
  instance?: { id: string; expiresAt: string; state: 'preparing' | 'ready' | 'stopping' | 'unknown'; url?: string }
  messages: (MatterFeedback & { repair?: { id: string; status: ChannelMatter['status']; nextStep: string; deliveryId?: string } })[]
  priorIssues?: Pick<MatterFeedback,'id'|'note'|'deliveryId'>[]
  audience?: AudiencePreview
  priorFiles?: { project:string; paths:string[]; unchanged:boolean }[]
  notice?: string
}

export type ExperienceCommand = FeedbackInput | { action:'start' | 'status' } | { action:'stop'; instanceId:string }

export function localApplicationUrl(value: string) {
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/__open\/[a-zA-Z0-9_-]{24,256}$/.exec(value)?.[1]
  return !!port && Number(port) <= 65535
}

type Who = 'self' | 'named'

// A statement about a user's normal interaction is not a request for sign-off.
// Negation only applies to the clause it qualifies. A named person takes precedence.
export function experienceMode(text: string): Who | undefined {
  let who: Who | undefined
  for (const phrase of text.split(/[，,。！？!?；;\n]|(?:但是|但|改为)/)) {
    // “验收通过前不要交付” negates delivery, not the required observation.
    const part = phrase.replace(/\s+/g, '')
      .replace(/(?:无需|不需要|不必|不用|不要|不再|不需|不要求|禁止|不允许|不得)(?:直接|自动|立即|提前)?(?:交付|发布|部署|上线|合并|推送|提交|写回)/g, '')
      .replace(/(?:不得|不能|不允许|禁止|不要|不准)(?:跳过|取消|免去|省略)/g, '')
      .replace(/本人确认(?:后|之后)(?:再|方可|才能|才可|才允许)?交付/g, '本人确认通过')
      .replace(/指定由(?=本人|我)/g, '由')
    if (/(?:禁止|不允许|不得|不准|不能)(?:由|安排|要求|等待|进行)?(?:本人|我|人工|手动|亲自|真人)(?:亲自|人工)?(?:验收|体验|试用|确认|签收)/.test(part)) continue
    if (/无需|不需要|不必|不用|不要求|不需|不要|不再|免去|免于|跳过|取消|不涉及|可选|可以不|自动代替|仅自动|是否|[：:](?:否|无|false)|(?:体验|验收|确认)(?:非必需|非必须|豁免|可免)/i.test(part)) continue
    if (/用户体验(?:良好|优化|一致|流畅|提升|改善|设计|反馈|问题|目标|指标|研究|满意)/.test(part)) continue
    const action = /体验(?!人|者|感|优化|提升|改善|良好|设计)|试用|观察|验收(?!人)|签收|确认通过|亲自确认|确认体验|人工确认|本人确认$/.test(part)
    if (!action) continue
    const assigned = /指定(?!本人|我)|实际用户|真实用户|(?:验收|体验)人(?!为我|为本人|是我|是本人)|产品经理|负责人|客户(?!端)|甲方|第三方/.test(part)
    const thirdParty = /由(?!我|本人|人工|真人|自动|系统|工具|助手|测试脚本|测试程序|机器人|Bot).{1,12}(?:亲自|本人|体验|试用|签收|验收)|体验(?:结果)?由(?!本人|我).{1,10}确认/i.test(part)
    const named = /[一-龥]{2,4}本人(?:亲自)?(?:体验|签收|验收)/.test(part) &&
      !/(?:由|我|需|需要|须|要求|请|待|用户|在|交付前|交付后)本人/.test(part)
    if (assigned || thirdParty || named) return 'named'
    const personal = /(?:亲自|本人|真人|人工|由我|我来|让我|我要(?!你|助手|机器人|系统|自动)|我会|我先|需要我).{0,12}(?:体验|试用|观察|验收|签收|确认通过|亲自确认)|(?:需|待|由|必须)本人确认$/.test(part) ||
      /(?:交给我|给我|我需要|等我|待我|须我|需我|只有我|经我|要求我)(?:先|实际|亲自)?(?:体验(?!感|优化)|试用|观察|验收|签收|确认通过)/.test(part)
    const explicit = /(?:必须|要求|应当|需要|需|须|待|请|由).{0,10}(?:手动验收|亲自体验|人工确认|手动签收)/.test(part)
    if (!personal && !explicit) continue
    who = 'self'
  }
  return who
}

export function experienceItems(m: ChannelMatter) {
  const spec = m.specSource
  if (!spec) return []
  // A comma between consecutive AC identifiers is a list separator.
  const goal = m.repairSource ? m.goal.replace(/^> .*$/gm,'') : m.goal
  const instructions = goal.replace(/(\bAC[-_]\d+)\s*[,，]\s*(?=AC[-_]\d+\b)/gi, '$1、')
    .split(/[，,。；;\n]/)
  return m.checks.flatMap(check => {
    const clauses = instructions.filter(line => {
      const refs = line.match(/\bAC[-_]\d+\b/gi)
      return !refs?.length || refs.some(id => id.toLowerCase() === check.id.toLowerCase())
    })
    const modes = [experienceMode(clauses.join('，')), experienceMode(check.expected),
      spec.experienceChecks?.find(row => row.id === check.id)?.who]
    const who = modes.find(mode => mode === 'named') ?? modes.find(mode => mode === 'self')
    if (!who) return []
    const proof = m.evidence.find(e => e.id === check.evidenceId && e.checkId === check.id &&
      check.status === 'passed' && e.passed && e.independent && e.measured && e.expected === check.expected &&
      !e.stale && !e.unavailable?.length && e.combination?.specDigest === spec.version && e.combination.item === check.id)
    const observation = proof && m.observations?.findLast(o => o.evidenceId === proof.id &&
      o.checkId === check.id && o.expected === check.expected && o.specDigest === spec.version &&
      o.combination === proof.combination?.digest)
    return [{ check, who, proof, observation }]
  })
}

export function experienceRequired(m: ChannelMatter) {
  return experienceItems(m).some(item => item.who !== 'self' || item.observation?.outcome !== 'passed')
}
