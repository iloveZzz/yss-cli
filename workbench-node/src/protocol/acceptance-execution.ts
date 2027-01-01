/** Read-only activity. No command, credential or approval capability. */
export type ExecutionRequest = { identity:string; task:string; spec:string; version:string }
export type ExecutionStatus = 'running'|'done'|'ready'|'failed'|'stopped'|'retry'|'waiting'|'updated'
export type ExecutionEntry = { at:string; label:string; note?:string }
export type ExecutionRun = {
  id:string
  source:'本机体验'|'本机验证'|'服务复验'|'Bot'|'规则核对'|'验收记录'|'任务'
  status:ExecutionStatus
  steps:ExecutionEntry[]
  bot?:{conversation:string;job:string}
}
export type ExecutionView = { runs:ExecutionRun[]; limited?:boolean }
