import type { DemoState } from './model'

const ordinary = {
  title: '更新导出字段说明',
  paragraphs: ['核对导出字段的说明和示例。'],
}

const issueSources = [
  {
    key: 'github-184', platform: 'GitHub', id: '#184', title: '联系人导出验收',
    paragraphs: ['在预发布环境核对联系人数据范围和导出权限。', '验收范围为联系人导出规格 v1.2 的 AC-03、AC-04。'],
  },
  {
    key: 'gitlab-106', platform: 'GitLab', id: '#106', title: '联系人导出验收',
    paragraphs: ['核对原交付轮次在预发布环境的联系人导出结果。', '按联系人导出规格 v1.2 记录结果。'],
  },
  {
    key: 'gitlab-107', platform: 'GitLab', id: '#107', title: '联系人导出补验',
    paragraphs: ['在预发布环境使用本轮候选核对联系人导出。', '保存本轮采用的版本与验收记录。'],
  },
  {
    key: 'github-185', platform: 'GitHub', id: '#185', title: '联系人导出 · 研发推进',
    paragraphs: ['首次授权推进后由 YSS 创建。采用联系人导出规格 v1.2，跟踪导出实现及 AC-03、AC-04。'],
  },
  {
    key: 'github-186', platform: 'GitHub', id: '#186', title: '联系人导出后续验收',
    paragraphs: ['按新一轮范围与采用版本核对联系人导出验收。'],
  },
  {
    key: 'gitlab-108', platform: 'GitLab', id: '#108', title: '联系人导出 · 规格交接',
    paragraphs: ['本轮交付已确认的联系人导出规格、原型及验收说明。交接记录经核对后结案。'],
  },
  { key: 'github-92', platform: 'GitHub', id: '#92', ...ordinary },
  { key: 'gitlab-92', platform: 'GitLab', id: '#92', ...ordinary },
] as const

export function findIssueSource(platform: DemoState['platform'], id: string) {
  return issueSources.find(issue => issue.platform === platform && issue.id === id)
}

export function findIssueSourceByKey(key: string | null) {
  return issueSources.find(issue => issue.key === key)
}
