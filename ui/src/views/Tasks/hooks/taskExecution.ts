import type { InjectionKey } from 'vue'
import type { Work } from '@/services/acceptance-board'

export const taskExecution: InjectionKey<{
  available:(task:Work)=>boolean
  show:(task:Work)=>void
}> = Symbol('task-execution')

export function elapsed(start:string,end:number) {
  const seconds=Math.max(0,Math.floor((end-Date.parse(start))/1000))
  if (!Number.isFinite(seconds)) return ''
  return seconds<60?seconds+' 秒':Math.floor(seconds/60)+' 分 '+seconds%60+' 秒'
}
