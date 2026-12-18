import { join } from 'node:path'
import { lstatSync, readdirSync } from 'node:fs'
import { z } from 'zod'
import type { EngineeringService } from '../../../../kernel/storage/engineering-worker.js'
import type { ProjectReadiness } from '../../../../protocol/contracts/bot-project-readiness.js'
import { inspectEmptyBaseline } from '../../../execution-sandbox/index.js'
import { directoryPin, directoryState, receipts } from './channel-home-files.js'

export type ProjectEngine = Pick<EngineeringService, 'preview' | 'start' | 'catalog' | 'inspect' | 'cancel'>
const doctor = z.object({ doctor: z.object({ transactions: z.object({ pending: z.array(z.string()) }) }) })

// A clean rollback leaves history in .yss. Only a CLI-verified terminal history
// may count as metadata. Never delete control files to make a target look empty.
export async function cleanRollback(root: string, engine: ProjectEngine, signal: AbortSignal) {
  const control = join(root, '.yss')
  if (!directoryPin(control) || directoryState(root, true).directory !== 'metadata') return false
  if (readdirSync(control).sort().join(',') !== 'lock,transactions' || !directoryPin(join(control, 'transactions')))
    return false
  const lock = lstatSync(join(control, 'lock'))
  if (!lock.isFile() || lock.nlink !== 1) return false
  const checked = z
    .object({
      doctor: z.object({
        transactions: z.object({
          pending: z.array(z.string()).max(0),
          retainedHistory: z.array(z.string()).max(0),
          cleanupPending: z.array(z.string()).max(0).optional(),
          transactions: z
            .array(z.object({ id: z.string().regex(/^[0-9a-f]{32}$/), phase: z.literal('rolled-back') }))
            .min(1),
        }),
      }),
    })
    .safeParse(await engine.inspect(root, signal))
  if (!checked.success) return false
  return checked.data.doctor.transactions.transactions.every(({ id }) => {
    const dir = join(control, 'transactions', id)
    return directoryPin(dir) && readdirSync(dir).sort().join(',') === 'identity.json,journal.jsonl,plan.json'
  })
}

export async function installationState(root: string, engine: ProjectEngine, signal: AbortSignal) {
  try {
    const info = receipts(root)
    if (directoryPin(join(root, '.yss')) && (info.project || directoryPin(join(root, '.yss', 'transactions')))) {
      const result = doctor.safeParse(await engine.inspect(root, signal))
      if (!result.success) return 'invalid'
      if (result.data.doctor.transactions.pending.length) return 'recovery'
    }
    return info.project ? 'installed' : 'none'
  } catch {
    return 'invalid'
  }
}

export async function describeProjects(
  items: ProjectReadiness[],
  engine: ProjectEngine,
  signal: AbortSignal,
  write: boolean,
  profile?: string,
) {
  if (!items.length) return items
  const cap = await engine.catalog(signal).then(
    (c) => ((c.scaffold as { intoEmpty?: boolean })?.intoEmpty ? ('available' as const) : ('legacy' as const)),
    () => 'missing' as const,
  )
  return Promise.all(
    items.map(async (item): Promise<ProjectReadiness> => {
      const root = item.path
      const fallback: ProjectReadiness = { ...item, cli: cap, directory: item.directory ?? 'unavailable', actions: [] }
      if (!root) return fallback
      try {
        const { directory } = directoryState(root)
        const empty = directory === 'empty' || directory === 'metadata'
        const safeHead =
          item.status === 'ready' &&
          !item.parentRoot &&
          empty &&
          (await inspectEmptyBaseline(root).catch(() => undefined))
        const git = item.parentRoot
          ? 'nested'
          : item.status === 'needs_init'
            ? 'none'
            : item.status === 'needs_initial_commit'
              ? 'unborn'
              : item.status === 'ready'
                ? safeHead
                  ? 'empty'
                  : 'ready'
                : 'manual'
        const actions: NonNullable<ProjectReadiness['actions']> = []
        if (item.status === 'ready') actions.push('reuse')
        let yss: ProjectReadiness['yss'] = cap === 'missing' ? 'none' : await installationState(root, engine, signal)
        const info = receipts(root)
        if (info.profile && profile && profile !== info.profile && yss !== 'invalid' && yss !== 'recovery')
          yss = 'mismatch'
        else if (info.project && cap === 'missing') yss = 'installed'
        const arch = info.scaffold?.value.architecture
        const application: ProjectReadiness['application'] =
          arch === 'frontend'
            ? 'vue'
            : arch ||
              (['pom.xml', 'package.json', 'src', 'build.gradle', 'Cargo.toml', 'go.mod'].some((f) =>
                lstatSync(join(root, f), { throwIfNoEntry: false }),
              )
                ? 'other'
                : 'none')
        if (write && !item.parentRoot && (item.canInitialize || safeHead)) {
          actions.push('git')
          if (cap !== 'missing') actions.push('new')
          if (cap === 'available') actions.push('generate')
        } else if (
          write &&
          !item.parentRoot &&
          item.status === 'ready' &&
          !empty &&
          yss === 'none' &&
          cap !== 'missing'
        )
          actions.push('attach')
        return {
          ...item,
          cli: cap,
          directory,
          git,
          application,
          yss,
          profile: info.profile,
          actions,
          reason: safeHead ? '已有空提交，尚未生成工程文件。' : item.reason,
        }
      } catch {
        return { ...fallback, yss: 'invalid', reason: '工程目录或收据无法核实，请先在工程维护中检查。' }
      }
    }),
  )
}
