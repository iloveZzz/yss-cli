import { assertRecordKindOwner } from './record-ownership.js'
import type { ModelRow, WorkbenchStore } from '../../store.js'

const SETTINGS_KIND = 'workbenchOpenUiSettings'
const SETTINGS_ID = 'global'

export interface OpenUiModelSelection {
  readonly host?: string
  readonly provider: string
  readonly id: string
}

export interface StoredOpenUiSettings {
  readonly model?: OpenUiModelSelection
  readonly updatedAt: string
}

/**
 * Single-writer kernel repository for global OpenUI orchestration model preference (OQ-OPENUI-07 / OQ-OPENUI-09).
 */
export class OpenUiSettingsRepository {
  constructor(private readonly store: WorkbenchStore) {}

  read(): StoredOpenUiSettings | null {
    assertRecordKindOwner(SETTINGS_KIND, 'kernel')
    const row = this.store.extensionById(SETTINGS_KIND, SETTINGS_ID)
    if (!row) return null
    const rawModel = row.model && typeof row.model === 'object' ? row.model as Record<string, unknown> : null
    const provider = typeof rawModel?.provider === 'string' ? rawModel.provider.trim() : ''
    const id = typeof rawModel?.id === 'string' ? rawModel.id.trim() : ''
    const host = typeof rawModel?.host === 'string' && rawModel.host.trim() ? rawModel.host.trim() : undefined
    const updatedAt = typeof row.updatedAt === 'string' ? row.updatedAt : new Date(0).toISOString()
    return {
      ...(provider && id ? { model: { ...(host ? { host } : {}), provider, id } } : {}),
      updatedAt,
    }
  }

  save(model: OpenUiModelSelection | null): StoredOpenUiSettings {
    assertRecordKindOwner(SETTINGS_KIND, 'kernel')
    const updatedAt = new Date().toISOString()
    const payload: ModelRow = {
      id: SETTINGS_ID,
      updatedAt,
      ...(model
        ? {
            model: {
              ...(model.host ? { host: model.host } : {}),
              provider: model.provider,
              id: model.id,
            },
          }
        : {}),
    }
    this.store.saveExtension(SETTINGS_KIND, SETTINGS_ID, payload)
    return {
      ...(model ? { model } : {}),
      updatedAt,
    }
  }
}
