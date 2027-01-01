import type { InjectionKey } from 'vue'
import { isPrivatePlan, type Work } from '@/services/acceptance-board'

export const taskExecution: InjectionKey<{
  available:(task:Work)=>boolean
  show:(task:Work,trigger:EventTarget|null)=>void
}> = Symbol('task-execution')

export function hasWorkRecords(task: Work) {
  return !!(task.attempts.length || task.log.length)
}

export function canTraceCollaboration(task: Work) {
  return !!task.channel && !task.hidden && !task.unsynced && !task.remoteOrigin && !task.originLink && !isPrivatePlan(task)
}

export function elapsed(start:string,end:number) {
  const seconds=Math.max(0,Math.floor((end-Date.parse(start))/1000))
  if (!Number.isFinite(seconds)) return ''
  return seconds<60?seconds+' 秒':Math.floor(seconds/60)+' 分 '+seconds%60+' 秒'
}
