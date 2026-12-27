import { scanStructuredSecrets } from '../../../contexts/bot-cognition/index.js'
import { conflict, inaccessible } from '../../../contexts/team-forge/index.js'
import type { ProgressHome } from '../../../protocol/board-progress.js'
import { hash, type Services, type Session } from './board-progress-model.js'

function live(ctx: Services, identity: string, allowed: Set<string>, source: string) {
  ctx.assertActive()
  if (!allowed.has(source) || ctx.teamBridge.team.memoryIdentity() !== identity) inaccessible()
}

async function prepare(ctx: Services, identity: string, allowed: Set<string>, source: string) {
  live(ctx, identity, allowed, source)
  const home = await ctx.specGovernance.taskHome(source, allowed)
  live(ctx, identity, allowed, source)
  if (!home) return
  const label = (s: string) => s.normalize('NFC').toLowerCase()
  const hidden = new Set(home.hidden.map(label))
  const safe = (s: string) => !hidden.has(label(s)) && scanStructuredSecrets('工程标识', s).clean
  const index = new Map<string, (typeof home.rows)[number]['choices'][number]>()
  const rows = home.rows.flatMap(({ entry, choices }) => {
    if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,63}$/u.test(entry) || !safe(entry)) return []
    const visible = choices.flatMap(choice => {
      const { name, branch, project } = choice
      if (!name || name.length > 128 || /[\\/\p{Cc}\p{Cf}]/u.test(name) || !safe(name)) return []
      const key = hash([identity, choice.key])
      index.set(key, choice)
      const showBranch = /^[\p{L}\p{N}_][\p{L}\p{N}_./-]{0,95}$/u.test(branch) && safe(branch)
      return [{ key, name, project, branch: showBranch ? branch : undefined }]
    })
    return [{ entry, choices: visible }]
  })
  const revision = hash([identity, source, home.identity, home.bound, rows])
  const view: ProgressHome = { id: home.id, revision, bound: home.bound, rows }
  return { view, index, append: home.append }
}

export async function progressHome(ctx: Services, identity: string, allowed: Set<string>, source: string) {
  return (await prepare(ctx, identity, allowed, source))?.view
}

export async function applyProgressHome(
  ctx: Services, identity: string, allowed: Set<string>, source: string, access: Session['access'],
  input: { revision: string; choices: string[] }, assertCurrent?: () => void,
) {
  await access(source, 'write')
  const plan = await prepare(ctx, identity, allowed, source)
  if (!plan || plan.view.revision !== input.revision || !input.choices.length)
    conflict('产品工程或可用检出有变化，请刷新后重新选择。')
  const selected = input.choices.map(key => {
    const choice = plan.index.get(key)
    if (!choice) conflict('所选工程已不可用，请重新核对。')
    return choice
  })
  // A new registration requires local creation authority as well as access
  // to its parent project. A previous preview never grants permission.
  for (const id of new Set(selected.flatMap(c => [c.owner, c.project]))) await access(id, 'write')
  await plan.append(selected, () => {
    live(ctx, identity, allowed, source)
    assertCurrent?.()
  })
}
