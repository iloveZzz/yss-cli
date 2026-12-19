export function topicPreviewOnly(prompt: string) {
  const text = instructionText(prompt)
  return /(?:留在|仅在|只在|保存到|仅供)(?:本|当前)?话题(?:中|内)?预览|仅起草规格与验收预览|(?:只|仅)(?:生成|提供|做)?(?:话题|对话)(?:内)?预览/.test(text) ||
    /(?:原型|规则试验|规格与验收)/.test(text) && /(?:不|禁止|无需|不要|暂不)写入(?:项目|工程|仓库)|不改写正文或工程/.test(text)
}

// Only user instructions participate in routing. Keep the original text on the message.
export function instructionText(text: string): string {
  return text.normalize('NFKC')
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, ' ')
    .replace(/^\s*(?:>|(?:日志(?:内容)?|示例|引文)\s*[:：]|\[(?:INFO|WARN|ERROR|DEBUG)\]).*$/gim, ' ')
    .replace(/`[^`\n]*`|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|'[^'\n]*'|@[\p{L}\p{N}_.-]+/gu, ' ')
    .replace(/(前端|后端|服务端)日志(?:内容)?\s*:[^。\n]*/g, '$1日志')
    .trim()
}

// Identify a restriction before ordinary conversation routing, even while the host is busy.
export function writeRestriction(prompt: string): 'frontend' | 'backend' | 'all' | undefined {
  const text = instructionText(prompt.replace(/@(前端|后端)(?:助手)?(?=\s|$)/g, '$1 '))
  if (/全程|始终|全件|先(?:只读|不要改|别改).{0,18}(?:确认|同意|批准)(?:方案)?(?:后|再).{0,6}修复|先(?:不要改|别改).{0,10}方案确认后.{0,6}修复/.test(text)) return
  const matches = text.split(/[，,。；;\n]/).filter(line =>
    !/^(?:日志|引文|示例|假设|如果|解释|请问|请解释)|什么意思|如何|为什么|是否|能不能|[?？]|不要(?:暂停|停写|停止)/.test(line.trim()) &&
    /(?:不要|别|暂不|先不|不许|暂停|停止|不得|禁止)(?:再|继续|直接|动手)?(?:改|修改|动|写|提交)|停写|先停一下|(?:前端|后端).{0,5}只读/.test(line))
  if (!matches.length) return
  const role = (line: string) => /前后端/.test(line) ? 'all' : /前端/.test(line) ? 'frontend' : /后端/.test(line) ? 'backend' : 'all'
  const roles = new Set(matches.map(role))
  return roles.size === 1 ? role(matches[0]!) : 'all'
}
