import { conflict, isDeliveryHistory } from '../../../contexts/team-forge/index.js'
import { scanStructuredSecrets } from '../../../contexts/bot-cognition/index.js'
import type { ProgressConfig, ProgressHome, ProgressView } from '../../../protocol/board-progress.js'
import { assignments, bind, options, recommend } from './board-progress-config.js'
import { progressHome } from './board-progress-home.js'
import { previewReceiver } from './board-progress-autonomy.js'
import { hash, type Board, type Book, type Session, type Binding, type PreviewFacts } from './board-progress-model.js'
import { load, localContext } from './acceptance-board-source.js'

type Scope = Omit<Session, 'config' | 'binding'>
type Lane = Omit<ProgressConfig['targets'][number], 'files'> & { location: string; linked: boolean; verifierDigest: string; coordinator: string }
export type ProductPreference = {
  id: string
  generation: number
  config: ProgressConfig
  review: string
  locations: Record<string, string>
  lanes: Lane[]
  linked: string[]
}

export function visible(config: ProgressConfig, allowed: Set<string>) {
  return allowed.has(config.jointProject) && config.targets.every(t => allowed.has(t.project)) &&
    (config.inputs ?? []).every(t => allowed.has(t.project))
}

// A Home registration is local to this device. An ambiguous or unavailable
// membership falls back to this source only, never a name or remote URL.
function productOf(board: Board, s: Scope, home?: ProgressHome) {
  const id = hash(home ? ['home', home.id] : ['source', s.source])
  const pref = board.productDefaults?.find(p => p.id === id)
  const revision = hash([s.identity, id, home?.revision, pref?.generation])
  const name = String(s.ctx.workbench.catalog().projects.find(p => p.id === s.source)?.name ?? '当前工程')
  return { product: { id, revision, name, saved: !!pref }, pref }
}

export function savePreference(board: Board, s: Session, revision: string, home?: ProgressHome) {
  const { product, pref } = productOf(board, s, home)
  if (product.revision !== revision) conflict('产品分工或工程关联已更新，请重新核对。')
  const { config, binding } = s
  const { jointProject, jointVerifier, reviewChannel, reviewer } = config
  const lanes = new Map(pref?.lanes.map(t => [t.project, t]))
  for (const { project, channel, member, verifier, host, config: verifierDigest } of binding.targets) {
    lanes.set(project, {
      project, channel, member, verifier, verifierDigest, coordinator: host.bot, location: binding.locations![project], linked: !!home?.bound.includes(project),
    })
  }
  // Neither an authorization, a user's selected diff, nor a writable filename
  // can enter a product default. Only the project IDs survive a repair.
  const projects = config.targets.length
    ? [...(pref?.config.inputs ?? []), ...config.targets, ...(config.inputs ?? [])]
    : config.inputs ?? []
  const inputs = [...new Set(projects.map(t => t.project).filter(p => p !== jointProject))].map(project => ({ project }))
  if (inputs.length > 12) conflict('产品默认受测工程超过 12 个，请单独调整产品分工。')
  const saved: ProgressConfig = { targets: [], jointProject, jointVerifier, reviewChannel, reviewer, inputs }
  const seats = assignments(s.ctx, s.identity, s.allowed, saved)
  const review = hash([seats.review, seats.host, seats.joint])
  const locations: Record<string, string> = {}
  for (const id of [jointProject, ...inputs.map(i => i.project)]) {
    if (!binding.locations?.[id] && pref?.linked?.includes(id) && !home?.bound.includes(id))
      conflict('产品中的受测工程已改绑，请先调整产品默认分工。')
    locations[id] = binding.locations![id] ?? pref!.locations[id]
  }
  const linked = Object.keys(locations).filter(p => home?.bound.includes(p))
  const next = { id: product.id, generation: (pref?.generation ?? 0) + 1, config: saved, review, locations, linked, lanes: [...lanes.values()] }
  board.productDefaults = [...(board.productDefaults ?? []).filter(p => p.id !== product.id), next]
}

export function verificationKey(
  board: Board, key: Pick<Session, 'identity' | 'spec' | 'version'>, revision: string, binding: Binding, config: ProgressConfig
) {
  if (config.targets.length || config.inputs?.some(i => i.files?.length) ||
      board.preparations?.some(p => p.spec === key.spec && p.version === key.version)) return
  const work = board.tasks.filter(t => t.scope?.spec === key.spec && t.scope.version === key.version)
  return hash([key.identity, key.spec, key.version, revision, binding, config.jointVerifier, work.map(t => [t.id, t.revision])])
}

export function checkKey(board: Board, s: Session, key: string, home?: ProgressHome) {
  const { product } = productOf(board, s, home)
  if (verificationKey(board, s, product.revision, s.binding, s.config) !== key)
    conflict('验收工程、人员或原任务已变化，请刷新后重新核对。')
}

function legacy(book: Book | undefined) {
  if (!book || book.temporary) return
  return book.config
}

async function checkoutInfo(s: Scope, response: ProgressView, preview: PreviewFacts, pref?: ProductPreference) {
  const relevant = response.options.filter(p => p.project === s.source || p.related || p.channels.length ||
    pref?.config.inputs?.some(i => i.project === p.project))
  for (let offset = 0; offset < relevant.length; offset += 4) {
    await Promise.all(relevant.slice(offset, offset + 4).map(async p => {
      try {
        await s.access(p.project, 'read')
        const c = await preview.checkout(p.project)
        const branch = c.branch && scanStructuredSecrets('分支', c.branch).clean ? c.branch + ' · ' : ''
        p.checkout = branch + c.head.slice(0, 12)
        const lane = pref?.lanes.find(t => t.project === p.project)
        if (lane) {
          const channel = p.channels.find(c => c.id === lane.channel)
          const method = s.ctx.verifiers.listProjectVerifiers(p.project).items.find(v => v.id === lane.verifier)
          if ((!lane.linked || response.home?.bound.includes(p.project)) &&
              lane.location === hash([c.repositoryKey, c.worktreeKey, c.path, c.branch]) &&
              channel?.coordinator === lane.coordinator && channel.members.some(m => m.id === lane.member && m.writable) &&
              method?.enabled && !method.localBrowser && method.configDigest === lane.verifierDigest)
            p.suggested = { channel: lane.channel, member: lane.member, verifier: lane.verifier, saved: true }
          else {
            delete p.suggested
            p.reason = '已保存的研发分工或工作树已变化，请重新选择。'
          }
        }
      } catch {
        delete p.suggested
        p.testable = false
        p.reason = '无法核对工作树或提交版本，请选择可用工程。'
      }
    }))
  }
}

export async function setup(s: Scope, response: ProgressView, preview: PreviewFacts) {
  const { ctx, identity, allowed, source } = s
  const [home, resolved] = await Promise.all([
    progressHome(ctx, identity, allowed, source),
    preview.home().catch(() => { response.notice = '当前 Home 绑定已变化，请核对成员。' }),
  ])
  response.home = home
  if (!response.notice) response.receiver = previewReceiver(s, resolved?.projects.map(p => p.projectId) ?? [])
  response.members = resolved?.projects.filter(p => allowed.has(p.projectId))
    .map(({projectId,entryId,role,readOnly}) => ({project:projectId,entry:entryId,role,readOnly}))
  const board = load(ctx, identity)
  const local = localContext(ctx, allowed)
  const book = board.progress?.find(p => p.spec === s.spec && p.version === s.version)
  const { product, pref } = productOf(board, s, home)
  response.product = product
  response.options = options(ctx, identity, allowed, source, home)
  await checkoutInfo(s, response, preview, pref)
  const selected = board.preparations?.find(p => p.spec === s.spec && p.version === s.version)?.clauses
  const channels = new Set(board.tasks.flatMap(t => t.scope?.spec === s.spec && t.scope.version === s.version &&
    t.scope.clauses.some(c => selected?.includes(c)) && t.stage !== '已结束' && t.channel &&
    t.projects.every(p => allowed.has(p)) && !isDeliveryHistory(local, board, t) ? [t.channel] : []))
  const original = channels.size === 1 ? [...channels][0] : undefined
  const candidate = pref?.config ?? legacy(book)
  if (candidate && visible(candidate, allowed)) {
    try {
      if (pref?.linked?.some(p => p !== source && !home?.bound.includes(p)))
        conflict('产品工程已调整，请核对受测范围。')
      const binding = await bind({ ...s, config: candidate },preview)
      if (pref && pref.review !== hash([binding.review, binding.host, binding.joint]))
        conflict('验收成员、频道或验收方法已调整。')
      if (pref && Object.keys(pref.locations).some(p => binding.locations?.[p] !== pref.locations[p]))
        conflict('已保存的工作树已调整。')
      if (!pref && hash(binding) !== book?.binding) {
        // Upgrades may change the signature. Preserve verified roles as a
        // suggestion only. No file grants or automatic dispatch on migration.
        if (!candidate.targets.length && !candidate.inputs?.some(i => i.files?.length))
          response.recommended = candidate
        conflict('原分工需要重新核对。')
      }
      response.config = candidate
      response.verificationKey = verificationKey(board, s, product.revision, binding, candidate)
    } catch {
      response.notice = '已保存的工程、分工或验收方法有变化，请核对后再验收。'
    }
  } else if (candidate) response.notice = '原执行工程不可访问，请核实授权。'
  if (!response.config) response.recommended ??= recommend(ctx, identity, allowed, response.options, original)
}
