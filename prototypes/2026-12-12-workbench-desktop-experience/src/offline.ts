// Offline transport only. The full workbench preview never imports these fixtures.
import { computed, ref } from 'vue'
import type {
  MergeRequestSources,
  MergeRequestSourceSelection,
  MergeRequestPage,
  MergeRequestBaseDetail,
  MergeRequestDetailUpdate,
} from '@/services/workbench-merge-requests'
import type { IssueSources, IssuePage, IssueDetail } from '@/services/workbench-issues'
import type { IssueRoundMatch } from '@/services/workbench-issue-lifecycle'
import { activeProject, projects, specs, matches, filters, notify, view } from './state'

export const homeName = (home: { name?: string; root: string }) =>
  home.name || home.root.split(/[/\\]/).filter(Boolean).at(-1) || home.root
export const expired = ref(false)
export const dshWorkbenchPanel = ref(false)
export const lastWorkbenchRoute = ref('/workbench')
export class ApiError extends Error {}
export const errorMessage = (cause: unknown) => String(cause)
class ProjectFieldError extends Error {
  constructor(
    readonly field: 'path' | 'name',
    message: string,
  ) {
    super(message)
  }
}
export const errorFeedback = (cause: unknown) => ({
  message: cause instanceof Error ? cause.message : '保存失败',
  field: cause instanceof ProjectFieldError ? cause.field : undefined,
})
export const useWorkbench = () => ({
  liveChangeConnection: ref<AbortSignal>(),
  saving: ref(false),
  submit: saveProject,
})

async function saveProject(form: { projectId?: string; name?: string; rootPath: string; active?: boolean }) {
  const name = form.name?.trim()
  const root = form.rootPath.trim().replace(/[/\\]+$/, '')
  const id = Number(form.projectId)
  if (view.page !== 'projects' || (view.id >= 0 && view.id !== id)) {
    throw new Error('当前工程已变更，请重新打开表单。')
  }
  if (form.projectId && !name) throw new ProjectFieldError('name', '请填写项目名称')
  if (!/^(?:[/]|[a-z]:[/\\]|\\\\)/i.test(root)) throw new ProjectFieldError('path', '请填写本机绝对路径')
  if (projects.some((p) => p.id !== id && p.root === root))
    throw new ProjectFieldError('path', '这个目录已登记')
  const slug = root.split(/[/\\]/).pop()!
  const data = { root, name: name || slug, active: form.active ?? true }
  if (form.projectId) Object.assign(projects[id], data)
  else {
    projects.push({
      ...data,
      slug,
      branch: 'main',
      archived: false,
      missing: false,
      icon: projects[6].icon,
      id: projects.length,
    })
    filters.projectGroup = '当前工程'
    filters.projectSearch = ''
  }
  notify('示例工程已保存')
  return { projectId: form.projectId ?? String(projects.length - 1) }
}
export const useProjectScope = () => ({
  projectId: computed(() => activeProject.value?.id.toString()),
  projectName: computed(() => activeProject.value?.name),
})

type Query = {
  page?: number
  sourceId?: string
  repositoryId?: string
  number?: number
  section?: string
  state?: string
  status?: string
  query?: string
  order?: string
  selected?: MergeRequestSourceSelection[]
}

// Exercise the shared Issue reader's snapshot and retry states without a network request.
const longIssueReads = new Map<string, number>()
const longIssueBody = [
  '## 复现条件',
  '在小窗口内打开工单列表，保留当前工程、状态与搜索条件。切换到第二页，打开一条带有多段说明的记录。',
  '## 操作步骤',
  '1. 在预览中滚动到最后一段，确认仍能查看标题和关闭入口。\n2. 切换到原文查看换行，再回到预览。\n3. 点击重新核对，遇到连接中断后重试读取。',
  '## 当前表现',
  '当页面按正文高度整体伸展，标题与底部操作会离开可视范围。关闭详情后还需要重新寻找原先的条目。',
  '## 预期行为',
  '正文可独立滚动。读取短暂失败时，保留上次成功读取的内容并提示重试。恢复后继续显示同一条记录。',
  '## 返回列表',
  '关闭详情后应保留原来的仓库、状态、页码和搜索条件。键盘焦点回到刚才的工单，方便继续查看下一条。',
].join('\n\n')

let selected: MergeRequestSourceSelection[] = []
let revision = 1
const timestamp = (day: number, hour: number) => new Date(Date.UTC(2026, 11, day, hour)).toISOString()

export async function apiRequest(
  path: string,
  { body = {}, signal }: { body?: Query; signal?: AbortSignal } = {},
) {
  signal?.throwIfAborted()
  const sources = projects
    .filter((p) => p.active && !p.archived)
    .map(({ id, name, slug }) => ({
      id: String(id),
      projectId: String(id),
      projectName: name,
      platform: id % 2 ? ('github' as const) : ('gitlab' as const),
      origin: id % 2 ? 'github.example.invalid' : 'gitlab.example.invalid',
      slug: 'workbench/' + slug,
      url: '',
      basis: 'remote' as const,
    }))
  if (path === '/api/issues/sources') return { sources, warnings: [] } satisfies IssueSources
  if (path === '/api/merge-requests/sources') {
    if (body.selected) {
      selected = body.selected
      revision++
    }
    return {
      revision,
      repositories: sources.map((s) => ({ ...s, included: true })),
      projects: sources.map((s) => ({
        projectId: s.id,
        name: s.projectName,
        candidates: [
          { repositoryId: s.id, remote: 'origin', basis: 'origin', selected: false, default: true },
          ...sources
            .filter((r) => r.id !== s.id && r.id === '0')
            .map((r) => ({
              repositoryId: r.id,
              remote: 'upstream',
              basis: 'manual' as const,
              selected: selected.some((v) => v.projectId === s.id && v.repositoryId === r.id),
              default: false,
            })),
        ],
      })),
    } satisfies MergeRequestSources
  }
  const repository = sources.find((s) => s.id === (body.sourceId ?? body.repositoryId))
  if (!repository) throw new Error('未找到示例仓库')
  const identity = repository.origin
  const id = Number(repository.id)
  const spec = specs.find((s) => s.project === id)
  if (path === '/api/issues/lifecycle') {
    const number = body.number
    const linked = spec && number === 386 - id
    return {
      scope: null,
      summary: linked
        ? {
            issue: {
              platform: repository.platform,
              origin: identity,
              repositoryId: id,
              issueId: number,
              number,
            },
            round: '1',
            url: '',
            state: 'doing',
            readAt: timestamp(12, 6),
            version: '1',
            pending: false,
          }
        : null,
      outcome: null,
      specId: linked ? String(spec.id) : null,
      adoptedAvailable: false,
      projectId: repository.projectId,
      problem: null,
    } satisfies IssueRoundMatch
  }
  const topic = spec?.title ?? projects[id].name
  if (path === '/api/issues/page' || path === '/api/issues/detail') {
    const items = [
      ['无法分配的联系人缺少具体原因', '跨日退款显示日期与流水不一致', '已读会话仍显示未读角标'][id] ||
        topic + '的边界处理',
      topic + '需要保留操作记录',
      '完善' + topic + '的空状态提示',
      '长工单阅读后返回列表时丢失位置',
    ].map((title, i) => ({
      number: 386 - id - i * 10,
      title,
      status: i === 2 ? ('closed' as const) : ('open' as const),
      labels: [i ? '体验优化' : '缺陷', topic],
      updatedAt: timestamp(12, 6 - i),
      url: null,
      body:
        i === 3
          ? longIssueBody
          : '## 问题描述\n\n' + title + '。\n\n## 预期行为\n\n' + (spec?.goal ?? '保留现有数据和操作入口。'),
    }))
    if (path.endsWith('/detail')) {
      const item = items.find((x) => x.number === body.number)
      if (!item) return { identity, issue: { code: 'notFound', scope: 'item', message: '示例工单不存在' } }
      if (item.number === items[3].number) {
        const count = (longIssueReads.get(repository.id) ?? 0) + 1
        longIssueReads.set(repository.id, count)
        if (count === 2)
          return { identity, issue: { code: 'network', message: '示例连接中断，请重试读取。' } }
      }
      return { ...item, identity } satisfies IssueDetail
    }
    const filtered = items.filter(
      (x) =>
        (body.state === 'all' || body.state === x.status) &&
        matches(x.title + x.body + '#' + x.number, body.query ?? ''),
    )
    const page = body.page ?? 1
    const pageSize = 2
    return {
      identity,
      items: filtered.slice((page - 1) * pageSize, page * pageSize),
      nextPage: page * pageSize < filtered.length ? page + 1 : null,
      incomplete: false,
    } satisfies IssuePage
  }
  const items = (['open', 'merged', 'closed'] as const).map((status, i) => ({
    number: 142 - id - i * 10,
    title: ['完善' + topic + '的交互与测试', '补充' + topic + '的验收示例', '调整' + topic + '的操作提示'][i],
    author: ['陈可', '林遥', '周岚'][(id + i) % 3],
    createdAt: timestamp(5 - i, id),
    updatedAt: timestamp(12 - i, 6 - id),
    status,
    draft: false,
    url: null,
  }))
  if (path === '/api/merge-requests/page')
    return {
      identity,
      items: items.filter(
        (x) =>
          (body.status === 'all' || body.status === x.status) && (!body.number || body.number === x.number),
      ),
      nextPage: null,
      readAt: timestamp(12, 7),
    } satisfies MergeRequestPage
  if (path === '/api/merge-requests/detail') {
    const item = items.find((x) => x.number === body.number)!
    const version = '1'
    if (body.section === 'base')
      return {
        ...item,
        identity,
        version,
        description: spec?.goal ?? topic,
        descriptionAvailable: true,
        sourceBranch: 'feature/' + projects[id].slug,
        targetBranch: 'main',
        historyAvailable: true,
      } satisfies MergeRequestBaseDetail
    return {
      identity,
      number: item.number,
      version,
      signal:
        body.section === 'review'
          ? { status: 'approved', message: '已通过评审' }
          : { status: 'passing', message: '检查通过' },
      historicalCi: [],
    } satisfies MergeRequestDetailUpdate
  }
  throw new Error('离线原型没有该请求的示例数据')
}
