import { accessSync, constants } from 'node:fs'
import { basename, dirname, resolve, sep } from 'node:path'
import { z } from 'zod'
import { inside } from '../../../../kernel/paths.js'
import { opaqueId, WorkbenchError } from '../../../../protocol.js'
import type { PathCheckRequest, PathCheckResult, PathIssue, PathRole, PathTarget } from '../../../../protocol/contracts/project-path-check.js'
import { inspectAncestorHead, inspectChannelProject, inspectEmptyBaseline, inspectProjectGit } from '../../../execution-sandbox/index.js'
import type { LocalBotsAdminContext } from './admin-types-and-options.js'
import { directoryPin, directoryState, PathConflict, rejectHome, safeProjectPath, suggestedHomeParents } from './channel-home-files.js'
import { possibleRollback } from './project-inspection.js'
import type { Access, ProjectOperations, Services } from './project-operations.js'

const path = z.string().trim().max(4096)
const row = { role: z.enum(['spec', 'backend', 'frontend']), root: path }
const fields = {
  phase: z.enum(['parent', 'targets']),
  sharedParent: path,
  projectKey: z.string().trim().max(96).refine(s => !/[\\/\0\r\n]/.test(s) && s !== '.' && s !== '..'),
  includeParentInfo: z.boolean().optional(),
  targets: z.array(z.discriminatedUnion('kind', [
    z.strictObject({ ...row, kind: z.literal('reuse') }),
    z.strictObject({ ...row, kind: z.literal('new'), fillMode: z.enum(['shared','manual','separate']),
      generation: z.enum(['resources','ddd7','ddd','mvc','vue']) }),
  ])).min(1).max(3),
}
const schema = z.discriminatedUnion('source', [
  z.strictObject({ ...fields, source: z.literal('setup'), setupSessionId: opaqueId, scenarioId: z.literal('channel-rnd-delivery') }),
  z.strictObject({ ...fields, source: z.literal('channel'), channelId: opaqueId, conversationId: opaqueId }),
]).refine(({ targets, source }) =>
  targets.some(t => t.role === 'spec') && new Set(targets.map(t => t.role)).size === targets.length &&
  (source === 'setup' || targets.length === 3) &&
  targets.every(t => t.kind === 'reuse' || ((source === 'channel' || t.fillMode !== 'separate') &&
    (t.generation === 'resources' || t.role === (t.generation === 'vue' ? 'frontend' : 'backend')))))

type Registered = { projectId: string; rootPath: string }
export interface CheckOptions {
  access: Access
  signal: AbortSignal
  governance: Services['governance']
  session: () => string | undefined
  channel: (ids: { channelId: string; conversationId: string }) => Promise<Registered | undefined>
}

function shared(target: PathTarget) {
  return target.kind === 'new' && target.fillMode === 'shared'
}
type Checked = { target: PathTarget; pin?: string; repository?: string; issue?: PathIssue }

function conflicts(a: Checked, b: Checked) {
  const x = a.target.root, y = b.target.root
  return x && y && (inside(x, y) || inside(y, x) || (a.pin && a.pin === b.pin) ||
    (a.repository && a.repository === b.repository))
}

function collect(rows: Checked[]) {
  const issues: PathIssue[] = []
  function add(issue: PathIssue) {
    // Only merge failures with a common cause. Independent occupied targets stay on their own rows.
    const group = (issue.ancestor || issue.code === 'OVERLAP') &&
      issues.find(i => i.code === issue.code && i.ancestor === issue.ancestor)
    if (group) group.roles = [...new Set([...group.roles, ...issue.roles])]
    else issues.push(issue)
  }
  rows.forEach((row, i) => {
    if (row.issue) add(row.issue)
    for (const other of rows.slice(0, i)) {
      if (conflicts(row, other)) add({ code: 'OVERLAP', roles: [other.target.role, row.target.role] })
    }
  })
  return issues
}

// No job, preparation record or CLI preview. Reuse only facts from this request.
export async function checkProjectPaths(ctx: LocalBotsAdminContext, projects: ProjectOperations,
  raw: unknown, options: CheckOptions): Promise<PathCheckResult> {
  const input: PathCheckRequest = schema.parse(raw)
  const { signal, access } = options
  const context = async () => {
    signal.throwIfAborted()
    if (input.source === 'channel') return options.channel(input)
    if (options.session() !== input.setupSessionId) rejectHome('搭建会话已变化，请重新打开新建研发项目。')
  }
  const registered = await context()
  let parent: ReturnType<typeof inspectChannelProject> | undefined
  const inspect = (root: string) => parent ??= inspectChannelProject(root).catch(error => {
    // Without a verified exception, report the same ancestor as an ordinary new project.
    if (error instanceof WorkbenchError && error.code === 'PROJECT_CHANGED')
      safeProjectPath(root + sep + 'product-spec', ctx.store.directory)
    throw error
  })
  const heads = new Map<string, ReturnType<typeof inspectAncestorHead>>()
  const details = (root: string) => {
    if (!heads.has(root)) heads.set(root, inspectAncestorHead(root))
    return heads.get(root)!
  }

  const productLayout = input.source === 'setup' && input.targets.some(t => t.role === 'spec' && t.kind === 'new')
  async function check(target: PathTarget, candidate = false, parentOnly = false): Promise<Checked> {
    signal.throwIfAborted()
    const result: Checked = { target }
    const issue = (code: PathIssue['code'], fields: Partial<PathIssue> = {}) => ({
      ...result, issue: { code, roles: [target.role], ...fields },
    })
    if (!target.root) return result
    if (!parentOnly && productLayout && target.kind === 'new' && input.projectKey &&
        basename(target.root) !== input.projectKey + '-' + target.role) return issue('NAME_MISMATCH')
    try {
      const { root, pin, channelParent, sharedRoot, subpath } = await projects.location(target.root, access, registered, inspect, parentOnly, target.kind==='reuse', productLayout && shared(target))
      const ancestor = dirname(root)
      if (target.kind === 'new' && !pin) accessSync(productLayout && shared(target) && !directoryPin(ancestor) ? dirname(ancestor) : ancestor, constants.W_OK | constants.X_OK)
      if (parentOnly) return result
      result.pin = pin
      await projects.authorize(root, access)
      options.governance.assertProjectPreparation(root)
      if (!pin) return target.kind === 'reuse' ? issue('INVALID_REUSE') : result
      let rollback = false
      if (target.kind === 'new') {
        accessSync(root, constants.W_OK | constants.X_OK)
        // A retained rollback needs full CLI inspection during preview. Never suggest it automatically.
        if (directoryState(root).directory === 'populated') {
          if (candidate || !possibleRollback(root)) return issue('OCCUPIED')
          rollback = true
        }
        if (channelParent && target.generation !== 'resources') return issue('INTO_EMPTY_NESTED', { ancestor })
      }
      const probe = await inspectProjectGit(root, false, rollback ? () => true : undefined, channelParent?.gitRoot)
      result.repository = sharedRoot ? JSON.stringify([probe.repositoryKey,sharedRoot,subpath]) : probe.repositoryKey
      if (target.kind === 'reuse') return probe.status === 'ready' && probe.parentRoot===sharedRoot ? result : issue('INVALID_REUSE')
      if (!probe.canInitialize && !(probe.status === 'ready' && await inspectEmptyBaseline(root))) return issue('GIT_STATE')
      return result
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof WorkbenchError && (error.status === 403 || error.status >= 500)) throw error
      if (error instanceof PathConflict) {
        const { ancestor, marker } = error
        if (ancestor) await projects.authorize(ancestor, access)
        const parentInfo = !candidate && input.includeParentInfo && marker && ancestor
          ? { marker, head: await details(ancestor) } : undefined
        return issue(error.reason, { ancestor, parentInfo })
      }
      if (error instanceof WorkbenchError) {
        if (error.context?.reason === 'TRACKED' || error.context?.reason === 'SUBMODULE') return issue(error.context.reason)
        if (error.code === 'PROJECT_GIT' || error.code === 'PROJECT_CHANGED') return issue('GIT_STATE')
        return issue('UNSAFE_PATH')
      }
      return issue('UNAVAILABLE')
    }
  }

  const following = input.targets.filter(shared)
  const changes: PathRole[] = following.map(t => t.role)
  const onlyParent = input.phase === 'parent'
  const derived = (dir: string, t: PathTarget) => ({
    ...t, root: dir ? dir + sep + (productLayout ? (input.projectKey || 'product') + sep : '') + (input.projectKey || 'product') + '-' + t.role : '',
  })
  const rows: Checked[] = []
  for (const target of input.targets) {
    if (onlyParent && shared(target)) rows.push(await check(derived(input.sharedParent, target), false, true))
    else rows.push(await check(target))
  }
  const issues = collect(rows)
  const incomplete = onlyParent || input.targets.some(t => !t.root) ||
    (!!changes.length && (!input.sharedParent || !input.projectKey))
  const alternatives: PathCheckResult['alternatives'] = []
  if (changes.length) {
    const fixed = rows.filter(r => !shared(r.target))
    const dirs = new Set([
      ...(registered ? [registered.rootPath] : []),
      ...suggestedHomeParents(ctx.store.directory),
    ])
    const candidates = ctx.workbench.catalog().projects.filter(p =>
      p.active && p.rootPath && (p.disposition ?? 'registered') === 'registered')
    for (const project of candidates) {
      signal.throwIfAborted()
      const dir = dirname(String(project.rootPath))
      if (dirs.has(dir)) continue
      try {
        await access(String(project.id), 'read')
        dirs.add(dir)
      } catch (error) {
        if (!(error instanceof WorkbenchError && error.status === 403)) throw error
      }
    }
    for (const dir of dirs) {
      if (alternatives.length >= 5) break
      if (input.sharedParent && resolve(input.sharedParent) === dir) continue
      try {
        const moved: Checked[] = []
        for (const target of following) {
          const next = await check(derived(dir, target), true, onlyParent)
          if (next.issue || [...fixed,...moved].some(other => conflicts(next, other))) break
          moved.push(next)
        }
        if (moved.length === changes.length) alternatives.push({ parent: dir, changes })
      } catch (error) {
        if (!(error instanceof WorkbenchError && error.status === 403)) throw error
      }
    }
  }
  const current = await context()
  if (registered?.projectId !== current?.projectId || registered?.rootPath !== current?.rootPath)
    rejectHome('频道登记工程已变化，请重新检查。')
  return { version: 1, issues, alternatives, state: issues.length ? 'blocked' : incomplete ? 'incomplete' : 'ready' }
}
