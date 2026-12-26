import { apiRequest } from './workbench'
import type { BoardSnapshot, BoardCommand, BoardChannel, Proof } from '@yss/protocol/acceptance-board'
export { isPrivatePlan } from '@yss/protocol/acceptance-board'
export { awaitingBotStart, workStatus, candidatePrompt, attemptFinished, attemptHalted, repairCount, repairPrompt, reviewConflict, branchKey, boardPrompt, observationResult, supersedes } from '@yss/protocol/acceptance-board'
export type {
  Signoff,
  BoardAction,
  BoardCommand,
  BoardSnapshot,
  Work,
  Stage,
  Decision,
  Attempt,
  Proof,
  BoardChannel,
} from '@yss/protocol/acceptance-board'
export type ChannelSettings = Pick<BoardChannel, 'projects' | 'sync' | 'team' | 'defaultBot'> & { channel: string }
const path = (team: string) => '/api/acceptance-board' + (team ? '?team=' + encodeURIComponent(team) : '')
export const readBoard = (team: string, signal?: AbortSignal) => apiRequest<BoardSnapshot>(path(team), { signal })
export type ChannelProject = { project: string; repo: string }
export const readChannelProjects = (team: string, channel: string, signal: AbortSignal) =>
  apiRequest<{ identity: string; mapping?: ChannelProject[] }>(path(team) + '&intake=' + encodeURIComponent(channel), { signal })
export const changeBoard = (team: string, identity: string, command: BoardCommand) =>
  apiRequest<BoardSnapshot & { task: string }>(path(team), { body: { identity, command } })
export const setChannel = (team: string, identity: string, settings: ChannelSettings) =>
  apiRequest(path(team), { body: { identity, settings } })

// Newer handoffs or isolated observations must not displace the last tested combination.
export function boardCombinations(newestFirst: Proof[]) {
  const tested = newestFirst.find((p) => p.kind === '联调' || p.kind === '复验')
  const values = newestFirst.map((p) => p.combination)
  return [...new Set(tested ? [tested.combination, ...values] : values)]
}
