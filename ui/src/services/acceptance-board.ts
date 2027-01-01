import { apiRequest } from './workbench'
import type { ExecutionRequest, ExecutionView } from '@yss/protocol/acceptance-execution'
import type { ExperienceRequest, ExperienceView } from '@yss/protocol/experience'
import type { ProgressRequest, ProgressView, TrialReadback } from '@yss/protocol/board-progress'
import type { BoardSnapshot, BoardCommand, BoardChannel, BoardRound, Proof } from '@yss/protocol/acceptance-board'
export { isPrivatePlan } from '@yss/protocol/acceptance-board'
export { awaitingBotStart, workStatus, candidatePrompt, attemptFinished, attemptHalted, repairCount, repairPrompt, reviewConflict, branchKey, boardPrompt, observationResult, supersedes } from '@yss/protocol/acceptance-board'
export type {
  Signoff,
  BoardAction,
  BoardCommand,
  BoardSnapshot,
  BoardRound,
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
export const readBoardRound = (source: { conversation: string; job: string; channel: string; bot: string }, signal: AbortSignal) =>
  apiRequest<{ round: BoardRound | null }>('/api/acceptance-board/round?' + new URLSearchParams(source), { signal })
export const readExecution = (body:ExecutionRequest,signal:AbortSignal) =>
  apiRequest<ExecutionView>('/api/acceptance-board/execution',{body,signal,retryUncertain:false,trackIntent:false})
export const requestExperience = (body: ExperienceRequest, signal?: AbortSignal) =>
  apiRequest<ExperienceView>('/api/acceptance-board/experience', { body, signal, retryUncertain:false, trackIntent:false })

const progressPath = '/api/acceptance-board/progress'
export const readProgress = (spec:string, version:string, signal?:AbortSignal) =>
  apiRequest<ProgressView>(progressPath + '?' + new URLSearchParams({spec, version}), { signal })
export const submitProgress = (body:ProgressRequest) =>
  apiRequest<ProgressView>(progressPath, { body, retryUncertain:false })
export function progressReceipt(view:ProgressView, compact=false) {
  const accepted = new Set(view.accepted)
  const skipped = view.skipped ?? []
  const held = view.retained?.length ?? 0
  const reasons = [held ? '暂无可用接收人，已保留 '+held+' 条待验，未派发' : '',
    skipped.length ? '未接手 ' + skipped.length + ' 条 · ' + skipped.slice(0,2).join(' · ') +
    (skipped.length > 2 ? ' 等，请查看本版进度。' : '') : ''].filter(Boolean).join('。')
  if (!accepted.size) return reasons || '没有新增执行，请查看本版进度。'
  const runs = view.runs.filter(r => accepted.has(r.clause))
  const waiting = runs.filter(r => r.phase === 'waiting').length
  const limited = runs.length && runs.every(r=>r.config?.verificationOnly) ? ' · 仅验收' : ''
  return '已登记 ' + accepted.size + ' 条' + limited + (waiting ? '，其中 ' + waiting + ' 条等待执行' : '') + (reasons ? '。'+reasons : compact ? '' : '。可在执行记录查看进展。')
}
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

export type ObservationPage = {
  readback?: TrialReadback
  receipt:string; at:string; runner:string; code:number|null; digest:string; next?:number; total:number; skipped?:number
  cases:{name:string; path:string; passed:boolean; partial:boolean; service?:boolean; line?:number; failureLine?:number; errorCode?:string
    assertions?:{id:string;line:number}[]}[]
}
export const readObservation=(spec:string,version:string,run:string,receipt:string,offset:number,signal:AbortSignal,check?:string)=>
  apiRequest<ObservationPage>(progressPath+'/observation?'+new URLSearchParams({spec,version,run,receipt,offset:String(offset),
    ...(check?{check}:{})}),{signal})
export const readTrialImage=(spec:string,version:string,run:string,receipt:string,image:string,signal:AbortSignal,check?:string)=>
  apiRequest<{receipt:string;image:string;data:string}>(progressPath+'/observation?'+new URLSearchParams({spec,version,run,receipt,image,
    ...(check?{check}:{})}),{signal})
