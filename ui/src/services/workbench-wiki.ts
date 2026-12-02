import { ApiError, apiRequest, sessionHeaders } from './workbench'

export interface WikiAddress { repo: string; path: string }
export interface WikiScope { kind: 'home' | 'project'; id: string }
export interface WikiLibraryEntry extends WikiScope { title: string; root: string }
export interface WikiSelection { repo: string; directory?: string }
export interface WikiReaderLayout { directory: number; references: number }
export type WikiDestination =
  | { kind: 'page'; address: WikiAddress; fragment?: string }
  | { kind: 'link'; from: WikiAddress; href: string }

export interface WikiLink {
  label: string
  href: string
  chapter: number | null
  target: WikiAddress | null
  navigation?: boolean
  bindingNeeded?: boolean
}
export interface WikiPage {
  address: WikiAddress
  title: string
  text: string
  links: WikiLink[]
}
export interface WikiCatalog {
  homeTitle: string
  homeId?: string
  repo: string
  directory: string
  repositories: { id: string; title: string }[]
  status: 'ready' | 'unconfigured' | 'unreadable' | 'empty'
  complete: boolean
  index: WikiAddress | null
  pages: WikiPage[]
}
export interface WikiDocument {
  address: WikiAddress
  fragment: string
  repoTitle: string
  title: string
  kind: 'markdown' | 'prototype' | 'attachment'
  fileType: string
  modifiedAt: string | null
  readAt: string
  digest: string | null
  text: string | null
  links: WikiLink[]
  specId: string | null
  previewPath: string | null
}

const endpoint = (scope: WikiScope, action: 'catalog' | 'open' | 'original') =>
  '/api/' + (scope.kind === 'project' ? 'projects' : 'homes') + '/' + encodeURIComponent(scope.id) + '/wiki/' + action

export const listWikiLibraries = (signal: AbortSignal) =>
  apiRequest<WikiLibraryEntry[]>('/api/wiki/libraries', { signal })

export const readWikiReaderLayout = () =>
  apiRequest<WikiReaderLayout | null>('/api/wiki/reader-layout')

export const saveWikiReaderLayout = (body: WikiReaderLayout) =>
  apiRequest<WikiReaderLayout>('/api/wiki/reader-layout', { method: 'PUT', body })

export const readWikiCatalog = (scope: WikiScope, selection: WikiSelection, signal: AbortSignal) =>
  apiRequest<WikiCatalog>(endpoint(scope, 'catalog'), { body: selection, signal })

export const readWikiDocument = (scope: WikiScope, destination: WikiDestination, signal: AbortSignal) =>
  apiRequest<WikiDocument>(endpoint(scope, 'open'), { body: destination, signal })

export async function readWikiOriginal(scope: WikiScope, address: WikiAddress, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(endpoint(scope, 'original'), {
    method: 'POST',
    headers: { ...sessionHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(address),
    signal
  })
  if (!response.ok) {
    const result = await response.json().catch(() => null)
    throw new ApiError(result?.error?.message ?? '无法读取原件', response.status, result?.error?.context)
  }
  return response.blob()
}
