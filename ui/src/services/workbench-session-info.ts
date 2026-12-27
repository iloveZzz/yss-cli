import { shallowRef } from 'vue'
import { currentSessionToken, dshReadOnlyView, expired } from './workbench'

export interface NodeSessionInfo {
  protocolVersion?: number
  runtime?: string
  version?: string
  dataDir?: string
  databaseId?: string
  isDefaultDataDir?: boolean
  dshAccess?: { enabled: boolean, supported: boolean }
}

export const nodeSession = shallowRef<NodeSessionInfo | undefined>()

let loadedToken = ''
let inflight: Promise<NodeSessionInfo | undefined> | undefined

export function formatCliDataDirArg(dataDir: string): string {
  if (/^[a-zA-Z]:[\\/]|^\\\\/.test(dataDir)) {
    return `"${dataDir.replace(/"/g, '\\"')}"`
  }
  return `'${dataDir.replace(/'/g, "'\\''")}'`
}

export function formatCliDataDirFlag(dataDir: string): string {
  return `--data-dir ${formatCliDataDirArg(dataDir)}`
}

export function ensureNodeSession(force = false): Promise<NodeSessionInfo | undefined> {
  const token = currentSessionToken()
  if (expired.value || !token) {
    loadedToken = ''
    nodeSession.value = undefined
    return Promise.resolve(undefined)
  }
  if (!force && loadedToken === token && nodeSession.value) {
    return Promise.resolve(nodeSession.value)
  }
  if (inflight && loadedToken === token) {
    return inflight
  }
  loadedToken = token
  inflight = fetch('/api/node-session', {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'same-origin',
  })
    .then(async (response) => {
      if (!response.ok) return undefined
      const raw = (await response.json()) as Record<string, unknown>
      if (loadedToken !== token) return undefined
      const access = raw.dshAccess as { enabled?: unknown, supported?: unknown } | undefined
      const info: NodeSessionInfo = {
        ...(typeof access?.enabled === 'boolean' && typeof access.supported === 'boolean' ?
          { dshAccess: { enabled: access.enabled, supported: access.supported } } : {}),
        protocolVersion: typeof raw.protocolVersion === 'number' ? raw.protocolVersion : undefined,
        runtime: typeof raw.runtime === 'string' ? raw.runtime : undefined,
        version: typeof raw.version === 'string' ? raw.version : undefined,
        ...(!dshReadOnlyView.value && typeof raw.dataDir === 'string'
          ? {
              dataDir: raw.dataDir,
              databaseId: typeof raw.databaseId === 'string' ? raw.databaseId : undefined,
              isDefaultDataDir:
                typeof raw.isDefaultDataDir === 'boolean' ? raw.isDefaultDataDir : undefined,
            }
          : {}),
      }
      nodeSession.value = info
      return info
    })
    .catch(() => undefined)
    .finally(() => {
      if (loadedToken === token) inflight = undefined
    })
  return inflight
}
