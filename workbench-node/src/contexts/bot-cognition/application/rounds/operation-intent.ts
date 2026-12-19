import { topicPreviewOnly } from '../../../../protocol/contracts/bot-matter-control.js'

// Only direct user instructions can grant capabilities. Reference payloads, skill
// content, assistant history and the compiled host prompt never enter this parser.
const facts = [
  [
    'CONTEXT.md',
    /(?:^|[^\w./-])(?:\.\/)?context\.md(?![\w./-])|(?:项目)?根(?:词汇|术语)表|项目词汇表|^(?:修改|维护|更新|同步)词汇表$/i,
  ],
  ['docs/project-facts.md', /(?:^|[^\w./-])(?:\.\/)?docs\/project-facts\.md(?![\w./-])|随仓项目事实文件/i],
] as const
const prohibition =
  /不要|不得|不可|不能|禁止|不允许|无需|不必|暂不|先不|别|勿|不再|不推送|不提交|不修改|不写|不落盘|不改|do not|don't|never/i
const stop =
  /^(?:只读(?:分析|审查|检查|查看|模式|执行|操作|调研|研究|处理|即可|完成|$|\s)|仅只读$|(?:仅|只)(?:做)?(?:查看|审查|预览|分析|检查|研究)|留在话题预览|仅起草规格与验收预览|停止(?:操作|执行|写入|任务|本轮)?$|取消(?:操作|执行|写入|任务|本轮)?$|read[- ]?only\b|do not (?:edit|modify|fix|write|change)\b)/i
const edit =
  /^(?:帮我|给我|直接|把|将|对|在|请|继续|先|再|仅|只|同时|一并|按需|立即|完成|执行)*(?:更新|修改|维护|补充|补齐|补上|修正|修复|同步|写入|写到|编辑|新增|创建|完善|整理|调整|改写|落盘|update\b|edit\b|write\b)|^(?:把|将|在|对).{0,100}(?:同步|写入|更新|修改|补充)/i
const commit =
  /^(?:(?:完成|修改|更新|同步|处理|写入|核验)(?:完成|完)?(?:之)?后|然后|再|并且|并|请|直接|执行|帮我|给我|本地|进行|一次|一并|同时|用|做|继续|最后|仅|只|\s)*(?:git\s*)?(?:提交(?!失败|记录|能力|权限|历史|通道|为什么|是|到远|到服务器|到线上|推送|申请|表单|审批|配置|工单|需求|方案|问题)|commit\b)/i
const paths = (s: string) =>
  [
    ...s.matchAll(
      /(?:^|[^a-zA-Z0-9_./-])((?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+)(?![a-zA-Z0-9_./-])/g,
    ),
  ].map((m) => m[1]!)

// “再试一下是否可以执行…” is an action. Keep bare capability questions
// and quoted examples out, and pass the target through the usual scope checks.
function normalizeGitRequest(clause: string) {
  return clause
    .replace(
      /^(?:(?:帮我|给我|再|重新|继续|直接|现在)\s*)*(?:试一试|试试|试|尝试|重试)(?:一下|一次)?\s*(?:看看?)?\s*(?:是否可以|是否能够?|能不能|可不可以|能否)?\s*(?:执行|运行)?\s*(?=git\s+(?:commit|push)\b|提交|推送)/i,
      '',
    )
    .replace(/\bgit\s+commit\s*&&?\s*(?:git\s+)?push$/i, 'git commit && git push')
}

function instructions(raw: string) {
  const clean = raw
    .replace(/^(?:请\s*)?(?:只|仅)\s*(?:本地)?\s*(?:git\s*)?(?:提交|commit)\s*(?=(?:[，,；;]\s*(?:不|不要|禁止)推送)?[。！!]?\s*$)/i, '本地提交')
    .replace(/^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?(?:^(?:```|~~~).*?$|(?![\s\S]))/gm, '')
    .replace(/「[^」]*」|“[^”]*”|《[^》]*》|"[^"\n]*"/g, ' ')
  const lines = clean
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  // A pasted transcript followed by a question is evidence, including imperative examples.
  const transcript = lines.findIndex(
    (line) =>
      /^(?:上[一轮次]+(?:卡在|提到|说过)|以下(?:是|为)(?:历史|之前|上次)|历史(?:问答|答复)|(?:用户|助手|AI|assistant|user|system)[：:])/i.test(
        line,
      ) ||
      /^(?:历史(?:消息|对话)?|此前|之前|上轮|上一轮|以下(?:是|为)|原文|日志|用户|助手|assistant|user|system|示例|需求)[^。]{0,24}[:：]/i.test(
        line,
      ),
  )
  if (transcript >= 0) {
    const fresh = lines.findLastIndex((line) =>
      /^(?:现在请|现在我|我已经|当前要求|本轮要求|本轮指令|我的要求|我的问题|本次请求|请继续)/.test(line),
    )
    if (fresh > transcript) lines.splice(transcript, fresh - transcript)
    else lines.splice(transcript)
  }
  return lines
    .filter(
      (s) =>
        !/^(?:>|[-*+]\s|\d+[.)、]\s*|【(?:日志|历史|示例|提示|错误)】|#|日志|引用|历史|(?:user|assistant|system|用户|助手|答复|示例|例如|需求|原文|上轮|上一轮)\s*[:：]|\[|\d{4}-\d\d-)/i.test(
          s,
        ),
    )
    .filter(
      (s) => !/^(?:为什么|为何|怎么|如何|这种情况|请问|能否|是否|解释|what|why|how)/i.test(s) && !/[?？]$/.test(s),
    )
    .filter(
      (s) =>
        !(
          lines.length > 1 &&
          /^(?:git\s*提交|提交\s*git|写\s+CONTEXT\.md)$/i.test(s) &&
          lines.some((line) => /本会话|上一轮|当前会话|权限说明|为什么|如何处理/.test(line))
        ),
    )
    .flatMap((s) =>
      s
        .replace(/(执行|运行|尝试|重试|试试|试一下|试一次)\s*`(git\s+(?:commit|push))`/gi, '$1 $2')
        .replace(/`([\w./-]+)`/g, '$1')
        .replace(/`[^`]*`/g, '')
        .split(
          /[，。；,;！!]|(?=(?:并且|并|然后|完成后|再|但|且)(?:不要|禁止|勿|别|仅|只)?(?:提交|git\s*(?:提交|commit)))/i,
        ),
    )
    .map((s) =>
      s
        .trim()
        .replace(/^(?:当前要求|本轮要求|本轮指令|我的要求|本次请求)[:：]\s*/u, '')
        .replace(/^(?:(?:请|本轮|本次|这次|当前轮|先|仅限|务必|你|现在)\s*)+/, ''),
    )
    .map(normalizeGitRequest)
}

export function operationIntent(raw: string) {
  let readOnly = topicPreviewOnly(raw),
    wantsCommit = false,
    wantsPush = false,
    noPush = false,
    noCommit = false,
    only = false
  const write = new Set<string>(),
    denied = new Set<string>(),
    files = new Set<string>(),
    commitFiles = new Set<string>()
  const clauses = instructions(raw)
  for (const clause of clauses) {
    if (
      /^(?:为什么|为何|怎么|如何|例如|比如|历史|助手|用户|上轮|上一轮|日志|示例|据说|曾经|原文|之前|此前|当前会话|本轮虽然|当前助手|请问|能否|是否|解释|what|why|how)/i.test(
        clause,
      )
    )
      continue
    const negative = prohibition.test(clause.replace(/分别|特别|类别|级别|识别/g, ''))
    const targets = facts.filter(([, re]) => re.test(clause)).map(([file]) => file)
    const named = [
      ...new Set([
        ...paths(clause)
          .map((p) => p.replace(/^\.\//, ''))
          .map((p) => targets.find((t) => t.toLowerCase() === p.toLowerCase()) ?? p),
        ...targets,
      ]),
    ]
    const other = /其[他余它]|除此之外/.test(clause)
    const git = /提交|\bcommit\b/i.test(clause)
    const changes = /改|写|编辑|更新|同步|落盘|动文件|修|edit|write|modify/i.test(clause)
    if (
      stop.test(clause) ||
      /^(?:保持|切换为|采用|以|按)只读(?:模式|方式|权限)?(?:执行|分析|处理|操作|查看|$)/.test(clause)
    )
      readOnly = true
    if (negative) {
      if (/推送|\bpush\b/i.test(clause)) noPush = true
      if (git) noCommit = true
      if (
        changes &&
        !/^(?:但|且|也|并且)?(?:不要|不|禁止|别|勿|不得|不能|无需|暂不|先不)(?:再|自动|直接|执行)?\s*(?:git\s*)?(?:提交|commit)/i.test(
          clause,
        )
      ) {
        if (other) only = true
        else if (named.length) named.forEach((p) => denied.add(p))
        else if (
          /^(?:先|暂时|暂|请|本轮|绝对|任何文件都|但|但是|且|并且|也|请先)?(?:不要|禁止|不|勿|别|无需|不得|无须|不能|不可|do not|never|don\x27t)/i.test(
            clause,
          )
        )
          readOnly = true
      }
      continue
    }
    if (
      /需求描述|产品需求|字段设置|支持修改|示例|原话|历史消息|的权限|的能力|的按钮|的功能|时提示|时出现|为什么|如何|怎么|是否|失败|报错|怎么办|[吗呢么]$/.test(
        clause,
      )
    )
      continue
    const push =
      /^(?:(?:帮我|给我|请|执行|直接|仅|只|我只|然后|再|并且|并|继续|现在)\s*)*(?:(git\s*commit|提交)(?:\s*[\w./-]+\.[\w-]+)?\s*(?:并且|并|然后|后再|再|和|&&)\s*)?(?:git\s+push|推送)(?:\s*(?:(?:本|当前|当前本)(?:会话|话题)(?:的)?(?:修改|变更|改动|成果|提交)(?:的资源和文件)?|[\w./-]+\.[\w-]+))?$/i.exec(
        clause,
      )
    if (push) {
      if (/(?:^|[\s送交])\/|\.{2}\/|\\/.test(clause)) {
        noPush = true
        continue
      }
      wantsPush = true
      if (push[1] || /(?:会话|话题)的?(?:修改|改动|变更|成果)/i.test(clause)) wantsCommit = true
      named.forEach((p) => commitFiles.add(p))
      continue
    }
    if (
      edit.test(clause) &&
      !/^(?:修改|更新|同步)(?:后|前|过|完成|记录|说明|历史|失败|权限|能力|时|成功|结果)/.test(clause)
    ) {
      targets.forEach((p) => write.add(p))
      named.forEach((p) => files.add(p))
      if (/^(只|仅)/.test(clause) && named.length) only = true
    }
    if (
      commit.test(clause) &&
      !/(?:[?？]|(?:了吗|吗|呢|么)$|失败|能力|历史|记录|权限|通道|示例|报错|指令|命令|说明|规范|功能|流程|按钮|是什么意思|如何|为什么|只读|已完成)/.test(
        clause,
      )
    ) {
      // A command with flags (including --dry-run) cannot be replayed as a plain commit.
      if (/\s-\S/.test(clause) || (!named.length && /(?:指定|单独|仅|只|这个文件|该文件|以下文件|[./\\])/.test(clause))) {
        noCommit = true
        continue
      }
      if (
        !named.length &&
        !/(?:提交|commit)\s*(?:git|代码|文件|本地|改动|修改|变更|更新|一下|到本地|刚才|本轮|本次|上轮|上一轮|之前|这次|上次|当前|结果|成果|changes?|it|these|the|$)/i.test(
          clause,
        )
      )
        continue
      // Never turn a path we could not parse into a blanket grant.
      if (
        /(?:^|[^\w./-])(?:\/|[\u4e00-\u9fff]+\/|[a-zA-Z]:[\\/])/.test(clause) ||
        /\.{2}\/|(?:提交|commit)\s*(?:了|过|已经|到(?!本地)|后|前|时|的|会|能|应该|需要|如何|是否|目前|还|被)/i.test(
          clause,
        )
      ) {
        noCommit = true
        continue
      }
      wantsCommit = true
      named.forEach((p) => commitFiles.add(p))
    }
  }
  const followup =
    wantsCommit &&
    !write.size &&
    !files.size &&
    clauses.every(
      (line) => !line || commit.test(line) || /^(?:核对|检查|查看|确认|上次|刚才|上一个任务)/.test(line),
    )
  return {
    readOnly,
    noCommit,
    noPush,
    push: wantsPush && !noPush && !readOnly,
    followup,
    commit: wantsCommit && !noCommit && !readOnly,
    facts: readOnly ? [] : [...write].filter((p) => !denied.has(p)),
    denied: [...denied],
    only: only ? [...files] : null,
    commitFiles: [...commitFiles],
  }
}

export type OperationIntent = ReturnType<typeof operationIntent>
export function permittedFile(intent: OperationIntent, path: string) {
  return (
    !intent.readOnly &&
    !intent.denied.some((p) => p.toLowerCase() === path.toLowerCase()) &&
    (!intent.only || intent.only.includes(path))
  )
}
