import { apiRequest } from '@/services/workbench'

export type TeamRole = 'view' | 'manage' | 'report' | 'accept' | 'admin' | 'origin' | 'decide'
export type TeamSource = { kind: 'file'; repository: string; path: string } |
  { kind: 'issue'; repository: string; number: number }
export type TeamProject = { id: string; title: string; repositories: string[]; permissions: TeamRole[] }
export type TeamSpec = { id: string; projectId: string; title: string; source: TeamSource }

type Read<T> = { freshness: 'online' | 'cached'; readAt: string; value: T; accountId?: string; delegatedBy?: string | null }
const api = <T>(path: string, body?: unknown, signal?: AbortSignal) =>
  apiRequest<T>('/api/team' + path, { body, signal, trackIntent: false })
const params = (values: Record<string, string>) => '?' + new URLSearchParams(values)
export const teamConfig = (signal?: AbortSignal) => api<{ configured: boolean }>('/config', undefined, signal)
export const teamProjects = (signal?: AbortSignal) => api<Read<{ items: TeamProject[]; accountId: string }>>('/projects', undefined, signal)
export const teamList = (q: string, project?: string, signal?: AbortSignal) =>
  api<Read<{ total: number; items: TeamSpec[] }>>('/specs' + params(project ? { q, project } : { q }), undefined, signal)
