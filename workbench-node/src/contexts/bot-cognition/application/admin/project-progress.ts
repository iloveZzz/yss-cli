import type {
  PreparationEntry,
  PreparationTarget,
} from '../../../../protocol/contracts/bot-project-preparation.js'
import type { GeneratedSnapshot } from './channel-home-files.js'

export type Addition = { path: string; before?: string; after?: string; text: string }
export type ProjectEntry = PreparationEntry &
  GeneratedSnapshot & {
    materials?: Addition[]
    mode: PreparationTarget['kind']
    parent: string
    productLayout?: boolean
    pendingParentPin?: string
    channelParent?: { projectId: string; gitRoot: string; digest: string }
    initialState?: string
    initialGit?: string
    previewId?: string
    git?: string
    repositoryKey?: string
    sharedRoot?: string
    subpath?: string
    localOnly?: boolean
    remoteUrl?: string
    originalCount?: number
    jobCompleted?: boolean
    claimed?: boolean
    rolledBack?: boolean
    commit?: boolean
    pendingCommit?: string
    baseline?: string
    skillPreviewId?: string
    skillJobId?: string
    skillsDone?: boolean
    plannedSkills?: string
    skillFiles?: Record<string, string>
    retry?: number
  }

export type HomeProgress = {
  entries: ProjectEntry[]
  mapDigest: string
  directories: string[]
  homeId?: string
  localState?: 'pending' | 'verified'
  bindingIntent?: { contentDigest: string; create: boolean }
}
export interface Progress {
  id: string
  revision: number
  status: string
  entries: ProjectEntry[]
  error?: string
  recoveryPending?: boolean
  recovery?: { role: string; previewId?: string; transactionId?: string; operations?: number; jobId?: string }
}
