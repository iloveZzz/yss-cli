import { evidenceDisplay, type DemoState } from './model'

export const stageStatusLabels = {
  verified: '已核实',
  review: '需复核',
  pending: '待核实',
  excluded: '不适用',
} as const

export type StageEvidence = {
  id: string
  label: string
  status: keyof typeof stageStatusLabels
  detail: string
  icon: 'spec' | 'merge' | 'verification' | 'issue'
}

export function stageEvidence(state: DemoState): StageEvidence[] {
  const { current } = state
  const hasLegacyEvidence = Boolean(current.branchSync)
  const materialStatus = hasLegacyEvidence ? 'review' : 'verified'
  const implementationStatus = hasLegacyEvidence || current.phase === 'todo' ? 'pending' : 'verified'
  const verificationStatus = state.observed === 'valid' ? 'verified' : state.observed === 'invalid' ? 'review' : 'pending'
  return [
    {
      id: 'research', label: '调研', status: materialStatus, icon: 'spec',
      detail: hasLegacyEvidence ? '现状调查记录可查，等待核对本轮采用版本。' : '已核对联系人导出的现有数据范围与权限。',
    },
    {
      id: 'analysis', label: '分析', status: materialStatus, icon: 'spec',
      detail: hasLegacyEvidence ? '本机分析记录待复核。' : '已核对导出范围和操作者权限。',
    },
    {
      id: 'specification', label: '规格', status: materialStatus, icon: 'spec',
      detail: `联系人导出 ${current.specVersion} · AC-03、AC-04`,
    },
    {
      id: 'prototype', label: '原型', status: materialStatus, icon: 'spec',
      detail: hasLegacyEvidence ? '原型与采用的规格版本待核对。' : '已核对导出发起和结果查看路径。',
    },
    {
      id: 'handoff', label: '交接', status: 'excluded', icon: 'spec',
      detail: '本轮目标未约定独立交接。',
    },
    {
      id: 'implementation', label: '实施', status: implementationStatus, icon: 'merge',
      detail: implementationStatus === 'verified' ? '目标分支已包含候选提交，检查通过。' : '等待登记本轮候选和检查凭据。',
    },
    {
      id: 'verification', label: '验证', status: verificationStatus, icon: 'verification',
      detail: hasLegacyEvidence && state.observed === 'waiting'
        ? '本机验收环境未就绪，等待本轮验收记录。'
        : evidenceDisplay[state.observed].detail,
    },
    {
      id: 'delivery', label: '交付', status: current.phase === 'done' ? 'verified' : 'pending', icon: 'issue',
      detail: current.phase === 'done' ? '原工单保留本轮结案及验收引用。' : '按本轮约定的终点核对交付。',
    },
  ]
}
