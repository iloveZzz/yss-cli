import { z } from 'zod'
import { WorkbenchError } from '../../../protocol.js'

const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const zone = z.string().trim().min(1).max(128).refine(value => {
  try {
    // Numeric UTC offsets have no transition rules and aren't IANA names.
    return !/^[+-]/.test(value) && !!new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone
  } catch { return false }
}, '请填写 IANA 时区，例如 Asia/Shanghai。')
const date = z.union([z.iso.datetime({ offset: true }), z.iso.datetime({ local: true })])
export const timingSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('once'), zone, at: date }),
  z.strictObject({ kind: z.literal('interval'), zone, at: date, minutes: z.int().min(5).max(525600) }),
  z.strictObject({ kind: z.literal('daily'), zone, time: localTime }),
  z.strictObject({ kind: z.literal('weekly'), zone, time: localTime, weekdays: z.array(z.int().min(0).max(6)).min(1).max(7) }),
  z.strictObject({ kind: z.literal('cron'), zone, expression: z.string().trim().min(1).max(256) }),
])
export type Timing = z.infer<typeof timingSchema>

function invalid(detail = '请使用五字段 Cron，支持数字、逗号、范围和步长。'): never {
  throw new WorkbenchError('INVALID_INPUT', detail, 400)
}
function field(input: string, min: number, max: number) {
  const values = new Set<number>()
  for (const piece of input.split(',')) {
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(piece)
    if (!match || (match[1] === '*' && match[2])) invalid()
    const start = match[1] === '*' ? min : Number(match[1])
    const end = match[2] ? Number(match[2]) : match[1] === '*' || match[3] ? max : start
    const step = Number(match[3] ?? 1)
    if (start < min || end > max || start > end || !Number.isSafeInteger(step) || step < 1) invalid()
    for (let i = start; i <= end; i += step) values.add(i)
  }
  return values
}

function calendar(rule: Exclude<Timing, { kind: 'interval' | 'once' }>) {
  const fields = rule.kind === 'cron' ? rule.expression.split(/\s+/)
    : [...rule.time.split(':').reverse(), '*', '*', rule.kind === 'daily' ? '*' : rule.weekdays.join(',')]
  if (fields.length !== 5) invalid()
  const minutes = field(fields[0], 0, 59)
  const hours = field(fields[1], 0, 23)
  const days = field(fields[2], 1, 31)
  const months = field(fields[3], 1, 12)
  const weekdays = field(fields[4], 0, 7)
  if (weekdays.has(7)) weekdays.add(0)
  const slots = [...hours].flatMap(hour => [...minutes].map(minute => hour * 60 + minute)).sort((a, b) => a - b)
  if (slots.some((slot, i) => (slots[i + 1] ?? slots[0] + 1440) - slot < 5)) {
    invalid('两次执行至少相隔 5 分钟。')
  }
  return { slots, matches(day: Date) {
    if (!months.has(day.getUTCMonth() + 1)) return false
    const monthDay = days.has(day.getUTCDate())
    const weekDay = weekdays.has(day.getUTCDay())
    return fields[2].startsWith('*') || fields[4].startsWith('*') ? monthDay && weekDay : monthDay || weekDay
  } }
}

const dayMs = 86_400_000
const minuteMs = 60_000

/** One local calendar slot fires once. Skip gaps and select the earlier instant in a fold. */
export function occurrence(rule: Timing, reference: number, direction: 1 | -1 = 1): number | null {
  if (rule.kind === 'once' || rule.kind === 'interval') {
    let start = Date.parse(rule.at)
    if (!/(Z|[+-]\d\d:\d\d)$/.test(rule.at)) {
      // Resolve a datetime-local field against the selected IANA zone, regardless of the machine zone.
      const around = Date.parse(rule.at + 'Z')
      const daily = { kind: 'daily' as const, zone: rule.zone, time: rule.at.slice(11, 16) }
      const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: rule.zone, dateStyle: 'short', timeStyle: 'short' })
      const match = [around - 2 * dayMs, around - dayMs, around].map(ref => occurrence(daily, ref))
        .find(ms => ms !== null && calendar.format(ms).replace(' ', 'T') === rule.at.slice(0, 16))
      if (!match) invalid('该时区没有这个本地时间，请避开夏令时跳过的时段。')
      start = match + around % minuteMs
    }
    if (direction === 1 ? start > reference : start === reference) return start
    if (rule.kind === 'once') return direction < 0 && start < reference ? start : null
    if (direction < 0 && start > reference) return null
    const period = rule.minutes * minuteMs
    return start + (Math.floor((reference - start) / period) + (direction === 1 ? 1 : 0)) * period
  }
  const { slots, matches } = calendar(rule)
  if (direction < 0) slots.reverse()
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: rule.zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
  function local(ms: number) {
    const p = Object.fromEntries(formatter.formatToParts(ms).map(part => [part.type, Number(part.value)]))
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
  }
  const today = Math.floor(local(reference) / dayMs) * dayMs
  // Leap day on a century boundary may be eight years away. Check calendar days, never individual UTC minutes.
  for (let n = 0; n < 366 * 9; n++) {
    const day = today + direction * dayMs * n
    if (!matches(new Date(day))) continue
    const offsets = [...new Set([-1, 0, 1, 2].map(d => {
      const ms = day + d * dayMs
      return local(ms) - ms
    }))].sort((a, b) => b - a)
    for (const slot of slots) {
      const wallClock = day + slot * minuteMs
      const instant = offsets.map(offset => wallClock - offset).find(ms => local(ms) === wallClock)
      if (instant !== undefined && (direction === 1 ? instant > reference : instant <= reference)) return instant
    }
  }
  invalid('该时间规则没有有效日期。')
}

export function previewTimes(rule: Timing, after = Date.now()) {
  const result: string[] = []
  for (let i = 0; i < 5; i++) {
    const ms = occurrence(rule, after)
    if (ms === null) break
    result.push(new Date(ms).toISOString())
    after = ms
  }
  return result
}
