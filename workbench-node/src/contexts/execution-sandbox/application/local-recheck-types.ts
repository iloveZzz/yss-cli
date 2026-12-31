import type { Program } from './generated-program.js'
import type { ScriptCase } from './scenario-script.js'

export type LocalFinding = {
  state: 'tested' | 'failed' | 'blocked'
  cases: string[]
  detail: string
  digest?: string
}

export type ScriptSelection = { id:string; cases?:ScriptCase[]; program?:Program }
