export const avatars = [
  { shape: 'glasses', color: 'marine' },
  { shape: 'crop', color: 'indigo' },
  { shape: 'side-part', color: 'indigo' },
  { shape: 'updo', color: 'rust' },
  { shape: 'glasses', color: 'plum' },
  { shape: 'updo', color: 'teal' },
] as const
export const people = [
  {
    name: 'Spec',
    long: 'Spec 需求与规格助手',
    project: 'demosdk-spec',
    note: '已整理登录规格的验收条件',
    time: '19:24',
  },
  {
    name: 'Java 后端',
    long: 'Java 后端研发助手',
    project: 'demosdk-api',
    note: '登录接口的候选改动已就绪',
    time: '18:42',
  },
  { name: '前端开发', long: '前端开发助手', project: 'demosdk-web', note: '登录表单已补充错误提示', time: '17:16' },
  { name: '测试验收', long: '测试验收助手', project: 'demosdk-spec', note: '等待前后端提供同一版本', time: '昨天' },
  { name: '代码审查', long: '代码审查助手', project: 'demosdk-api', note: '已核对接口变更范围', time: '周五' },
  { name: '知识助手', long: '项目知识助手', project: 'demosdk-spec', note: '整理了项目术语与使用说明', time: '周四' },
]
export const channels = [
  {
    id: 'main',
    title: '测试啊 · 研发协作',
    topic: '话题 2',
    group: [0, 1, 2, 3],
    note: '上一轮只读，规格尚未写入',
    time: '19:35',
  },
  {
    id: 'team',
    title: '版本交付',
    topic: '联调进度',
    group: [0, 1, 2, 3],
    note: '两份候选改动等待核对',
    time: '18:42',
  },
  ...people.map((a, i) => ({
    id: 'person' + i,
    title: a.name,
    topic: i === 0 ? '登录规格' : a.name,
    group: [i],
    note: a.note,
    time: a.time,
  })),
]
export const scenarios = [
  { id: 'clarify', label: '澄清与写入', hint: '从只读答复准备写入' },
  { id: 'approval', label: '写入前询问', hint: '允许本次或拒绝' },
  { id: 'multiple', label: '多个待办', hint: '选择要接续的动作' },
  { id: 'readonly', label: '只读限制', hint: '保留草稿或仅作预览' },
  { id: 'revoked', label: '发送时权限变化', hint: '点击发送后权限收紧' },
  { id: 'partial', label: '部分写入', hint: '只重试未完成文件' },
  { id: 'unknown', label: '回执中断', hint: '先核对原操作' },
  { id: 'unchanged', label: '内容一致', hint: '对照现文，无需修改' },
  { id: 'team', label: '成员协作', hint: '区分候选、写回与验证' },
  { id: 'reading', label: '单聊长文', hint: '表格、路径与历史定位' },
  { id: 'empty', label: '新话题', hint: '空白对话与发送预览' },
  { id: 'changes', label: '跨工程变更', hint: '两个工程，22 个文件' },
  { id: 'versions', label: '历史版本', hint: '同名文件，两轮不同的改动' },
  { id: 'limits', label: '审阅受限', hint: '重读详情与模拟权限变化' },
  { id: 'stoppedFiles', label: '停止后保留变更', hint: '点击停止后查看已写入项' },
]
export const path = 'docs/spec/mock-login/mock-login-spec.md'
export const write = '请将模拟登录业务规格 v0.2 写入 ' + path + '，完成后回读核对。'
export const wiki = '请将模拟登录的范围同步到 wiki/scope.md。'
export const cases = [
  ['登录成功', '模拟账号与口令匹配', '进入首页，显示当前用户'],
  ['空值', '账号或密码为空', '指出缺失字段，保留其他输入'],
  ['凭据错误', '账号与口令不匹配', '留在登录页，提示重新输入'],
  ['会话保持', '登录后刷新首页', '仍显示当前用户'],
  ['退出登录', '退出后再次访问首页', '回到登录页，旧会话不可用'],
]
export const report = ['Spec', 'Java 后端', '前端开发', '测试验收'].map((name, i) => ({
  name,
  status: ['已写入', '候选已生成', '候选已生成', '等待联调'][i],
  desc: [
    '规格 v0.2 已写入并回读，包含 5 项验收条件。',
    '已在独立工作树准备登录和退出逻辑，尚未写回。',
    '已在独立工作树补充空值与错误提示，尚未写回。',
    '未取得同一版本的前后端环境，尚未实测。',
  ][i],
}))
export type Entry = {
  restricted?: number
  hasConfigWrite?: boolean
  access?: string
  project?: string
  model?: string
  requestedEdit?: boolean
  retry?: {
    quote: string
    delivery: string
    attachment: string
    source: string
    references: import('@/services/workbench-bots').BotComposerReference[]
  }
  q: string
  title: string
  text: string
  time: string
  tone?: string
  kind?: string
  who?: number
  proof?: string[]
  file?: string
  quote?: string
  attachment?: string
}
export const preview: Entry = {
  q: '确认',
  title: '未写入',
  tone: 'warn',
  kind: 'draft',
  time: '19:28',
  text: '已整理好模拟登录业务规格。本轮只读，文档仍是草稿，工程文件没有变化。',
  proof: ['Spec 接手了这条消息，按澄清处理。', '已读取规格目录，未调用写入工具。', '没有文件变更。'],
}
const answer: Entry = {
  q: '为什么没有写权限？',
  title: '已答复',
  kind: 'answer',
  time: '19:35',
  text: '上一条「确认」被识别为只读澄清，所以没有写入文件。',
  proof: [
    '助手上限为完全访问，工程为 demosdk-spec。',
    '上一轮按只读澄清处理，没有写入文件。',
    '本轮只查询原因，没有改变任何权限。',
  ],
}
export const team: Entry = {
  q: '模拟登录联调进展怎么样了？',
  title: '等待联调',
  tone: 'warn',
  kind: 'team',
  time: '18:42',
  text: '规格已写入，前后端各有一份候选改动。测试还没有拿到同一版本的环境。',
  proof: report.map((r) => r.name + ' · ' + r.desc),
}
export const written: Entry = {
  q: write,
  title: '已写入',
  tone: 'ok',
  kind: 'written',
  time: '19:37',
  text: '已新增模拟登录规格 v0.2，覆盖登录、会话保持和退出，共 5 项验收条件。',
  proof: ['核对 Spec、工程、文件路径和授权范围。', '已新建 ' + path + '。', '回读与待写入正文一致。未提交或推送。'],
}
export const long: Entry = {
  q: '帮我核对模拟登录的验收条件。',
  title: '已答复',
  kind: 'long',
  time: '19:24',
  text: '共整理出五个可以独立验证的场景，以下为建议的业务规格。',
}
export function initial(id: string): Entry[] {
  switch (id) {
    case 'changes':
      return [
        {
          q: '把单个附件上传上限提高到 20 MB，同步前后端、测试和帮助文档。',
          title: '已写入',
          kind: 'changes',
          who: 1,
          access: '完全访问',
          tone: 'ok',
          time: '19:42',
          project: 'demosdk-api、demosdk-web',
          text: '单个附件的上传上限已从 **10 MB 调整到 20 MB**。前端校验、服务端限制和帮助文档已同步，补充了边界测试。测试尚未运行。',
          proof: [
            '原工程写入完成，后端 5 项、前端 17 项均已回读。',
            '同名 README.md 按两个工程分别保留。未执行提交或推送。',
          ],
        },
      ]
    case 'versions':
      return [
        {
          q: '将前端上传上限从 5 MB 提到 10 MB。',
          title: '已写入',
          kind: 'previous',
          who: 2,
          tone: 'ok',
          time: '19:20',
          access: '完全访问',
          text: '前端单个附件大小上限已调整为 10 MB。',
          proof: ['当轮回读一致。下一轮再次编辑了同一文件。'],
        },
        {
          q: '改为 20 MB，补齐后端配置、测试和说明。',
          title: '已写入',
          kind: 'versions',
          who: 2,
          tone: 'ok',
          time: '19:30',
          access: '完全访问',
          text: '上限已调整为 **20 MB**。前端校验与后端配置已同步。',
          project: 'demosdk-web、demosdk-api',
          proof: ['同轮将上传限制从 10 MB 改到 15 MB，再到 20 MB。', '另一个文件修改后已恢复原样。净变化只计算六项。'],
        },
      ]
    case 'limits':
      return [
        {
          q: '检查上传限制并更新配置与说明。',
          title: '已写入',
          kind: 'limits',
          time: '19:41',
          access: '完全访问',
          text: '文件已写入。部分原轮内容不可用，行数仅统计有完整依据的文件。',
          proof: ['仅演示已获准查看的历史信息。正文缺失不影响原写入事实。'],
        },
      ]
    case 'stoppedFiles':
      return [
        {
          q: '调整上传配置，核对前端提示。',
          title: '执行中',
          kind: 'running',
          hasConfigWrite: true,
          who: 1,
          time: '19:40',
          access: '完全访问',
          text: '已更新后端配置，正在核对前端提示的修改来源。',
          proof: ['后端配置已回读。前端修改的版本不连续，未计入本轮，未重发。'],
        },
      ]
    case 'empty':
      return []
    case 'team':
      return [team]
    case 'reading':
      return [preview, answer, long]
    case 'multiple':
      return [
        {
          q: '确认',
          title: '需要选择',
          kind: 'choose',
          tone: 'warn',
          time: '19:35',
          text: '有两项工作等待处理。请选择这条「确认」指向哪一项。',
        },
      ]
    case 'unknown':
      return [
        {
          q: write,
          title: '结果待核对',
          tone: 'warn',
          kind: 'unknown',
          time: '19:35',
          text: '写入请求已受理，但回执中断。请先核对原操作，避免重复写入。',
        },
      ]
    case 'partial':
      return [
        {
          q: '写入登录规格，并同步 Wiki 范围。',
          title: '部分完成',
          tone: 'warn',
          kind: 'partial',
          time: '19:35',
          text: '规格已写入。Wiki 文件暂时被占用，未能同步。',
          proof: ['已写入并回读 ' + path, 'wiki/scope.md 写入失败，原文保留。'],
        },
      ]
    case 'unchanged':
      return [
        {
          ...written,
          title: '无需修改',
          kind: 'same',
          text: '现有文件与模拟登录规格 v0.2 内容一致，已核对，没有新增变更。',
          proof: ['已读取 ' + path, '内容一致，未调用写入工具。'],
        },
      ]
    case 'clarify':
      return [preview, answer]
    default:
      return [preview]
  }
}

export const docText = [
  '## 模拟登录业务规格',
  'v0.2　·　适用范围为本地演示工程',
  '### 目标与边界',
  '使用模拟账号走完登录、保持会话和退出登录的完整流程。注册、找回密码、锁定账号和生产部署均不在本次范围内。',
  '### 验收条件',
  ['| 场景 | 前提或操作 | 预期结果 |', '|---|---|---|', ...cases.map((r) => '| ' + r.join(' | ') + ' |')].join('\n'),
  '### 交接说明',
  '前端核对提示与导航，后端核对会话的创建和失效。测试在同一版本下逐项记录实际观察。任何一端尚未就绪时，保留未验证项。',
  '### 文件位置',
  '`' + path + '`',
].join('\n\n')

export const priorAnswer = [
  '## 为什么本轮没有写权限',
  '本轮没有写权限，是由会话环境决定的。工程文件没有变化。',
  '1. **当前权限档位是只读**　这一轮由默认成员处理澄清，只能查看工程文件。\n2. **本轮可用的工具**　可以读取目录和文件，没有调用写入工具。\n3. **权限按轮次核对**　上一条「确认」没有发起写入。浏览器的权限和工程文件的权限各自生效。',
  '## 仍未写入的目标（0 项变更）',
  '- `' + path + '`（v0.2 业务规格）',
  '## 下一步',
  '如需写入，请说明目标文件和本次要保存的内容。',
].join('\n\n')
export const answerText =
  '上一条「确认」按**只读澄清**处理，没有写入文件。\n\nSpec 的权限上限是**完全访问**，无需更改设置。准备写入后，核对文件路径再发送即可。'
