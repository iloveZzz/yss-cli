export type DocumentKind = 'wiki' | 'spec' | 'archive' | 'engineering' | 'attachment' | 'prototype'

export interface Reference {
  label: string
  page: string
  section?: string
  note?: string
}

export interface Section {
  id: string
  title: string
  paragraphs?: string[]
  links?: Reference[]
  notice?: string
  columns?: string[]
  rows?: string[][]
}

export interface WikiDocument {
  id: string
  title: string
  path: string
  kind: DocumentKind
  summary?: string
  date?: string
  repository?: 'api' | 'web'
  sections?: Section[]
  failure?: 'missing' | 'denied'
  registered?: boolean
}

export const kindLabels: Record<DocumentKind, string> = {
  wiki: 'Wiki',
  spec: '主规格',
  archive: '历史资料',
  engineering: '工程文档',
  attachment: '原件',
  prototype: '交互原型',
}

export const wikiTopics: { id: string; title: string; summary: string; pages: Reference[] }[] = [
  {
    id: 'topic-scope', title: '一期范围', summary: '查一期的业务边界、验收口径和后续事项。',
    pages: [
      { label: '一期 MVP 主规格', page: 'scope' },
      { label: '待确认问题与资料差异', page: 'questions' },
    ],
  },
  {
    id: 'topic-design', title: '业务与设计', summary: '查业务对象、设计规则和现有原型。',
    pages: [
      { label: '业务概念与对象关系', page: 'domain' },
      { label: '业务原型与规则核对', page: 'interaction' },
    ],
  },
  {
    id: 'topic-evidence', title: '依据与工程', summary: '回看确认记录，核对数据模型与工程来源。',
    pages: [
      { label: '来源与归档说明', page: 'sources' },
      { label: '数据模型', page: 'models' },
    ],
  },
]

export const documents: WikiDocument[] = [
  {
    id: 'index', title: 'SCRM 产品知识库', path: 'wiki/index.md', kind: 'wiki', date: '2026-11-29',
    summary: '汇总一期范围、业务对象、专题决断和工程来源。阅读规则时，沿引用打开采用的规格、确认记录或对应工程文档。',
    sections: [
      { id: '主题入口', title: '主题入口' },
      ...wikiTopics.map(topic => ({ id: topic.id, title: topic.title, paragraphs: [topic.summary] })),
      { id: '最近一次知识更新', title: '最近一次知识更新', paragraphs: [
        '2026-11-29 · 跟进质检移出一期，顺延后续版本。销售设置、待确认问题、原型说明和数据模型页保留了此次调整的出处。',
      ], links: [
        { label: '查看本次确认记录', page: 'sources', section: '跟进质检范围变更' },
        { label: '查看待确认问题与资料差异', page: 'questions' },
      ] },
    ],
  },
  {
    id: 'scope', title: '一期 MVP 主规格', path: 'wiki/scope.md', kind: 'spec', date: '2026-11-23', registered: true,
    summary: '一期业务范围与验收入口。专题细节沿原 Spec 和确认记录回查。',
    sections: [
      { id: '一期范围', title: '一期范围', paragraphs: ['本示例展示联系人、机会、患者档案与就诊的关联入口。销售设置的业务调整见专题规则。'], links: [
        { label: '业务概念与对象关系', page: 'domain', section: '业务对象关系' },
        { label: '来源与归档说明', page: 'sources' },
      ] },
      { id: '专题资料', title: '专题资料', links: [
        { label: '销售设置 Spec', page: 'sales', section: '跟进质检已移出一期' },
        { label: '业务原型与规则核对', page: 'interaction' },
      ] },
    ],
  },
  {
    id: 'domain', title: '业务概念与对象关系', path: 'wiki/domain.md', kind: 'wiki',
    summary: '描述业务对象归属，并保留早期口径的更正依据。',
    sections: [
      { id: '业务对象关系', title: '业务对象关系', columns: ['业务对象', '采用的关系口径'], rows: [
        ['联系人', '分别关联销售机会和患者档案'],
        ['销售机会', '每条机会归属一个联系人'],
        ['患者档案', '关联适用的就诊记录'],
      ], links: [
        { label: '11 月 14 日最终澄清 C01', page: 'decision', section: '已确认规则', note: '归档原文' },
      ] },
      { id: '旧结论的替代', title: '旧结论的替代', paragraphs: ['历史方案中的「机会直接关联患者」已由后续确认修订，旧记录继续保留原日期。'], links: [
        { label: '资料差异及替代说明', page: 'questions', section: '资料差异' },
      ] },
    ],
  },
  {
    id: 'interaction', title: '业务原型与规则核对', path: 'wiki/prototype.md', kind: 'wiki',
    summary: '用交互说明和既有原型核对页面动作、范围与模拟边界。',
    sections: [
      { id: '跟进与通知', title: '跟进与通知', paragraphs: ['本轮沿用跟进与通知入口。跟进质检已移出一期，原型说明同步记录了此次范围变化。'], links: [
        { label: '销售设置 Spec', page: 'sales', section: '跟进质检已移出一期' },
        { label: '已有交互原型入口', page: 'preview' },
      ] },
    ],
  },
  {
    id: 'models', title: '数据模型', path: 'wiki/data-model.md', kind: 'wiki', date: '2026-11-29',
    summary: '知识页保留产品交接基线，同时链接后端工程维护的数据模型。',
    sections: [
      { id: '版本与适用范围', title: '版本与适用范围', columns: ['资料', '日期', '口径及用途'], rows: [
        ['产品冻结基线', '2026-11-16', '72 表 · 产品交接'],
        ['Wiki 更新记录', '2026-11-29', '133 表 · 跟进质检移出后所记口径'],
        ['后端工程说明', '2026-11-27', '135 表 · 该说明书覆盖的口径'],
      ], links: [
        { label: '后端工程模型', page: 'backend', section: '资料与工程事实', note: '已绑定 · scrm-backend' },
        { label: '历史基线工作簿', page: 'workbook', note: '产品交接原件 · XLSX' },
      ], notice: '各行保留其资料的日期和适用范围。打开原文继续核对采用版本。' },
      { id: '工程联调依据', title: '工程联调依据', links: [
        { label: '桌面前端联调记录', page: 'frontend', section: '验证范围', note: '演示初始状态为未绑定' },
        { label: '查阅资料差异', page: 'questions', section: '资料差异' },
      ] },
    ],
  },
  {
    id: 'sources', title: '来源与归档说明', path: 'wiki/sources.md', kind: 'wiki', date: '2026-11-29',
    summary: '按实际确认记录和采用时点追溯专题规则。文档引用可打开相应 Spec 或归档原文。',
    sections: [
      { id: '跟进质检范围变更', title: '跟进质检范围变更', paragraphs: [
        '2026-11-29 确认将跟进质检移出一期，顺延后续版本。该记录关联销售设置 Spec、原型说明及待考虑事项。',
      ], links: [
        { label: '销售设置 Spec', page: 'sales', section: '跟进质检已移出一期', note: '11 月 29 日修订' },
        { label: '业务原型与规则核对', page: 'interaction', section: '跟进与通知' },
        { label: '待确认问题与资料差异', page: 'questions', section: '后续专题' },
      ] },
      { id: '历史确认与原件', title: '历史确认与原件', links: [
        { label: '11 月 14 日最终澄清', page: 'decision', section: '已确认规则', note: '原始确认记录 · 归档' },
        { label: '历史基线工作簿', page: 'workbook' },
      ] },
      { id: '引用异常示例', title: '引用异常示例', links: [
        { label: '已移动的旧链接', page: 'old-file' },
        { label: '原文中的旧章节', page: 'decision', section: '旧版关系图' },
        { label: '当前权限不可读的材料', page: 'restricted' },
      ] },
    ],
  },
  {
    id: 'questions', title: '待确认问题与资料差异', path: 'wiki/open-questions.md', kind: 'wiki',
    summary: '按当前适用范围保留后续事项，并说明历史资料与当前规则的差异。',
    sections: [
      { id: '后续专题', title: '后续专题', paragraphs: ['跟进质检顺延后续版本。本轮查看以 11 月 29 日的确认及销售设置章节为依据。'], links: [
        { label: '跟进质检范围变更', page: 'sources', section: '跟进质检范围变更' },
        { label: '销售设置 Spec', page: 'sales', section: '跟进质检已移出一期' },
      ] },
      { id: '资料差异', title: '资料差异', paragraphs: ['历史原件与当前工程说明可能对应不同版本和效力。打开各自的引用位置核对。'], links: [
        { label: '数据模型版本与适用范围', page: 'models', section: '版本与适用范围' },
      ] },
    ],
  },
  {
    id: 'sales', title: '销售设置 Spec', path: 'docs/spec/2026-11-25-sales-settings/2026-11-25-sales-settings-spec.md', kind: 'spec',
    date: '2026-11-29', registered: true, summary: '一期销售设置范围变更的演示正文。',
    sections: [
      { id: '跟进质检已移出一期', title: '跟进质检已移出一期', paragraphs: ['2026-11-29 · 跟进质检及未通过提醒顺延后续版本。此处为当前示例的引用目标。'], links: [
        { label: '回看原确认记录', page: 'sources', section: '跟进质检范围变更' },
      ] },
    ],
  },
  {
    id: 'decision', title: '11 月 14 日最终澄清', path: 'archives/business-analysis-2026-11-16/business/2026-11-14-数据库业务规则澄清.md', kind: 'archive',
    date: '2026-11-14', summary: '按确认当日保存的历史资料。',
    sections: [
      { id: '已确认规则', title: '已确认规则', paragraphs: ['C01 · 机会归属联系人，分别核对患者档案及就诊记录的关联。'], links: [
        { label: '回看 Wiki 对象关系', page: 'domain', section: '业务对象关系' },
      ] },
    ],
  },
  {
    id: 'backend', title: '后端工程模型', path: 'docs/database/README.md', kind: 'engineering', repository: 'api',
    date: '2026-11-27', summary: '已绑定工程中的原文示例，保留读取资料自身的版本。',
    sections: [
      { id: '资料与工程事实', title: '资料与工程事实', columns: ['记录', '版本', '采用范围'], rows: [
        ['全量工程模型说明书', '2026-11-27', '135 表 · 原文记录'],
        ['历史基线工作簿', '2026-11-16', '72 表 · 产品交接快照'],
      ], links: [
        { label: '返回 Wiki 的版本对照', page: 'models', section: '版本与适用范围' },
      ] },
    ],
  },
  {
    id: 'frontend', title: '桌面前端联调记录', path: 'docs/verification/api-integration.md',
    kind: 'engineering', repository: 'web', summary: '工程绑定后可访问的原文示例。',
    sections: [
      { id: '验证范围', title: '验证范围', paragraphs: ['此页用于核对已记录的调用和验证范围。工程示例与 Wiki 资料分别按其原出处打开。'] },
    ],
  },
  { id: 'workbook', title: '历史基线工作簿', path: 'outputs/scrm-database-20261116-gap-closure/医疗SCRM一期数据库设计说明书-需求补齐版.xlsx', kind: 'attachment', date: '2026-11-16',
    summary: '产品侧冻结基线，保留原件路径与文件类型。' },
  { id: 'preview', title: '销售设置交互原型', path: 'prototypes/contacts/dist/sales-settings.html', kind: 'prototype',
    summary: '演示已有工作台原型入口的交接。' },
  { id: 'old-file', title: '已移动的旧链接', path: 'archives/business/旧流程说明.md', kind: 'archive', failure: 'missing' },
  { id: 'restricted', title: '受限工程材料', path: 'private/工程核对记录.md', kind: 'engineering', failure: 'denied' },
]

// 演示密集引用、同名页面和孤立文档。所有演示引用在正文均可回源。
const examples = ['联系人与公海', '患者与诊疗流程', '权限与企微', '设计历史', '业务词汇', '数据模型基线与工程生成物核对记录', '验证记录', '验证记录']
examples.forEach((title, index) => {
  const id = 'example-' + index
  const topic = wikiTopics[index % 3]
  topic.pages.push({ page: id, label: title })
  const links = index === 0 ? [{ page: 'workbook', label: '历史基线' }] : []
  documents.push({
    id, title, path: 'wiki/' + topic.id + '/' + id + '.md', kind: 'wiki',
    sections: [{ id: '说明', title: '说明', paragraphs: [topic.summary], links }],
  })
})
export const directory = ['index', ...wikiTopics.flatMap(topic => topic.pages.map(page => page.page))]
export const searchablePages = documents.filter(doc => directory.includes(doc.id))
const pairs = new Set<string>()
const pair = (a: string, b: string) => [a, b].sort().join('/')
for (const doc of searchablePages) {
  for (const link of doc.sections?.flatMap(section => section.links ?? []) ?? []) {
    if (directory.includes(link.page) && doc.id !== link.page) pairs.add(pair(doc.id, link.page))
  }
}
const linked = searchablePages.slice(0, -1)
for (let offset = 1; offset <= 7; offset++) {
  linked.forEach((doc, index) => {
    const target = linked[(index + offset) % linked.length]
    const key = pair(doc.id, target.id)
    if (pairs.size >= 64 || pairs.has(key)) return
    pairs.add(key)
    const section = doc.sections![0]
    section.links ??= []
    section.links.push({ page: target.id, label: target.title })
  })
}
export const wikiReferences = searchablePages.flatMap(doc =>
  (doc.sections ?? []).flatMap(section =>
    (section.links ?? []).map(link => ({ link, citingPage: doc, citingSection: section })),
  ),
)
export const repositories = [
  { id: 'api', name: 'scrm-backend', label: '后端工程' },
  { id: 'web', name: 'scrm-frontend', label: '桌面前端' },
] as const

export function repositoryName(id?: WikiDocument['repository']) {
  return repositories.find(repo => repo.id === id)?.name ?? 'pd-spec'
}
