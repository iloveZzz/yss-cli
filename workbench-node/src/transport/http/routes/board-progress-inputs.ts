import { sha256 } from '../../../protocol.js'
import type { ProgressChanges } from '../../../protocol/board-progress.js'
import type { SpecReader } from '../../../protocol/spec-reader.js'
import { delegationTree as git, verificationSources as sources, type VerificationInputs } from '../../../contexts/execution-sandbox/index.js'
import { conflict, inaccessible } from '../../../contexts/team-forge/index.js'
import { hash, type Candidate, type Execution, type Session, type State } from './board-progress-model.js'
import { progressFile, referencesVerifier } from './board-progress-config.js'

type Preview = Pick<Session, 'ctx' | 'allowed' | 'access' | 'version' | 'source'>
type Checkout = Awaited<ReturnType<Session['ctx']['botsAdmin']['checkout']>>
type Lane = Session['binding']['targets'][number]
type Selection = ProgressChanges['files'][number]['source']

export function requestFor(e: Execution, lane: Lane, candidate: Candidate) {
  const { project, member, files, config, verifier } = lane
  const { job, digest, key } = candidate
  return {
    job, digest, key, project, member, files, config, verifier, signal: e.signal,
    current: async () => {
      await e.check()
      return e.run.candidates[project]?.job === job
    },
  }
}

export function checkoutKey(session: Session, checkout: Checkout) {
  return session.binding.targets.length ? checkout.identity : checkout.managedIdentity
}

// Only the explicitly named non-runner projects contribute committed text.
// Exclude ancillary material and scripts that configure or execute the tests.
export function sourcePath(path: string) {
  return progressFile.safeParse(path).success && sources.safePath(path) &&
    !/(?:^|\/)(?:docs?|examples?|fixtures?|scripts?|tools?|config|test[s]?|deploy|generated|mocks?|vendor|reports?)\/|(?:^|[./_-])(?:test|spec|verify|verifier|checks?|acceptance|combine|config)(?:[./_-]|$)/i.test(path) &&
    /\.(?:[cm]?[jt]sx?|vue|svelte|astro|css|scss|less|html?|java|kt|kts|scala|rs|go|py|rb|php|cs|c|cpp|h|swift|dart|sql|graphql|proto|txt|schema\.json)$/i.test(path)
}

function scripts(session: Preview, project: string) {
  return session.ctx.verifiers.listProjectVerifiers(project).items.flatMap(v => v.command)
}

// An index version and a working-copy version have distinct identities, even
// if one is deleted. Neither an unrelated index entry nor the editor is used.
function versions(row: sources.LocalChange) {
  const result: Selection[] = []
  if (!git.sameImage(row.base, row.index)) result.push('staged')
  if (!git.sameImage(row.working, row.index) && !git.sameImage(row.working, row.base)) result.push('working')
  return result
}

function selected(checkout: Checkout, version: string, clauses: string[], row: sources.LocalChange, source: Selection) {
  const after = source === 'staged' ? row.index : row.working
  const digest = hash([version, [...new Set(clauses)].sort(), checkout.projectId, checkout.managedIdentity, checkout.head, row.path, source,
    git.imageHash(row.base), git.imageHash(row.index), git.imageHash(after)])
  return { digest, after }
}

// Keep the complete replacement region. Common prefixes and suffixes may be
// elided, never changed lines, mode changes, or missing final newlines.
function patch(path: string, before: git.Image, after: git.Image) {
  const lines = (image: git.Image) => image?.text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const a = lines(before), b = lines(after)
  let start = 0, left = a.length, right = b.length
  while (start < left && start < right && a[start] === b[start]) start++
  while (start < left && start < right && a[left - 1] === b[right - 1]) { left--; right-- }
  const description = (image: git.Image) => !image ? '/dev/null' : path + (image.executable ? ' 100755' : ' 100644')
  const format = (sign: string, line: string) => sign + (line.endsWith('\n') ? line : line + '\n\\ No newline at end of file\n')
  const header = '--- ' + description(before) + '\n+++ ' + description(after) + '\n'
  const range = (end: number) => (end === start ? start : start + 1) + ',' + (end - start)
  const minus = a.slice(start, left), plus = b.slice(start, right)
  const diff = header + '@@ -' + range(left) + ' +' + range(right) + ' @@\n' +
    minus.map(line => format('-', line)).join('') + plus.map(line => format('+', line)).join('')
  return { diff, changed: [...minus, ...plus].join('') }
}

// Local suggestions do not send the diff to a model or confer permission. Prefer
// direct clause/file references and explain the exact match in the selected AC.
function recommendations(view: SpecReader, clauses: string[]) {
  const choices = view.acs.filter(row => clauses.includes(row.id))
  if (!choices.length || choices.length !== new Set(clauses).size) conflict('验收范围已变化，请重新选择条款。')
  const rules = choices.map(ac => {
    const linked = view.frs.filter(f => ac.frRefs?.includes(f.id))
    const text = [ac, ...linked].flatMap(row => [row.title, row.summary, ...row.cells ?? []]).join(' ').toLowerCase()
    const terms = [...new Set(text.match(/[a-z][a-z0-9_-]{3,39}|[\p{Script=Han}]{3,20}/gu) ?? [])]
      .filter(term => !/^(?:(?:ac|fr)-|(?:true|false|null|return|class|test|function|验收条件|用户操作|已完成|预期结果)$)/.test(term))
    return { id: ac.id, refs: [ac.id, ...linked.map(f => f.id)], text, terms: terms.slice(0, 32) }
  })
  return (path: string, changed: string) => {
    const name = path.toLowerCase()
    const material = name + '\n' + changed.toLowerCase()
    // Apply the same ID boundaries as the Spec reader. AC-1 must not
    // recommend a file for AC-10, even if the ID also occurs in a cell.
    const refs = new Set(material.match(/(?<![a-z0-9_-])(?:ac|fr)(?:-[a-z0-9]+)+(?![a-z0-9_-])/g) ?? [])
    for (const rule of rules) {
      if (rule.text.includes(name)) return rule.id + ' 的要求直接提到该文件'
      const ref = rule.refs.find(id => refs.has(id.toLowerCase()))
      if (ref) return rule.id + ' 关联的编号 ' + ref + ' 出现在文件名或差异中'
    }
    for (const rule of rules) {
      const term = rule.terms.find(word => material.includes(word))
      if (term) return rule.id + ' 与文件名或差异均包含「' + term + '」'
    }
  }
}

export async function previewChanges(session: Preview, project: string, view: SpecReader, clauses: string[]): Promise<ProgressChanges> {
  if (!session.allowed.has(project) || !session.allowed.has(session.source) || view.projectId !== session.source ||
      view.version !== session.version) inaccessible()
  await session.access(session.source, 'read')
  await session.access(project, 'read')
  const checkout = await session.ctx.botsAdmin.checkout(project)
  const suggest = recommendations(view, clauses)
  const commands = scripts(session, project)
  const { changes, excluded } = await sources.localChanges(checkout.path, checkout.head, sourcePath)
  const files: ProgressChanges['files'] = []
  let skipped = excluded, bytes = 0
  for (const row of changes) {
    const { path } = row
    if (referencesVerifier(commands, [path])) { skipped++; continue }
    for (const source of versions(row)) {
      const { digest, after } = selected(checkout, session.version, clauses, row, source)
      const { diff, changed } = patch(path, row.base, after)
      const length = Buffer.byteLength(diff)
      if (length > 128 * 1024 || bytes + length > 1024 * 1024 || !sources.safeText(diff)) { skipped++; continue }
      bytes += length
      const reason = suggest(path, changed)
      files.push({ path, digest, diff, source, recommended: !!reason, reason: reason ?? '未匹配所选条款，请核对是否相关' })
    }
  }
  await session.access(project, 'read')
  await session.access(session.source, 'read')
  if ((await session.ctx.botsAdmin.checkout(project)).identity !== checkout.identity)
    conflict('预览期间版本或暂存内容已改变，请重新读取。')
  files.sort((a,b) => Number(b.recommended) - Number(a.recommended) || a.path.localeCompare(b.path))
  return { project, head: checkout.head, files, ...(skipped ? { notice: '已排除受保护、敏感、超限或不支持的文件。' } : {}) }
}

async function localSelection(session: Session, checkout: Checkout) {
  const project = checkout.projectId
  const input = session.config.inputs?.find(row => row.project === project)
  const chosen = input?.files ?? []
  const overlay = new Map<string, git.Image>()
  if ((input?.head || chosen.length) && input?.head !== checkout.head) conflict('受测提交已变化，请重新核对。')
  if (!chosen.length) return overlay
  const clauses = input?.clauses
  if (!clauses?.length) conflict('请选择与预览一致的验收条款。')
  const paths = chosen.map(row => row.path)
  const commands = scripts(session, project)
  const joint = scripts(session, session.config.jointProject)
  if (paths.length > 20 || new Set(paths).size !== paths.length || paths.some(p => !sourcePath(p)) ||
      referencesVerifier(commands, paths) || referencesVerifier(joint, paths.map(p => project + '/' + p)))
    conflict('所选改动包含重复文件、受保护路径或验证命令。')
  const { changes } = await sources.localChanges(checkout.path, checkout.head, p => paths.includes(p))
  for (const file of chosen) {
    const row = changes.find(item => item.path === file.path)
    const match = row && versions(row).map(source => selected(checkout, session.version, clauses, row, source))
      .find(item => item.digest === file.digest)
    if (!row || !match || Buffer.byteLength(patch(row.path, row.base, match.after).diff) > 128 * 1024)
      conflict('选入的暂存或工作区版本已变化，或文件不可用。请重新预览差异。')
    overlay.set(file.path, match.after)
  }
  return overlay
}

// A written repair is the only automatic overlay. Read it back from its own
// receipt, never by sweeping the current working directory or a sibling AC.
async function repairFiles(session: Session, lane: Lane, run?: State, candidate?: Execution) {
  const overlay = new Map<string, git.Image>()
  if (!run) return overlay
  const { project, member, files, config, verifier } = lane
  const pending = candidate && run.candidates[project]
  const source = pending ?? run.previous[project]
  if (!source) return overlay
  const { job, key, digest, written } = source
  if (key !== hash([run.id, project]) || !pending && !written) conflict('缺少本条款对应的写回回执。')
  const next = !pending && run.step === 'develop' ? run.candidates[project] : undefined
  if (next && (next.key !== key || next.pending || next.written)) conflict('返修候选状态与原写回不符。')
  const service = session.ctx.botDelegation.boardRuns
  const request = pending && candidate ? requestFor(candidate, lane, pending) : {
    job, key, digest, project, member, files, config, verifier,
    current: async () => {
      await session.access(project, 'read')
      return run.previous[project]?.job === job && session.allowed.has(project) &&
        (!next || run.step === 'develop' && run.candidates[project]?.job === next.job)
    },
  }
  const prior = next && written ? await service.previousFiles(
    { ...request, job: next.job, digest: next.digest }, { id: written.id, job, digest }
  ) : undefined
  if (written) {
    const receipt = prior?.receipt ?? await service.checkWritten({ ...request, id: written.id })
    if (receipt.id !== written.id || receipt.digest !== digest || receipt.evidence !== written.evidence || receipt.head !== written.head)
      conflict('写回回执或验证依据已变化，请核对原任务。')
  }
  for (const row of prior?.files ?? await service.candidateFiles(request)) {
    if (!files.includes(row.path) || overlay.has(row.path)) conflict('候选文件超出了本次授权。')
    const text = row.content === null ? null : new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(row.content)
    overlay.set(row.path, text === null ? null : { text, executable: row.executable })
  }
  if (!overlay.size) conflict('原候选没有可核对的文件。')
  return overlay
}

export async function inputs(session: Session, candidate?: Execution, state?: State): Promise<VerificationInputs> {
  const { ctx, config, binding, version } = session
  const run = state ?? ('run' in session ? (session as Execution).run : undefined)
  const readOnly = !binding.targets.length
  if ((candidate && readOnly) || (config.targets.length === 0) !== readOnly ||
      (!readOnly && config.inputs?.some(i => i.files?.length || binding.targets.some(t => t.project === i.project))))
    conflict('验收选入的人工改动不能用于修复或写回。')
  if (hash(binding.inputs ?? []) !== hash(config.inputs ?? [])) conflict('受测仓库或选入的版本已变化，请重新核对。')
  const files: VerificationInputs['files'] = []
  const candidates: NonNullable<VerificationInputs['manifest']>['candidates'] = []
  const projects = new Set([config.jointProject, ...binding.targets.map(t => t.project), ...(config.inputs ?? []).map(i => i.project)])
  for (const project of projects) {
    if (!session.allowed.has(project) || !Object.hasOwn(binding.checkouts, project)) inaccessible()
    await session.access(project, 'read')
  }
  let trialOverlay: VerificationInputs['trialOverlay']
  let bytes = 0
  for (const project of projects) {
    const checkout = await ctx.botsAdmin.checkout(project)
    const identity = checkoutKey(session, checkout)
    if (checkout.projectId !== project || identity !== binding.checkouts[project]) conflict('受测工程的检出或版本已变化，请重新核对。')
    const lane = binding.targets.find(t => t.project === project)
    const joint = project === config.jointProject
    if (!readOnly && !lane && !config.inputs?.some(i => i.project === project)) continue
    const overlay = lane ? await repairFiles(session, lane, run, candidate) : await localSelection(session, checkout)
    const paths = lane?.files ?? [...overlay.keys()]
    const base = lane || joint
      ? git.committedFiles(checkout.path, checkout.head, paths)
      : await sources.committed(checkout.path, checkout.head, sourcePath)
    if (joint && overlay.size) {
      trialOverlay = { projectId: project, baseline: checkout.head, changes: Array.from(overlay, ([path, after]) =>
        ({ path, before: base.get(path) ?? null, after })) }
    }
    const exposed = lane?.files ?? [...new Set([...base.keys(), ...overlay.keys()])].sort()
    if (!joint && !exposed.length) conflict('受测仓库没有可传给验证器的安全源码，请核对工程和提交。')
    // A receipt for one AC cannot be projected into another AC's batch. For
    // uncommitted candidates the worktree planner has checked the preimage.
    const pending = candidate?.run.candidates[project]
    if (lane && run) git.assertUnstagedMany(checkout.path, exposed)
    const changes = exposed.map(path => {
      const row = overlay.has(path) ? overlay.get(path) : base.get(path)
      if (!sources.safePath(path)) conflict('受测文件路径不安全，已停止传递。')
      if (lane && run && !(pending && !pending.written && overlay.has(path)) &&
          !git.sameImage(git.diskImage(checkout.path, path), row ?? null))
        conflict('修复范围内存在人工改动或其他条款的写回。已保留现场，请重新选择本次受测版本。')
      if (row) {
        bytes += Buffer.byteLength(row.text)
        if (bytes > 12 * 1024 * 1024 || files.length >= 4096 || !sources.safeText(row.text))
          conflict('受测材料包含敏感内容、二进制或超出 4096 个文件、12 MiB 的组合上限。')
        files.push({ projectId: project, path, text: row.text, digest: sha256(row.text) })
      }
      return { path, deleted: !row, executable: !!row?.executable }
    })
    const content = files.filter(f => f.projectId === project).map(f => f.digest)
    const chosen = config.inputs?.find(i => i.project === project)?.files ?? []
    const snapshot = hash([identity, changes, content, ...(chosen.length ? [chosen] : [])])
    candidates.push({ projectId: project, baseline: checkout.head, snapshot, changes })
  }
  for (const project of projects) {
    await session.access(project, 'read')
    if (checkoutKey(session, await ctx.botsAdmin.checkout(project)) !== binding.checkouts[project])
      conflict('准备期间受测版本已变化，请重新核对。')
  }
  const manifest = { specDigest: version, candidates }
  return { manifest, files, trialOverlay, digest: hash([manifest, binding.checkouts[config.jointProject], binding.joint]) }
}
