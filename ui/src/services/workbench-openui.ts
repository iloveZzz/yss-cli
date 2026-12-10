import { apiRequest } from './workbench'

export interface OpenUiModelSelection {
  host?: string
  provider: string
  id: string
}

export interface OpenUiResolvedModel {
  host: string
  provider: string
  id: string
  source: 'env' | 'settings' | 'host_default'
  thinkingLevels: string[]
}

export interface OpenUiAvailableModelItem {
  host: string
  provider: string
  id: string
  displayName?: string
}

export interface OpenUiHostModelsSnapshot {
  host: string
  available: boolean
  defaultModel: { provider: string; id: string } | null
  models: OpenUiAvailableModelItem[]
  message?: string
}

export interface OpenUiModelSettingsSnapshot {
  envOverride: { provider: string; id: string } | null
  settingsModel: OpenUiModelSelection | null
  effective: OpenUiResolvedModel | null
  hosts: OpenUiHostModelsSnapshot[]
}

export function readOpenUiModelSettings(options?: { refresh?: boolean; signal?: AbortSignal }) {
  const query = options?.refresh ? '?refresh=1' : ''
  return apiRequest<OpenUiModelSettingsSnapshot>('/api/settings/openui-model' + query, {
    signal: options?.signal,
  })
}

export function saveOpenUiModelSettings(model: OpenUiModelSelection | null, signal?: AbortSignal) {
  return apiRequest<OpenUiModelSettingsSnapshot & { saved: { model?: OpenUiModelSelection; updatedAt: string } }>(
    '/api/settings/openui-model',
    { method: 'PUT', body: { model }, signal },
  )
}
