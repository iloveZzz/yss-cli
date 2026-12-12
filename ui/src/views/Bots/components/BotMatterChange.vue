<script setup lang="ts">
import { computed, reactive } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { MatterCommand } from '@/services/workbench-matters'
import type { useBotMatters } from '../hooks/useBotMatters'
import { scopeLabels, type MatterDialog } from '../schemas/channel-matter'

const props = defineProps<{
  action: MatterDialog
  matters: ReturnType<typeof useBotMatters>
  name: (id: string) => string
  project: (id: string) => string
}>()
const emit = defineEmits<{ action: [action: MatterDialog] }>()
const item = props.matters.current!
const move = item.sourceChange
const hold = item.writeHolds?.find(h => h.group.length > 1) ?? item.writeHolds?.[0]
const rows = props.matters.items.filter(m => hold?.group.includes(m.id)).map(m => {
  const stop = m.writeHolds?.find(h => h.id === hold?.id)
  const closed = ['stopping','completed','terminated'].includes(m.status)
  const pending = m.rounds.filter(r => stop?.jobIds.includes(r.jobId) && ['running','waiting','unverifiable'].includes(r.status))
  const inflight = m.rounds.filter(r => stop?.jobIds.includes(r.jobId))
  const uncertain = [...new Set(inflight.flatMap(r => r.pendingPaths ?? []))]
  const scopes = m.scopes.filter(s => !s.withdrawnAt && stop?.actors.includes(s.assistantId)).map(s => {
    const actor = (r: typeof m.rounds[number]) => r.assistantId === s.assistantId && r.projectId === s.projectId
    const covers = (path: string) => s.scope.endsWith('/') ? path.startsWith(s.scope) : path === s.scope
    const paths = m.rounds.filter(actor).flatMap(r => r.changedFiles).filter(covers)
    const missing = inflight.filter(actor).flatMap(r => r.pendingPaths ?? []).filter(covers)
    return { ...s, paths: Array.from(new Set([...paths, ...missing])), missing }
  })
  const groups = new Map<string, typeof scopes>()
  for (const s of scopes) {
    const key = JSON.stringify([s.assistantId, s.projectId, s.checkout, s.impact, s.status])
    const existing = groups.get(key)
    if (existing) existing.push(s)
    else groups.set(key, [s])
  }
  const grants = [...groups.values()].map(entries => ({
    first: entries[0]!,
    left: entries.filter(s => !s.paths.length || s.scope.endsWith('/')).map(s => s.scope),
    written: entries.flatMap(s => s.paths.map(path => ({ path, key: s.id + ':' + path, pending: s.missing.includes(path) }))),
  }))
  const approved = scopes.filter(s => s.status === 'approved')
  const exact = approved.length && approved.every(s => !s.scope.endsWith('/'))
  const planned = new Set(approved.map(s => s.projectId + ':' + s.scope))
  const touched = new Set(approved.flatMap(s => s.paths.map(path => s.projectId + ':' + path)))
  return { m, closed, stop, pending, scopes, grants, uncertain, remaining: exact ? planned.size - touched.size : undefined }
})
const projects = [...new Set(props.matters.projectOptions.map(p => p.projectId))]
const sources = [...new Set([...projects, ...Object.keys(item.versions)])]
const originals = [...new Set(item.checks.flatMap(c => c.requiredSources?.names ?? []))]
const form = reactive({
  checked: new Set<string>(), restore: new Set<string>(), partial: new Set<string>(), selected: new Set<string>(),
  from: '', to: '', proof: '', path: '', files: '', reason: '', check: '', confirmed: false,
})
const resume = (id: string) => rows.length === 1 || form.restore.has(id)
const outdated = computed(() => rows.length !== hold?.group.length || rows.some(({m,stop}) =>
  !stop || props.matters.items.find(row => row.id === m.id)?.version !== m.version))
const blocked = computed(() => props.action === 'reviewWrites'
  ? outdated.value || rows.some(({m,pending,uncertain}) => resume(m.id) && (m.takenOver || pending.length > 0 || (!!uncertain.length && !form.checked.has(m.id))))
  : props.action === 'replaceSource' && (!move || !form.confirmed))
const label = computed(() => {
  if (props.action === 'replaceSource') return '确认替换并重新验收'
  if (props.action !== 'reviewWrites') return ''
  if (outdated.value) return '请关闭后重新核对'
  if (rows.length === 1) return rows[0]?.pending.length ? '等待退出核对' : '恢复并继续所列修改'
  const count = form.restore.size
  if (!count) return rows.length + ' 项保持停写'
  if (count === 1 && rows.length === 2 && rows.some(r => resume(r.m.id) && r.m.goal.includes('导出')) &&
    rows.some(r => !resume(r.m.id) && r.m.goal.includes('分页'))) return '只停分页，恢复导出'
  return '恢复 ' + count + ' 项，保留 ' + (rows.length - count) + ' 项停写'
})
function toggle(set: Set<string>, key: string, enabled: boolean) {
  if (enabled) set.add(key)
  else set.delete(key)
}
function build(requestId: string): MatterCommand {
  const base = { matterId: item.id, version: item.version, requestId }
  const action = props.action
  if (blocked.value) throw new Error('请重新核对待处理条件。')
  if (action === 'reviewWrites' && hold) {
    return { ...base, action, holdId: hold.id, choices: rows.map(({m,scopes}) => ({
      matterId: m.id, version: m.version, resume: resume(m.id), verifiedExit: form.checked.has(m.id),
      partial: scopes.flatMap(s => s.paths.filter(p => form.partial.has(s.id + ':' + p)).map(path => ({ scopeId: s.id, path }))),
    })) }
  }
  if (action === 'replaceSource' || action === 'keepSource' || action === 'addRepair') return { ...base, action }
  const paths = form.files.split('\n').map(s => s.trim()).filter(Boolean)
  if (action === 'requireSources') {
    if (!form.check || !form.selected.size) throw new Error('请选择验收项及其必需来源。')
    return { ...base, action, checkId: form.check, names: [...form.selected], files: paths.map(line => {
      const i = line.indexOf(':')
      if (i <= 0 || !line.slice(i + 1).trim()) throw new Error('每行填写工程 ID、英文冒号和相对路径。')
      return { projectId: line.slice(0,i).trim(), path: line.slice(i + 1).trim() }
    }) }
  }
  if (action !== 'proposeSource' || !form.from || !form.to || !form.proof || !form.path.trim() || !paths.length || !form.reason.trim())
    throw new Error('请选定双方工程，填写交接依据、变更说明和需重新核实的文件。')
  return { ...base, action, from: form.from, to: form.to, reason: form.reason.trim(),
    proof: form.proof + ':' + form.path.trim(), files: paths.map(path => ({ projectId: form.to, path })) }
}
defineExpose({ build, blocked, label })
</script>

<template>
  <template v-if="action === 'reviewWrites' && hold">
    <p class="font-medium">{{ hold.prompt }}</p>
    <p class="text-muted-foreground">{{ rows.length > 1 ? '勾选的事项保持停写，取消勾选才会恢复。' : '' }}关闭后保持停写。原许可、必要审批和自动额度仍有效。</p>
    <section v-for="{m,closed,stop,scopes,grants,pending,uncertain,remaining} in rows" :key="m.id" class="grid gap-2 rounded-lg border p-3">
      <label class="hold-choice">
        <Checkbox v-if="rows.length > 1" :model-value="!resume(m.id)" :disabled="closed || m.takenOver || !!pending.length"
          @update:model-value="v => toggle(form.restore, m.id, v === false)" />
        <strong>{{ m.goal }} · {{ closed ? '已停止办理' : pending.length ? '等待安全退出' : resume(m.id) ? '核对恢复范围' : '保持停写' }}</strong>
      </label>
      <p>{{ stop?.actors.map(name).join('、') }} · {{ pending.length ? pending.length + ' 个执行待核对，已拦截后续写入' : '已拦截后续写入' }}</p>
      <p v-if="remaining !== undefined" class="rounded-md bg-muted/60 px-3 py-2 font-medium tabular-nums">已修改 {{ scopes.filter(s => s.status === 'approved' && s.paths.length && !s.missing.length).length }} 个 · 待核对 {{ uncertain.length }} 个 · 未开始 {{ remaining }} 个</p>
      <p v-if="uncertain.length" class="text-amber-800">文件写入待核对 · {{ uncertain.join('、') }}</p>
      <label v-if="uncertain.length && !pending.length && resume(m.id)" class="hold-choice">
        <Checkbox :model-value="form.checked.has(m.id)" @update:model-value="v => toggle(form.checked, m.id, v === true)" />
        已核对退出结果与实际差异。未完成文件请在下方勾选，其余跳过。
      </label>
      <p v-if="m.takenOver" class="text-amber-800">已接管。先恢复主持，再单独核对停写。</p>
      <p v-if="pending.length" class="text-muted-foreground">等待执行端确认退出。已发生的修改不会自动撤回，核对前不能恢复或签收。</p>
      <div v-for="{first: s, left, written} in grants" :key="s.id" class="grid gap-1.5 border-t pt-2">
        <strong>{{ name(s.assistantId) }} · {{ project(s.projectId) }} · {{ scopeLabels[s.status] }}</strong>
        <p class="text-muted-foreground">检出 {{ s.checkout }} · {{ s.impact }}</p>
        <p v-if="s.status === 'revoked' || s.status === 'rejected'" class="text-amber-800">原许可不可用，需重新申请并批准。</p>
        <p v-if="left.length">{{ s.status === 'approved' ? '待办范围' : '申请范围' }} · {{ left.join('、') }}</p>
        <template v-if="written.length">
          <p v-if="pending.length || !resume(m.id) || s.status !== 'approved'">已记录修改 · {{ written.filter(f => !f.pending).map(f => f.path).join('、') || '暂无' }}</p>
          <template v-else>
            <p>以下文件默认跳过。仅勾选已核清、仍有工作未完成的文件。</p>
            <label v-for="file in written" :key="file.key" class="hold-choice">
              <Checkbox :model-value="form.partial.has(file.key)" @update:model-value="v => toggle(form.partial, file.key, v === true)" />
              仅续未完成部分 · {{ file.path }}
            </label>
          </template>
        </template>
      </div>
      <p v-if="!scopes.length">当前没有可用修改许可，解除停写后仍须申请授权。</p>
    </section>
    <p v-if="outdated" role="alert">相关事项有变化，请关闭后重新核对。</p>
  </template>
  <template v-if="action === 'addRepair'">
    <p>原目标 · {{ item.goal }}</p>
    <p class="rounded-lg bg-muted/60 p-3">{{ item.proposedGoal }}</p>
    <p>保留已有查因结论，暂停旧签收。追加后需实际修复并用原场景复验，写入仍需按范围授权。</p>
    <Button type="button" variant="outline" @click="emit('action','keepGoal')">只问可行性，保留原目标</Button>
  </template>
  <template v-if="action === 'requireSources'">
    <Select v-model="form.check">
      <SelectTrigger aria-label="验收项"><SelectValue placeholder="选择验收项" /></SelectTrigger>
      <SelectContent><SelectItem v-for="c in item.checks" :key="c.id" :value="c.id">{{ c.expected }}</SelectItem></SelectContent>
    </Select>
    <p>补充必需来源。原有依据继续有效，修改工程归属请使用来源迁移。</p>
    <label v-for="id in sources" :key="id" class="hold-choice">
      <Checkbox :model-value="form.selected.has(id)" @update:model-value="v => toggle(form.selected, id, v === true)" />{{ project(id) }} · {{ id }}
    </label>
    <label>必需文件（可选）<Textarea v-model="form.files" placeholder="每行一个，工程ID:相对路径" /></label>
  </template>
  <template v-if="action === 'proposeSource'">
    <p>仅提出变更，核对前仍沿用原来源。迁移不授予写入权限。</p>
    <Select v-model="form.from">
      <SelectTrigger aria-label="原必需来源"><SelectValue placeholder="原必需来源" /></SelectTrigger>
      <SelectContent><SelectItem v-for="id in originals" :key="id" :value="id">{{ project(id) }}</SelectItem></SelectContent>
    </Select>
    <Select v-model="form.to">
      <SelectTrigger aria-label="接手工程"><SelectValue placeholder="接手工程" /></SelectTrigger>
      <SelectContent><SelectItem v-for="id in projects" :key="id" :value="id" :disabled="id === form.from">{{ project(id) }}</SelectItem></SelectContent>
    </Select>
    <Select v-model="form.proof">
      <SelectTrigger aria-label="交接原件所在工程"><SelectValue placeholder="交接原件所在工程" /></SelectTrigger>
      <SelectContent><SelectItem v-for="id in projects" :key="id" :value="id">{{ project(id) }}</SelectItem></SelectContent>
    </Select>
    <label>交接原件<Input v-model="form.path" placeholder="工程内相对路径" /></label>
    <label>迁移说明<Textarea v-model="form.reason" placeholder="接口对应、交接依据和生效记录" /></label>
    <label>接手工程需实测的文件<Textarea v-model="form.files" placeholder="每行一个相对路径" /></label>
  </template>
  <template v-if="move && (action === 'replaceSource' || action === 'keepSource')">
    <strong>{{ project(move.from) }} → {{ project(move.to) }}</strong>
    <p>{{ move.reason }} · 交接原件 {{ move.proof }}</p>
    <p>需补实测 · {{ move.files.map(f => f.path).join('、') }}</p>
    <p v-for="c in item.checks" :key="c.id">{{ move.checkIds.includes(c.id) ? '重新验收' : '保持原状' }} · {{ c.expected }}</p>
    <template v-if="action === 'replaceSource'">
      <label class="hold-choice"><Checkbox v-model="form.confirmed" />已核对原件及生效范围。替换后不增加任何写入权限。</label>
      <Button type="button" variant="outline" @click="emit('action','keepSource')">保留原来源</Button>
    </template>
    <p v-else>本次不替换。仍按原工程的当前结果验收。</p>
  </template>
</template>
