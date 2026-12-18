import type { ProjectReadiness } from '@yss/protocol/contracts/bot-project-readiness'
import type { SetupScenarioCatalogItem } from '@/services/workbench-bots'

export const rndScenario = 'channel-rnd-delivery'
export const homeRoles = ['spec', 'backend', 'frontend'] as const
export const roleLabel: Record<string, string> = {
  spec: 'Spec', backend: 'Java 后端', frontend: 'Vue 前端', test: '测试', review: '审查', maintain: '运维', deploy: '部署',
}

// Keep the last path segment visible as the suggested repository name changes.
function showFolder(input: HTMLInputElement) {
  if (input !== document.activeElement) input.scrollLeft = input.scrollWidth
}
const folderObservers = new WeakMap<HTMLInputElement, ResizeObserver>()
export const vFolderEnd = {
  mounted(input: HTMLInputElement) {
    const observer = new ResizeObserver(() => showFolder(input))
    observer.observe(input)
    folderObservers.set(input, observer)
  },
  updated: showFolder,
  unmounted(input: HTMLInputElement) {
    folderObservers.get(input)?.disconnect()
    folderObservers.delete(input)
  },
}

export function projectPath(parent: string, name: string) {
  const base = parent.trim()
  if (!base || !name.trim()) return ''
  return base.replace(/[\\/]+$/, '') + (base.includes('\\') ? '\\' : '/') + name.trim()
}
export function parentPath(path: string) {
  const parent = path.trim().replace(/[^\\/]+[\\/]*$/, '')
  return /^(?:[A-Za-z]:)?[\\/]$/.test(parent) ? parent : parent.replace(/[\\/]+$/, '')
}

export function recommendation(scenario: SetupScenarioCatalogItem) {
  if (scenario.id === 'spec-analyst' || scenario.id === 'spec-prototyper') return '规格工程'
  if (scenario.cliProfile === 'backend') return 'Java 后端工程'
  if (scenario.cliProfile === 'frontend') return 'Vue 3 前端工程'
  return ''
}

export function readinessLabel(row: ProjectReadiness, includeDirectory = true) {
  const directory = { missing: '目录不存在', empty: '空目录', metadata: '仅元数据', populated: '已有内容', unavailable: '目录不可用' }
  const git = { none: '未初始化', unborn: '待首次提交', empty: '空基线', ready: '就绪', nested: '位于父仓', manual: '待处理' }
  const yss = { none: '未接入', installed: '已安装', mismatch: '角色不匹配', invalid: '安装异常', recovery: '待恢复' }
  const app = { none: '无应用', ddd7: '七模块 DDD', ddd: '六模块 DDD', mvc: 'MVC', vue: 'Vue', other: '已有应用' }
  return [
    includeDirectory && row.directory && directory[row.directory],
    row.git && 'Git ' + git[row.git],
    row.yss && 'YSS ' + (row.profile ? row.profile + ' ' : '') + yss[row.yss],
    row.application && app[row.application],
    row.cli === 'legacy' ? 'CLI 需升级' : row.cli === 'missing' ? '未找到 CLI' : '',
  ].filter(Boolean).join(' · ')
}
