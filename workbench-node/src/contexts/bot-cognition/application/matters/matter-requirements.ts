import type { MatterCheck } from '../../../../protocol/contracts/bot-matter.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import type { MatterContext } from './matter-selection.js'
import { implementationAreas } from './matter-spec.js'

export function validScope(path: string): boolean {
  if (!path || /[\\:*?"<>|\u0000-\u001f]/.test(path)) return false
  return path.replace(/\/$/, '').split('/').every(part =>
    Boolean(part) && part !== '.' && part !== '..' && part === part.trim() && !part.endsWith('.'))
}

type Sources = NonNullable<MatterCheck['requiredSources']>
type File = Sources['files'][number]
const same = (a: File, b: File) => a.projectId === b.projectId && a.path === b.path

// A new submission can demonstrate additional dependencies, never remove one.
export function merge(base: Sources, extra: Sources): Sources {
  const files = [...base.files]
  for (const f of extra.files) if (!files.some(other => same(f, other))) files.push(f)
  return { names: [...new Set([...base.names, ...extra.names])], files }
}

export function memberRole(ctx: MatterContext, id: string) {
  return ctx.roles?.[id] ?? (/^(web|frontend|front|ui)$/i.test(id) ? 'frontend' : /^(api|backend|server)$/i.test(id) ? 'backend' : '')
}

// Seed unambiguous cross-project checks before the first report. Legacy cards retain the
// original successful proof, including indirect dependencies, even after it became stale.
export function publishSources(m: MatterRecord, ctx: MatterContext) {
  if (!m.projectId) return
  const writers = m.specSource ? m.plan?.steps.filter(s => s.write) ?? [] : []
  const writer = writers.length === 1 ? writers[0] : undefined
  for (const c of m.checks) {
    if (c.requiredSources) continue
    const original = m.evidence.find(e => e.checkId === c.id && e.passed && !c.needsSources)
    // A native combination proves the frozen inputs. Its observed file set is not a new permission or AC.
    if (original?.combination) continue
    if (original) {
      c.requiredSources = { names: original.dependsOn, files: original.files ?? [] }
      continue
    }
    const joint = /跨(?:仓|工程|项目)|联调|前后端|前端.*后端|后端.*前端/
    const sample = /固定(?:空|样本)|不请求后端/.test(c.expected)
    // A mention of an unchanged project is not an evidence dependency. Keep
    // explicit read-only checks, named files and genuine integration checks.
    const scope = c.expected + ' ' + m.goal
    const dependency = writer?.role === 'frontend'
      ? /(?:只读|读取|依赖|请求|访问|实测|比对|核对|核验|验证|取证).{0,8}(?:后端|服务端)|(?:后端|服务端).{0,6}(?:只读|日志|取证|响应|返回)/.test(scope)
      : writer?.role === 'backend' && /(?:只读|读取|依赖|实测|核对|验证|取证).{0,8}前端|前端.{0,6}(?:只读|取证)/.test(scope)
    const linked = !sample && (dependency || joint.test(c.expected) || (joint.test(m.goal) &&
      /请求|响应|返回行|返回结果|清空|第二页|契约/.test(c.expected) && !/仅前端|独立/.test(c.expected)))
    if (!linked && !(sample && joint.test(m.goal))) continue
    const areas = writer && !sample && !dependency && !/跨(?:仓|工程|项目)|联调|前后端/.test(scope)
      ? implementationAreas([c.expected]) : []
    const single = writer && areas.length === 1 && areas[0] === writer.role
    const names = new Set<string>()
    const roles = single ? [writer.role] : sample ? ['frontend'] : ['frontend', 'backend']
    let resolved = 0
    for (const role of roles) {
      const planned = m.plan?.steps.filter(s => s.role === role) ?? []
      const projects = new Set((planned.length ? planned.map(s => s.projectId)
        : ctx.memberIds.filter(id => memberRole(ctx, id) === role).map(id => ctx.projectsByMember?.[id]))
        .filter((v): v is string => !!v))
      if (projects.size === 1) {
        names.add([...projects][0]!)
        resolved++
      }
    }
    const ids = ctx.projectIds ?? []
    if (sample) {
      if (names.size === 1) c.requiredSources = { names: [...names], files: [] }
      continue
    }
    if (!names.size && ids.length === 2) ids.forEach(id => names.add(id))
    const mentioned = c.expected.split(/[^a-zA-Z0-9._-]+/u)
    for (const id of ids) if (mentioned.includes(id)) names.add(id)
    const sharedProject = resolved === 2 && names.size === 1 && !/跨(?:仓|工程|项目)/.test(c.expected + ' ' + m.goal)
    if (names.size < 2 && !sharedProject && !(single && resolved === 1)) { c.needsSources = true; continue }
    const files: File[] = []
    for (const match of c.expected.matchAll(/(?:后端|前端)?\s*([a-zA-Z0-9._-]+)\s*(?:的|:|：|\/)\s*([a-zA-Z0-9_./-]+\.[a-z0-9]+)/gi)) {
      if (names.has(match[1]!) && validScope(match[2]!)) files.push({ projectId: match[1]!, path: match[2]! })
    }
    // A named implementation file in the agreed response check belongs to the service,
    // even before the first contributor chooses what to report.
    if (/筛选逻辑|响应逻辑|后端逻辑/.test(c.expected)) {
      const services = new Set(ctx.memberIds.filter(id => memberRole(ctx,id) === 'backend')
        .map(id => ctx.projectsByMember?.[id]).filter((v): v is string => !!v && names.has(v)))
      if (services.size === 1) {
        for (const match of c.expected.matchAll(/(?:筛选逻辑|响应逻辑|后端逻辑)[^\w./-]{0,6}([\w./-]+\.[a-z0-9]+)/gi)) {
          const file = { projectId: [...services][0]!, path: match[1]! }
          if (validScope(file.path) && !files.some(f => same(f,file))) files.push(file)
        }
      }
    }
    c.requiredSources = { names: [...names], files }
    c.needsSources = false
  }
}

export function coverage(c: MatterCheck, actual: Sources) {
  if (c.needsSources) return '必需工程尚未明确，需由主持助手核实验收来源。'
  const required = c.requiredSources
  if (!required) return
  const missing = required.names.filter(name => !actual.names.includes(name))
  const other = actual.names.filter(name => !required.names.includes(name))
  const files = required.files.filter(file => !actual.files.some(f => same(f, file)))
  if (missing.length || files.length) {
    const mismatch = missing.length && other.length ? '来源不符，' + other.join('、') + ' 不能替代 ' + missing.join('、') + '。' :
      files.some(f => actual.files.some(a => a.projectId === f.projectId)) ? '文件与原验收依据不符。' : ''
    return mismatch + '仍缺必需来源：' + [...missing, ...files.map(f => f.projectId + ':' + f.path)].join('、') + '。请补交对应实测。'
  }
}

export function retainSources(c: MatterCheck, actual: Sources) {
  c.requiredSources = merge(c.requiredSources ?? { names: [], files: [] }, actual)
}
