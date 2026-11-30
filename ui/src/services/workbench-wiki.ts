import { ApiError, apiRequest, sessionHeaders } from './workbench'

export interface WikiAddress { repo: string; path: string }
export interface WikiSelection { repo: string; directory?: string }
export type WikiDestination =
  | { kind: 'page'; address: WikiAddress; fragment?: string }
  | { kind: 'link'; from: WikiAddress; href: string }

export interface WikiLink {
  label: string
  href: string
  chapter: number | null
  target: WikiAddress | null
}
export interface WikiPage {
  address: WikiAddress
  title: string
  text: string
  links: WikiLink[]
}
export interface WikiCatalog {
  homeTitle: string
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

const endpoint = (home: string, kind: string) => '/api/homes/' + encodeURIComponent(home) + '/wiki/' + kind

export const readWikiCatalog = (home: string, selection: WikiSelection, signal: AbortSignal) =>
  apiRequest<WikiCatalog>(endpoint(home, 'catalog'), { body: selection, signal })

export const readWikiDocument = (home: string, destination: WikiDestination, signal: AbortSignal) =>
  apiRequest<WikiDocument>(endpoint(home, 'open'), { body: destination, signal })

export async function readWikiOriginal(home: string, address: WikiAddress, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(endpoint(home, 'original'), {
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
