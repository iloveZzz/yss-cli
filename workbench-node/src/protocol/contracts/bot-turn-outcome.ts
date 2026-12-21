import { instructionText, topicPreviewOnly } from './bot-matter-control.js'
import { operationIntent } from './bot-operation-intent.js'

// These are restrictions on a request, never authority to write.
export type BotTurnPolicy =
  | { action: 'preview' | 'question' }
  | { action: 'edit'; permission: 'requestEdit' | 'fullAccess'; source?: { id: string; at: string; path: string } }

export type BotFileOutcome = {
  written: string[]
  identical: string[]
  restored?: string[]
  failed: string[]
  uncertain: string[]
  pending: string[]
  unassignedFailures: number
}

export function shortReply(text: string) {
  return /^(?:确认|好的?|是的?|同意|继续|按推荐继续|按建议继续|可以|就这样)[！。.!]*$/.test(text.trim())
}

export function readOnlyInquiry(text: string) {
  const request = instructionText(text)
  if (!request) return false
  if (operationIntent(text).readOnly) return true
  const parts = request.split(/[，,。；;\n]/).map(value => value.trim()).filter(Boolean)
  const asks = /^(?:请问|如何|怎么|为什么|能否|是否|有没有|可否|为何|只读|请只读|仅咨询|仅分析)|^(?:请|帮我|请帮我)?(?:解释|说明|查询|查看|查一下|分析一下|告诉我).{0,70}(?:文件|写入|修改|权限|落盘|操作|状态)|(?:写入|写回|落盘).{0,36}(?:了吗|了么|过吗|成功吗|情况如何|是什么|[?？])$/
  const forbids = /(?:不要|不得|不能|禁止|不允许|不要再|别|无需|暂不|不必|不再).{0,64}(?:写入|写回|改写|修改|落盘|保存)/
  return parts.some(line => asks.test(line) || forbids.test(line)) &&
    parts.every(line => asks.test(line) || forbids.test(line) || !/写入|写回|修改|实现|落盘|保存|新建|创建|编辑|更新|修复|提交|推送/.test(line))
}

export function requestsFileChange(text: string) {
  if (!text || topicPreviewOnly(text) || readOnlyInquiry(text) || /[?？]$/.test(text.trim())) return false
  return text.replace(/^\s*(?:>|示例[：:]|引文[：:]).*$/gm, '').replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g, '').split(/[，。；\n]/).some(part =>
    !/不要|禁止|无需|不得|暂不|不必|不允许|不能|未写入|没有写入|不写入|只读|仅预览|仅分析/.test(part) &&
    /写入|写回|落盘|保存到|保存为|(?:修改|改写|新建|创建|更新|覆盖|生成|同步).{0,65}(?:文件|规格|代码|文档|wiki|\.([a-z]{1,8})\b)|\b(?:write|edit|overwrite)\s+\S+\.\w+/i.test(part))
}

// Only explicit project-relative filenames can become suggestions. Never parse
// fenced content, directories, URLs, relative escapes or hidden credentials.
export function targetPaths(text: string) {
  const visible = text.replace(/(写入|写回|修改|重试|新建|创建|保存到|更新|同步|文件|目标路径)(?=[a-zA-Z0-9_.-])/g, '$1 ').replace(/^\s*\x60{3}[\s\S]*?^\s*\x60{3}/gm, '')
  const paths = new Set<string>()
  for (const match of visible.matchAll(/(?:^|[\s\x60"'（(，、：])((?:[\w.\u3400-\u9fff-]+\/)*[\w.\u3400-\u9fff-]+\.[a-zA-Z0-9]{1,10})(?=$|[\s\x60"'）)，。；、,;])/g)) {
    const path = match[1]!
    if (path.length <= 512 && !/(?:^|\/)(?:\.{1,2}|\.git|\.env[^/]*)(?:\/|$)|\.(?:pem|key|p12)$|^v?\d+\.\d+$/i.test(path)) paths.add(path)
  }
  return [...paths]
}

// Older read-only rounds have an excerpt but no structured candidates. A
// path is a proposal only if the answer explicitly offered a place to save.
export function offeredTargets(prompt: string, excerpt: string) {
  if (!requestsFileChange(prompt) && !shortReply(prompt) && !/仅预览|起草|草稿/.test(prompt)) return []
  const lines = excerpt.replace(/^\s*\x60{3}[\s\S]*?^\s*\x60{3}/gm, '').split('\n')
  return targetPaths(lines.filter(line => /待写入|保存到|目标路径|未写入|可保存|文件路径/.test(line)).join('\n'))
    .filter(path => path.endsWith('.md'))
}

export function fileOutcome(
  files: readonly { path: string; beforeDigest?: string | null; afterDigest?: string | null; mixed?: boolean; restored?: boolean; changeKind?: string }[],
  failures: readonly (string | undefined)[], unknown: readonly string[], targets: readonly string[],
): BotFileOutcome {
  const uncertain = new Set(unknown)
  const written = new Set<string>()
  const identical = new Set<string>()
  const restored = new Set<string>()
  for (const file of files) {
    if (uncertain.has(file.path)) continue
    if (file.mixed) uncertain.add(file.path)
    else if (file.changeKind === 'deleted' && file.beforeDigest && file.afterDigest === null) written.add(file.path)
    else if (!file.afterDigest) uncertain.add(file.path)
    else if (file.changeKind === 'renamed') written.add(file.path)
    else if (file.restored && file.beforeDigest === file.afterDigest) restored.add(file.path)
    else if (file.beforeDigest === file.afterDigest) identical.add(file.path)
    else written.add(file.path)
  }
  const resolved = (path: string) => written.has(path) || identical.has(path) || restored.has(path) || uncertain.has(path)
  const failed = new Set(failures.filter((path): path is string => !!path && !resolved(path)))
  return { written: [...written], ...(restored.size ? { restored: [...restored] } : {}), identical: [...identical], failed: [...failed], uncertain: [...uncertain],
    pending: targets.filter(path => !resolved(path) && !failed.has(path)),
    unassignedFailures: failures.filter(path => !path).length }
}
