import { basename, dirname } from 'node:path'
import { sha256 } from '../../../protocol.js'

export interface ChannelHomeTarget {
  productLayout?: boolean
  profile?: boolean
  subpath?: string
  remoteUrl?: string
  localOnly?: boolean
  rootPath: string
  entryId: string
  role: 'spec' | 'backend' | 'frontend'
}

export const projectRoles = new Set(['spec', 'backend', 'frontend'])

// A role identifies a row within a Home. The local project is named after its checkout.
export function registrationName(entryId: string, rootPath: string, product?: string | null) {
  if (!projectRoles.has(entryId)) return entryId
  const folder = basename(rootPath)
  if (!projectRoles.has(folder)) return folder
  const prefix = product?.trim() || basename(dirname(rootPath))
  return prefix ? prefix + '-' + folder : folder
}

// Only the generated eight-column layout can tolerate cosmetic edits. Preserve
// every other column (including those not represented in HomeRow) and all prose.
export function scenarioMapDigest(source: string) {
  const lines = source.trim().split(/\r?\n/).map(line => line.trim())
  const index = lines.findIndex(line => line.startsWith('|'))
  const table = lines.slice(index).map(line => line.replace(/^\||\|$/g, '').split('|').map(value => value.trim()))
  if (index < 0 || table.length < 3 ||
      table[0].join('|') !== '工程标识|职责|托管与权限|Git 身份与子路径|资料入口|Tracker 归属|关联|查找提示' ||
      table.some((row, i) => row.length !== 8 || !lines[index + i].startsWith('|')) ||
      !table[1].every(cell => /^:?-+:?$/.test(cell))) return
  return sha256(JSON.stringify([lines.slice(0,index), table.slice(2).map(row => row.filter((_, i) => i !== 1 && i !== 4))]))
}

export function renderChannelMap(targets: ChannelHomeTarget[], name: string, rootPath: string) {
  const roles = { spec: '产品规格与原型', backend: '后端实现', frontend: '前端实现' }
  let source = '# ' + name + ' 产品仓库地图\n\nSpec 兼任产品 Home，词汇以 CONTEXT.md 为准，跨仓决策见 docs/adr/。按地图标识在工作台或本机绑定中定位检出，权限以实际授权为准。\n\n' +
    '| 工程标识 | 职责 | 托管与权限 | Git 身份与子路径 | 资料入口 | Tracker 归属 | 关联 | 查找提示 |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n'
  for (const t of targets) {
    const hint = !t.productLayout ? '按标识核对绑定' : t.role === 'spec' ? '相对 Home：.' :
      dirname(t.rootPath) === dirname(rootPath) && basename(t.rootPath) === t.entryId ?
        '相对 Home：../' + t.entryId : '请查看工作台本机绑定'
    const profile = t.productLayout && t.profile ? 'YSS 托管（' + t.role + '）' : '自管'
    source += '| ' + t.entryId + ' | ' + roles[t.role] + ' | ' + profile + ' · 按授权 | ' +
      (t.localOnly ? (t.productLayout ? '本地仓，远程可选' : '本地仓，无远程') : t.remoteUrl ?? '远程待核实') + ' · 子路径 `' + (t.subpath ?? '.') + '` | ' +
      (t.role === 'spec' ? 'wiki/index.md · CONTEXT.md · docs/spec/ · prototypes/ · docs/adr/' +
        (t.productLayout ? ' · docs/test/' : '') : 'README.md') +
      ' | 待核实 | ' + (t.role === 'spec' ? '产品 Home' : '遵循产品 Home') + ' | ' + hint + ' |\n'
  }
  return source
}
