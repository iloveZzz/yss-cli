import { diffArrays, diffWordsWithSpace } from 'diff'
import { docText, path, type Entry } from './data'

type Kind = '修改' | '新增' | '删除' | '改名'
export type Source = {
  repo: string
  path: string
  before: string | null
  after: string | null
  from?: string
  unavailable?: string
  retry?: boolean
  candidate?: string
}
export type Line = { n: number; value: string; parts?: { value: string; changed: boolean }[] }
export type Row = { left?: Line; right?: Line; same?: boolean; gap?: Row[] }
const api = 'demosdk-api',
  web = 'demosdk-web',
  spec = 'demosdk-spec'
const source = (
  repo: string,
  path: string,
  before: string | null,
  after: string | null,
  extra: Partial<Source> = {},
): Source => ({ repo, path, before, after, ...extra })
const config = (limit: number) =>
  [
    'server:',
    '  port: 8080',
    '',
    'spring:',
    '  application:',
    '    name: demosdk-api',
    '  servlet:',
    '    multipart:',
    '      enabled: true',
    '      max-file-size: ' + limit + 'MB',
    '      max-request-size: ' + (limit + 2) + 'MB',
    '',
    'storage:',
    '  region: local',
    '  public: false',
    '  compression: false',
    '  retry: 2',
    '  uploads:',
    '    verify: true',
    '    directory: uploads/',
    '    max-size-mb: ' + limit,
    '    allow-empty: false',
  ].join('\n')
const meta = (repo: string) =>
  source(
    repo,
    'README.md',
    '# 附件上传\n\n单个附件最大 10 MB。',
    '# 附件上传\n\n单个附件最大 20 MB。\n超出限制时请压缩文件。',
  )
const limitFile = (before: number, after: number) =>
  source(
    web,
    'src/lib/files/upload.ts',
    'const MB = 1024 * 1024\nexport const maxSize = ' +
      before +
      ' * MB\n\nexport const accepts = (size: number) => size <= maxSize',
    'const MB = 1024 * 1024\nexport const maxSize = ' +
      after +
      ' * MB\n\nexport const accepts = (size: number) => size <= maxSize',
  )
const guide = source(
  web,
  'docs/help/upload.md',
  null,
  '# 上传附件\n\n单个文件最大 **20 MB**。\n\n- 选择需要上传的附件。\n- 超出限制时请压缩或拆分文件后重试。',
)
const apiFiles = [
  source(api, 'bootstrap/src/main/resources/application.yml', config(10), config(20)),
  source(
    api,
    'infrastructure/src/main/java/files/UploadPolicy.java',
    'class UploadPolicy {\n    static final int LIMIT_MB = 10;\n}',
    'class UploadPolicy {\n    static final int LIMIT_MB = 20;\n}',
  ),
  source(
    api,
    'infrastructure/src/test/java/files/UploadLimitTest.java',
    null,
    'class UploadLimitTest {\n    @Test\n    void checksSize() {\n        assertTrue(accepts(20 * MB));\n        assertFalse(accepts(20 * MB + 1));\n    }\n}',
  ),
  source(
    api,
    'src/main/resources/messages.properties',
    'upload.max=附件不能大于 10 MB',
    'upload.max=单个附件最大 20 MB',
  ),
  meta(api),
]
const input = source(
  web,
  'src/components/form/AttachmentUpload.vue',
  '<template>\n  <FilePicker />\n  <small>最大 10 MB</small>\n</template>',
  '<template>\n  <FilePicker :max-size="maxSize" />\n  <small>单个附件最大 20 MB</small>\n</template>',
)
const webFiles = [
  limitFile(10, 20),
  input,
  guide,
  meta(web),
  source(web, 'src/lib/files/legacy-limit.ts', 'export const limit = 10', null),
  source(web, 'src/lib/files/size.ts', 'export const MB = 1024 * 1024', 'export const MB = 1024 * 1024', {
    from: 'src/lib/files/bytes.ts',
  }),
  source(
    web,
    'tests/files/upload.spec.ts',
    null,
    'it("允许 20 MB", () => {\n  expect(accepts(20 * MB)).toBe(true)\n})',
  ),
  source(web, 'src/locales/zh/upload.json', '{ "max": "最大 10 MB" }', '{ "max": "最大 20 MB" }'),
  source(web, 'src/locales/en/upload.json', '{ "max": "Up to 10 MB" }', '{ "max": "Up to 20 MB" }'),
  ...[
    'contacts/ContactNotes',
    'customers/CustomerFiles',
    'leads/ImportLeads',
    'teams/SharedDocs',
    'chat/ChatComposer',
    'tasks/TaskFiles',
    'orders/OrderForm',
    'reports/ReportAttachments',
  ].map((key) =>
    source(
      web,
      'src/components/business/' + key + '.vue',
      '<template>\n  <AttachmentUpload :limit-mb="10" />\n</template>',
      '<template>\n  <AttachmentUpload />\n</template>',
    ),
  ),
]
const large = Array.from({ length: 680 }, (_, i) => 'upload.clients[' + i + '].enabled=true').join('\n')
const specFile = source(spec, path, null, docText)
const samples: Record<string, Source[]> = {
  changes: [...apiFiles, ...webFiles],
  previous: [limitFile(5, 10)],
  versions: [
    apiFiles[0],
    apiFiles[2],
    apiFiles[4],
    ...webFiles.slice(0, 2),
    source(web, 'tests/fixtures/empty.txt', null, ''),
  ],
  limits: [
    source(api, 'config/upload.properties', large + '\nupload.max=10', large + '\nupload.max=20', { retry: true }),
    source(api, 'config/storage.yml', '', '', { unavailable: '原轮只保留片段，无法还原完整差异' }),
    source(web, 'assets/upload.png', null, '', { unavailable: '二进制文件，无文本行数' }),
    source(web, 'docs/private.md', '', '', { unavailable: '正文受限，仅可查看文件信息' }),
  ],
  stoppedFiles: [apiFiles[0]],
  written: [specFile],
  partial: [specFile],
  wiki: [
    source(spec, 'wiki/scope.md', '# 范围说明\n\n登录范围待确认。', '# 范围说明\n\n模拟登录，包括会话保持和退出。'),
  ],
  team: [
    specFile,
    source(
      api,
      'src/main/java/LoginController.java',
      null,
      'class LoginController {\n    Session login(User user) { return session.start(user); }\n    void logout() { session.close(); }\n}',
      { candidate: '后端候选 v1' },
    ),
    source(
      web,
      'src/views/Login.vue',
      '<LoginForm />',
      '<LoginForm required />\n<p v-if="error">请核对账号和密码</p>',
      { candidate: '前端候选 v1' },
    ),
  ],
}
function lines(text: string | null) {
  if (!text) return []
  const rows = text.split('\n')
  if (rows.at(-1) === '') rows.pop()
  return rows
}
function changeKind(file: Source): Kind {
  return file.from ? '改名' : file.before === null ? '新增' : file.after === null ? '删除' : '修改'
}
function compare(file: Source, kind = changeKind(file)) {
  const parts = file.unavailable ? [] : diffArrays(lines(file.before), lines(file.after))
  const rows: Row[] = []
  let a = 1,
    b = 1,
    add = 0,
    del = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!part.removed && !part.added) {
      const same = part.value.map((value) => ({ left: { n: a++, value }, right: { n: b++, value }, same: true }))
      const front = i === 0 ? 0 : 3,
        end = i === parts.length - 1 ? 0 : 3
      if (same.length > front + end + 1)
        rows.push(
          ...same.slice(0, front),
          { gap: same.slice(front, same.length - end) },
          ...same.slice(same.length - end),
        )
      else rows.push(...same)
      continue
    }
    const old = part.removed ? part.value : []
    const next = part.added ? part.value : parts[i + 1]?.added ? parts[++i].value : []
    add += next.length
    del += old.length
    for (let j = 0; j < Math.max(old.length, next.length); j++) {
      const left: Line | undefined = j < old.length ? { n: a++, value: old[j] } : undefined
      const right: Line | undefined = j < next.length ? { n: b++, value: next[j] } : undefined
      if (left && right) {
        const tokens = diffWordsWithSpace(left.value, right.value)
        left.parts = tokens.filter((t) => !t.added).map((t) => ({ value: t.value, changed: !!t.removed }))
        right.parts = tokens.filter((t) => !t.removed).map((t) => ({ value: t.value, changed: !!t.added }))
      }
      rows.push({ left, right })
    }
  }
  const name = file.path.split('/').at(-1)!
  const group = file.repo + (file.candidate ? ' · ' + file.candidate : '')
  return {
    ...file,
    kind,
    rows,
    add,
    del,
    name,
    group,
    id: group + '/' + file.path,
    dir: file.path.slice(0, -name.length).replace(/\/$/, ''),
  }
}
export type Change = ReturnType<typeof compare>
function visibleSources(entry: Entry) {
  const id = entry.hasConfigWrite
    ? 'stoppedFiles'
    : entry.kind === 'written' && entry.file === 'wiki/scope.md'
      ? 'wiki'
      : entry.kind || ''
  const level = entry.restricted ?? 0
  return (samples[id] ?? []).filter((file) => level < 2 || (level === 2 && file.repo === api))
}

export function visibleProjects(entry: Entry) {
  return [...new Set(visibleSources(entry).map((file) => file.repo))].join('、')
}

// A read-only follow-up in the demo refers to the preceding turn, never to the whole topic.
export function describePreviousTurn(entry?: Entry) {
  if (!entry) return '当前话题还没有可核对的上一轮记录。'
  if (entry.kind === 'limits')
    return entry.restricted === 3
      ? '上一轮的文件查看权限已收回。'
      : '上一轮的文件受查看权限限制。请在原轮清单中核对当前可见的文件。'
  if (entry.kind === 'team') return '上一轮只汇报了成员进展。请在「成员成果」中分别查看原工程与候选文件。'
  if (entry.kind === 'unknown') return '上一轮的写入回执中断，需先核对原操作。'
  const sources = visibleSources(entry)
  if (!sources.length) return '上一轮没有可列出的已确认变更。'
  const groups = [...new Set(sources.map((f) => f.repo))].map((repo) => {
    const files = sources.filter((f) => f.repo === repo)
    const first = files[0].path.split('/').at(-1)
    return repo + ' 的 ' + first + (files.length > 1 ? ' 等 ' + files.length + ' 个文件' : '')
  })
  const caveat =
    entry.kind === 'stoppedFiles'
      ? '来源待核对的修改未计入。'
      : entry.kind === 'partial'
        ? '未写入的 Wiki 不计入。'
        : ''
  return '上一轮变更涉及 ' + groups.join('、') + '。' + caveat + '可在原轮展开清单，点文件核对差异。'
}

export function filesFor(entry: Entry) {
  return visibleSources(entry).map((file) => {
    if (entry.restricted && !file.unavailable) {
      return compare(
        { ...file, before: null, after: null, unavailable: '正文权限已收紧，仅可查看文件信息', retry: false },
        changeKind(file),
      )
    }
    return compare(file)
  })
}
export function totals(files: Change[]) {
  const available = files.filter((f) => !f.unavailable)
  return {
    count: available.length,
    add: available.reduce((n, f) => n + f.add, 0),
    del: available.reduce((n, f) => n + f.del, 0),
  }
}
