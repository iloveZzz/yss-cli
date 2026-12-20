// Interactive local setup only. An advance never accepts a new path or command.
export interface PreparationTarget {
  role: string
  root: string
  entryId: string
  kind: 'new' | 'reuse' | 'git'
  installSkills?: boolean
  commit?: boolean
  fillMode?: 'shared' | 'manual' | 'separate'
}
export interface PreparationInput {
  setupSessionId: string
  scenarioId: string
  name: string
  targets: PreparationTarget[]
  // For form reconstruction only. Execution uses the reviewed roots.
  // Server-set on new scenario Homes only. Existing preparations keep their original layout.
  layout?: 'product'
  projectKey?: string
  businessDomain?: string
  teamSize?: string
  productScope?: string
  projectVersion?: string
  verify?: 'build' | 'start'
  fillMissing?: boolean
  localBinding?: boolean
  sharedParent?: string
  backend?: 'none' | 'ddd7' | 'ddd' | 'mvc'
  frontendVue?: boolean
  basePackage?: string
  groupId?: string
  recipeId?: string
}
export interface PreparationEntry {
  rootPath: string
  role: string
  entryId: string
  operation: 'init' | 'attach' | 'scaffoldDdd7' | 'scaffoldDdd' | 'scaffoldMvc' | 'scaffoldFrontend' | 'reuse' | 'git'
  count: number
  projectId?: string
  jobId?: string
  current?: string
  initial?: string
  additions?: string[]
  validation?: { status: 'passed' | 'failed' | 'blocked'; message: string; checkedAt: string; digest: string }
  stage?: 'scaffold' | 'resources' | 'skills' | 'git' | 'ready'
  done?: boolean
  originalHead?: string
  commitSha?: string
  installSkills?: boolean
  skillCount?: number
  uncommitted?: boolean
  files?: string[]
}
export interface ProjectPreparation {
  id: string
  revision: number
  status: 'preview' | 'running' | 'confirmSkills' | 'blocked' | 'recoveryPreview' | 'recovering' | 'completed'
  createdAt: string
  input: PreparationInput
  proposal?: Record<string, unknown>
  entries: PreparationEntry[]
  localState?: 'pending' | 'verified'
  mapFile?: string
  createMap?: boolean
  homeId?: string
  directories?: string[]
  error?: string
  recovery?: { role: string; transactionId?: string; operations?: number }
}
