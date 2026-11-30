export const demo = {
  specTitle: '客户标签批量调整',
  specId: 'SP-6F28A8',
  specPath: 'docs/spec/customer-tags/customer-tags-spec.md',
  repository: 'commerce/spec',
  branch: 'yss-lifecycle',
  archiveName: 'workbench-2026-11-30.tar.gz',
  archivePath: 'D:\\Transfers\\workbench-2026-11-30.tar.gz',
  target: 'D:\\YSS\\workbench-from-mac',
  occupiedTarget: 'D:\\YSS\\workbench-existing',
  checkout: 'c42e6c1',
  oldCheckout: '91a5b70',
  evidence: 'commerce/api · CI #1682 · AC-03',
  evidenceDigest: 'd92a74e',
  round: 'G-02',
  nextRound: 'G-03',
} as const

export const projects = [
  {
    id: 'spec',
    name: 'commerce-spec',
    repository: 'commerce/spec',
    source: '/Users/demo/Projects/commerce-spec',
    path: 'D:\\Projects\\commerce-spec',
  },
  {
    id: 'backend',
    name: 'commerce-api',
    repository: 'commerce/api',
    source: '/Users/demo/Projects/commerce-api',
    path: 'D:\\Projects\\commerce-api',
  },
] as const

export const olderBackend = 'D:\\Projects\\commerce-api-older'
export type ProjectId = (typeof projects)[number]['id']

export interface RestoredWorkspace {
  directory: string
  backendPath: string
  olderCheckout: boolean
}

export type Device = 'mac' | 'windows'

export const deviceLabels: Record<Device, string> = { mac: 'Mac', windows: 'Windows' }
export type Decision = '确认' | '退回'

interface RecordContext {
  id: string
  device: Device
  round: string
  basedOn: number
  summary: string
}

export interface Report extends RecordContext {
  kind: 'report'
}

export interface DecisionRecord extends RecordContext {
  kind: 'decision'
  decision: Decision
}

export interface Resolution extends RecordContext {
  kind: 'resolution'
  decision: Decision
  candidates: [DecisionRecord, DecisionRecord]
}

export type ProgressRecord = Report | DecisionRecord | Resolution

export const initialReports: ProgressRecord[] = [
  { id: 'report-01', device: 'mac', round: demo.round, basedOn: 6, kind: 'report', summary: '已通过后端权限校验，待完成交互回归。' },
]
