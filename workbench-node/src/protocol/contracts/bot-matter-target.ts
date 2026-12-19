import type { ChannelMatter } from './bot-matter.js'
import { asksToContinue } from './bot-channel-routing.js'
import { instructionText } from './bot-matter-control.js'

/** An explicit, unambiguous subject may override the *view*, never a reply or a mention. */
export function namedContinuation(prompt: string, items: ChannelMatter[]) {
  if (!asksToContinue(prompt)) return
  const subject = instructionText(prompt).replace(/^(?:请|麻烦|帮我|请帮我)?(?:继续|接着|接续|跟进上次|回到上次|还是刚才)(?:做完|做|推进|办理|处理|执行|开发)?/, '')
    .replace(/(?:这件事|这个事项|的工作|任务|事项)?[。!。\s]*$/, '').trim().toLowerCase()
  if (subject.length < 2 || /^(?:之前|上次|刚才|当前|原来|处理|执行|原任务|工作|这个|原工作)$/.test(subject)) return
  return items.filter(item => [item.displayTitle, item.specSource?.title, instructionText(item.goal)]
    .some(value => value?.toLowerCase().includes(subject)))
}

/** Rebind a confirmed Spec without rewriting unrelated product version requirements. */
export function revisionGoal(text: string) {
  return text
    .replace(/(?:规格编号\s*[a-zA-Z0-9_.-]+\s*)?确认版本\s*[a-f0-9]{64}\b/ig, '')
    .replace(/第\s*\d+\s*版\s*(?=规格|spec\b)/ig, '')
    .replace(/(规格|spec)\s*第\s*\d+\s*版/ig, '$1')
    .trim()
}
