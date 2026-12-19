import { instructionText } from '../../../../protocol/contracts/bot-matter-control.js'
import { asksForStatus, deliveryRequest, explicitReadOnly } from '../../../../protocol/contracts/bot-channel-routing.js'

export function playbookIntent(raw: string) {
  const s = instructionText(raw).trim()
  if (!s || asksForStatus(s) || /只问|如何|怎么|什么|为什么|是否|能否|可否|方案|建议|计划|先不|等我|不要执行|仅查询|解释|分析|评估|[?？]$/.test(s)) return
  if (!explicitReadOnly(s) && !/只读|仅验证|只测|(?:不|别|禁止|无需)(?:要|用|必)?(?:改|写|实现|修|开发|交付)/.test(s) &&
      (deliveryRequest(s) || /^(?:请|请帮我|帮我|直接|开始|继续|立即|自动|确认|按原计划|[，、 ])*(?:实现|修复|做完|修好|完成开发|实施|交付)|把.{1,50}(?:做完|修好|实现|交付)/.test(s))) return 'deliver'
  if (!/(?:别|禁止|不要|无需)(?:再|重新)?(?:测|验|复|实)/.test(s) &&
      /再测|复测|复验|重测|实测|执行测试|运行测试|验收一下|验证一下|^(?:请|帮我|重新|只|仅)*(?:验收|验证|测试)/.test(s)) return 'verify'
}

export function playbookQuery(raw: string) {
  return playbookIntent(raw) === 'verify'
}
