import type { Engine, Profile } from './model'

export type AssistantSection = 'basic' | 'instructions' | 'memory' | 'skills' | 'permission' | 'folders'
export type PermissionLimit = 'read' | 'request-edit'
export type FolderMode = 'project' | 'selected' | 'none'
export interface FolderSetting { mode: FolderMode; paths: string[] }

export interface MemoryEntry {
  id: string
  text: string
  candidate: boolean
  updated: string
  source?: { title: string; sessionId: string; roundId: string }
}

export interface AssistantSettings {
  memories: MemoryEntry[]
  memoryEnabled: boolean
  skills: Record<string, boolean>
  permission: PermissionLimit
  folders: Record<string, FolderSetting>
  foldersPendingReview?: string[]
}

export interface AssistantDraft {
  instructions?: string
  memory?: { id?: string; text: string }
  skills?: Record<string, boolean>
  permission?: PermissionLimit
  folderProjectId?: string
  folders?: Record<string, FolderSetting>
}

export type AssistantChange =
  | { section: 'instructions'; value: string }
  | { section: 'memory'; value: MemoryEntry[] }
  | { section: 'memory-enabled'; value: boolean }
  | { section: 'skills'; value: Record<string, boolean> }
  | { section: 'permission'; value: PermissionLimit }
  | { section: 'folders'; projectId: string; value: FolderSetting }

export const permissionLimits = { read: '仅只读', 'request-edit': '可申请本轮编辑' } satisfies Record<PermissionLimit, string>
export const folderModes = { project: '工程默认范围', selected: '仅选定文件夹', none: '禁止访问工程文件' } satisfies Record<FolderMode, string>
export const defaultFolders: FolderSetting = { mode: 'project', paths: [] }
export const defaultAssistantSettings: AssistantSettings = {
  memories: [], memoryEnabled: true, skills: {}, permission: 'request-edit', folders: {},
}

const projectsFolders: Record<string, string[]> = {
  crm: ['src/views/staff', 'src/components', 'docs'],
  home: ['docs/spec', 'docs/wiki'],
  'crm-backend': ['src/main/java/com/example/crm', 'src/test', 'docs'],
}
const missingFolder = 'docs/旧版员工手册'

export function directoriesFor(projectId: string, selected: string[]) {
  const available = projectsFolders[projectId] ?? []
  return [...new Set([...available, ...selected])].map(path => ({ path, available: available.includes(path) }))
}

export function effectiveFolders(setting: FolderSetting, projectId: string): FolderSetting {
  if (setting.mode !== 'selected') return { mode: setting.mode, paths: [] }
  const paths = setting.paths.filter(path => path !== missingFolder && (projectsFolders[projectId] ?? []).includes(path)).sort()
  return { mode: paths.length ? 'selected' : 'none', paths }
}

export function folderSummary(scope: FolderSetting) {
  return scope.mode === 'selected' ? scope.paths.length ? scope.paths.join('、') : '无有效文件夹' : folderModes[scope.mode]
}

interface Skill {
  id: string
  name: string
  version: string
  source: string
  profile?: Profile
  project?: string
  missing?: boolean
}

const skills: Skill[] = [
  { id: 'vue-best-practices', name: 'Vue 最佳实践', version: '1.3', source: 'Frontend Profile', profile: 'frontend' },
  { id: 'prototype-review', name: '原型复核', version: '1.2', source: 'Frontend Profile', profile: 'frontend' },
  { id: 'yss-build-spec', name: '规格编制', version: '1.5', source: 'Spec Profile', profile: 'spec' },
  { id: 'yss-domain', name: '领域规则', version: '1.1', source: 'Backend Profile', profile: 'backend' },
  { id: 'code-review', name: '代码审查', version: '2.1', source: '本机技能' },
  { id: 'crm-ui-check', name: 'CRM 组件对照', version: '1.0', source: 'CRM 前端工程', project: 'crm' },
  { id: 'ui-legacy', name: '旧版无障碍检查', version: '0.9', source: '本机技能', missing: true },
]

export function displayedSkills(profile: Profile, assignments: Record<string, boolean>, engine: Engine, projectId?: string, ranges?: FolderSetting) {
  return skills
    .filter(item => !item.profile || item.profile === profile || Object.hasOwn(assignments, item.id))
    .map(item => {
      const enabled = assignments[item.id] ?? item.profile === profile
      const reason = item.missing ? '来源已失效'
        : engine === 'DeepSeek Harness' ? '示例宿主未提供该技能'
        : item.project && item.project !== projectId ? '当前会话未关联适用工程'
        : item.project && ranges?.mode !== 'project' ? '技能来源不在本轮目录范围'
        : ''
      return { ...item, enabled, reason }
    })
}

export const sampleAssistantSettings: AssistantSettings = {
  ...defaultAssistantSettings,
  skills: { 'ui-legacy': true },
  folders: { home: { mode: 'selected', paths: [missingFolder] } },
  memories: [{
    id: 'memory-sample', text: '交付先给结论，再列证据。', candidate: true, updated: '2026-12-03T10:26:00+08:00',
    source: { title: '员工目录层级复核', sessionId: 'frontend-main', roundId: 'R-1002' },
  }],
}
