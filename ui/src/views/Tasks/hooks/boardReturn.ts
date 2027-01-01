import type { Router, RouteLocationRaw } from 'vue-router'
import type { BoardSnapshot } from '@/services/acceptance-board'
import type BoardWork from '../components/BoardWork.vue'
import type { IntakeSession, IntakeView } from './useIntake'

export type BoardFrame = {
  expanded?: boolean
  task: string
  clause: string
  mode: string
  target: string
  combination: string
  focus?: string
  top: number
  details: Map<string, boolean>
  inputs?: ReturnType<InstanceType<typeof BoardWork>['rememberInputs']>
  editor?: IntakeView
  progressPanel?: import('../schemas/delivery').ProgressPanel
}

export type ProgressDraft = {
  revision: number
  scope: string
  reason: string
  reviewAction: string
}

type BoardReturn = {
  view?: { identity: string; restore: string }
  progress?: Map<string, ProgressDraft>
  selected?: string[]
  readingVersion?: string
  trail: BoardFrame[]
  single?: string
  drafts: Map<string, IntakeSession>
  trigger?: string
  spec: string
  version?: string
  archive: string
  access: string
}

// Only the current round trip can restore a drawer. Never serialize form data
// into URLs, history.state or browser storage.
let trip: {
  origin: string
  returnPath: string
  destinationPath: string
  position: number
  link: string
  saved: BoardReturn
  clear: () => void
} | undefined

export function tripAccess(team: string, board: BoardSnapshot, trail: BoardFrame[]) {
  return JSON.stringify([team, board.identity, board.actor, board.members, board.projects, board.specs,
    trail.map(frame => frame.task && board.tasks.find(t => t.id === frame.task)?.revision)])
}

export async function visitFromBoard(router: Router, destination: RouteLocationRaw, link: string, saved: BoardReturn) {
  trip?.clear()
  const path = router.resolve(destination).path
  const returnPath = router.currentRoute.value.path
  const unsubscribe = router.afterEach((to, _from, failure) => {
    if (!failure && to.path !== path && to.path !== returnPath) clear()
  })
  function clear() {
    unsubscribe()
    if (trip?.clear === clear) trip = undefined
  }
  trip = {
    returnPath, destinationPath: path, origin: router.currentRoute.value.fullPath, position: window.history.state?.position, link, saved, clear,
  }
  try {
    if (await router.push(destination)) clear()
  } catch (error) {
    clear()
    throw error
  }
}

export function takeBoardReturn(path: string, fullPath: string) {
  // The clause reader mounts another board for quick actions. Only the
  // originating page may consume its drawer stack and unsaved progress.
  if (!trip || path !== trip.returnPath) return
  const { origin, position, destinationPath, link, saved } = trip
  const entry = window.history.state
  // A clause can open a filtered board while its reader is itself a return
  // destination. The nested board must not consume the original selection.
  if (path === '/tasks' && entry?.fromClause && entry.position > position &&
      destinationPath.startsWith('/specs/') && typeof entry.back === 'string' &&
      entry.back.split('?')[0] === destinationPath) return
  trip.clear()
  if (fullPath === link || (fullPath === origin && position === window.history.state?.position)) return saved
}
