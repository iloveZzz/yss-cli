<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import SkillSupportFiles from '@/components/SkillSupportFiles.vue'
import { ArrowLeft, ChevronRight, Plus, Search } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { errorMessage } from '@/services/workbench'
import {
  getBotConfiguration,
  skillSourceStatus,
  updateBotOptions,
  type BotConfiguration,
  type BotProject,
  type BotSkill,
  type SkillEdit,
} from '@/services/workbench-bots'

const props = defineProps<{
  assistantId: string
  channelId?: string
  projects: BotProject[]
  currentProject?: string
  readOnly?: boolean
}>()
const emit = defineEmits<{ changed: [] }>()
const project = ref(props.currentProject ?? '')
const data = shallowRef<BotConfiguration>()
const page = ref<'list' | 'add' | 'import' | 'template' | 'batch'>('list')
const titles = { list: '组合', add: '添加技能', import: '导入副本', template: '模板差异', batch: '批量选择来源' }
const query = ref('')
const detail = ref('')
const notice = ref('')
const loading = ref(false)
const saving = ref(false)
const refresh = ref(0)
const importDir = ref('')
const preview = shallowRef<BotSkill>()
const prefer = ref<'project' | 'bundle'>('project')
const mode = ref<'inherit' | 'independent'>()
type Draft = { edit: SkillEdit; source?: BotSkill; preserveEnabled: boolean }
const drafts = ref(new Map<string, Map<string, Draft>>())
const edits = computed(() => {
  const current = new Map(drafts.value.get(project.value) ?? [])
  // Rebase a source-only draft on the latest combination-wide switch after saving another project.
  for (const [name, draft] of current) {
    const enabled = original.value.find((row) => row.name === name)?.assigned
    if (draft.preserveEnabled && enabled !== undefined) current.set(name, { ...draft, edit: { ...draft.edit, enabled } })
  }
  return current
})
const independent = computed(() => (mode.value ?? data.value?.skillMode) === 'independent')
const editable = computed(() => independent.value && !props.readOnly && data.value?.skillRevision !== undefined && !saving.value)
const changed = computed(
  () => !!data.value && ((mode.value && mode.value !== data.value.skillMode) || (independent.value && edits.value.size > 0)),
)
const current = computed(() => props.projects.find((p) => p.id === project.value)?.name ?? '未绑定工程')
const conversationProject = computed(() => props.projects.find((p) => p.id === props.currentProject)?.name ?? '未绑定工程')
const candidates = computed(() => data.value?.skillCandidates ?? [])
const catalog = computed(() => {
  const map = new Map<string, BotSkill[]>()
  for (const s of candidates.value) map.set(s.name, [...(map.get(s.name) ?? []), s])
  return map
})
const original = computed(() =>
  props.channelId
    ? ((independent.value ? data.value?.independentSkills : data.value?.inheritedSkills) ?? [])
    : (data.value?.skills ?? []),
)
const rows = computed(() => {
  const map = new Map(original.value.map((s) => [s.name, s]))
  if (independent.value)
    for (const [name, { edit, source }] of edits.value) {
      const row = source ?? map.get(name)
      if (row)
        map.set(name, {
          ...row,
          assigned: edit.enabled,
          selectable: edit.enabled && row.available,
          status: source ? 'ready' : row.status,
        })
    }
  return [...map.values()].sort((a, b) => Number(!!b.assigned && !b.available) - Number(!!a.assigned && !a.available))
})
const usable = computed(() => (props.channelId && !project.value ? [] : rows.value.filter((r) => r.selectable)))
const manual = computed(() => usable.value.filter((s) => s.manualOnly).length)
const pending = computed(() => rows.value.filter((r) => r.assigned && !r.available))
const changedSources = computed(() => pending.value.filter(row => row.status === 'changed'))
const expanded = computed(() => rows.value.find((r) => r.name === detail.value))
const assigned = computed(() => new Set(rows.value.map((s) => s.name)))
const added = computed(() => [...catalog.value.keys()].filter((n) => !assigned.value.has(n)).sort())
const template = computed(() => data.value?.templateSkills ?? [])
const missing = computed(() => template.value.filter((n) => !rows.value.some((r) => r.name === n && r.assigned)))
const extra = computed(() => rows.value.filter((s) => !template.value.includes(s.name)))
const names = computed(() => {
  const items = page.value === 'template' ? missing.value : page.value === 'add' ? added.value : rows.value.map((r) => r.name)
  const q = query.value.toLowerCase().trim()
  return items.filter(
    (n) => !q || n.toLowerCase().includes(q) || catalog.value.get(n)?.some((s) => s.description.toLowerCase().includes(q)),
  )
})
const batch = computed(() =>
  pending.value.flatMap((row) => {
    const matches = (catalog.value.get(row.name) ?? []).filter((s) =>
      prefer.value === 'project' ? !!s.projectId : s.id.startsWith('bundle:'),
    )
    return matches.length === 1 && matches[0]!.available ? [matches[0]!] : []
  }),
)
function show(next: typeof page.value) {
  page.value = next
  detail.value = ''
  query.value = ''
  notice.value = ''
  preview.value = undefined
}
function changeMode(enabled: boolean | 'indeterminate') {
  mode.value = enabled === true ? 'independent' : 'inherit'
  show('list')
}
function retry() {
  notice.value = ''
  refresh.value++
}
function stage(row: BotSkill, enabled: boolean, source?: BotSkill, dir?: string) {
  if (!editable.value) return
  const map = edits.value
  const chosen = source ?? map.get(row.name)?.source
  const prior = original.value.find((r) => r.name === row.name)
  const importName = source ? dir : map.get(row.name)?.edit.importName
  if (
    prior?.assigned === enabled &&
    (!chosen || (prior.available && prior.id === chosen.id && prior.fingerprint === chosen.fingerprint))
  )
    map.delete(row.name)
  else
    map.set(row.name, {
      source: chosen,
      preserveEnabled: !!prior && prior.assigned === enabled,
      edit: { name: row.name, enabled, ...(chosen ? { id: chosen.id, fingerprint: chosen.fingerprint, importName } : {}) },
    })
  drafts.value.set(project.value, map)
}
function choose(s: BotSkill, dir?: string) {
  const row = rows.value.find((r) => r.name === s.name)
  stage(s, page.value === 'template' ? true : (row?.assigned ?? true), s, dir)
  show('list')
}
function applyBatch() {
  for (const s of batch.value) stage(s, true, s)
  show('list')
}
function reset() {
  mode.value = undefined
  drafts.value.delete(project.value)
  show('list')
  refresh.value++
}
async function save() {
  if (!data.value || saving.value || !changed.value) return
  saving.value = true
  try {
    await updateBotOptions(props.assistantId, data.value.skillRevision!, {
      action: 'skillComposition',
      projectId: project.value || null,
      channelId: props.channelId,
      mode: independent.value ? 'independent' : 'inherit',
      edits: independent.value ? [...edits.value.values()].map((item) => item.edit) : [],
    })
    reset()
    emit('changed')
    notice.value = '技能组合已保存'
  } catch (e) {
    notice.value = errorMessage(e)
  } finally {
    saving.value = false
  }
}
async function inspect() {
  const name = importDir.value.trim()
  const scope = project.value
  if (!name) return
  saving.value = true
  notice.value = ''
  preview.value = undefined
  try {
    const response = await getBotConfiguration(
      props.assistantId,
      scope || undefined,
      undefined,
      undefined,
      !!props.channelId,
      false,
      props.channelId,
      name,
    )
    if (scope === project.value && name === importDir.value.trim() && page.value === 'import') preview.value = response.importPreview
  } catch (e) {
    notice.value = errorMessage(e)
  } finally {
    saving.value = false
  }
}
watch(() => props.currentProject, (id) => { project.value = id ?? '' })
watch(project, () => show('list'))
watch(
  [project, refresh],
  ([scope], _, cleanup) => {
    const request = new AbortController()
    cleanup(() => request.abort())
    data.value = undefined
    loading.value = true
    void getBotConfiguration(
      props.assistantId,
      scope || undefined,
      undefined,
      request.signal,
      !!props.channelId,
      false,
      props.channelId,
    )
      .then((res) => {
        if (!request.signal.aborted) data.value = res
      })
      .catch((e) => {
        if (!request.signal.aborted) notice.value = errorMessage(e)
      })
      .finally(() => {
        if (!request.signal.aborted) loading.value = false
      })
  },
  { immediate: true },
)
</script>

<template>
  <section class="composition text-xs" aria-label="管理技能组合">
    <div class="line">
      <span class="shrink-0 font-medium">登记工程</span>
      <Select
        :model-value="project || '_none'"
        :disabled="saving"
        @update:model-value="project = $event === '_none' ? '' : String($event)"
      >
        <SelectTrigger class="min-w-0 grow" aria-label="技能来源工程"
          ><SelectValue>{{ current }}{{ edits.size ? ' · 未保存' : '' }}</SelectValue></SelectTrigger
        >
        <SelectContent>
          <SelectItem value="_none">未绑定工程</SelectItem>
          <SelectItem v-for="p in projects" :key="p.id" :value="p.id"
            >{{ p.name }}{{ drafts.get(p.id)?.size ? ' · 未保存' : '' }}</SelectItem
          >
        </SelectContent>
      </Select>
    </div>
    <p v-if="project !== (currentProject ?? '')" class="hint">
      当前对话 · {{ conversationProject }}。下方预览 {{ current }} 的组合，不会切换对话工程。
    </p>
    <p v-if="loading" role="status">正在核对来源…</p>
    <template v-else-if="data">
      <label v-if="channelId" class="line justify-start">
        <Checkbox
          :model-value="independent"
          :disabled="readOnly || saving || data.skillRevision === undefined"
          @update:model-value="changeMode"
        />
        使用频道独立组合
      </label>
      <p v-if="channelId && !independent" class="hint">跟随接手助手。切换到独立组合后可单独配置，空组合不会继承技能。</p>
      <p v-if="channelId && !project" class="hint">仅材料频道本轮不加载技能。</p>
      <template v-if="page === 'list'">
        <div class="line">
          <div class="flex flex-wrap gap-x-3 tabular-nums">
            <span
              >已分配 <b>{{ rows.length }}</b></span
            ><span
              >可用 <b>{{ usable.length }}</b></span
            >
            <span :class="{ warn: pending.length }"
              >待处理 <b>{{ pending.length }}</b></span
            >
          </div>
          <Button v-if="editable" size="sm" variant="outline" @click="show('add')"><Plus />添加技能</Button>
        </div>
        <details v-if="data.skillMigration" class="hint">
          <summary class="cursor-pointer">
            历史配置 · {{ data.skillMigration.previous }} 条记录归为 {{ data.skillMigration.assigned }} 项
          </summary>
          <p>迁移时待核对 {{ data.skillMigration.pending.join('、') || '无' }}。可在配置历史中查看迁移前的选择。</p>
        </details>
        <div v-if="pending.length" class="line warn flex-wrap rounded-md bg-amber-500/10 px-2">
          <span>{{ pending.length }} 项暂停使用<span v-if="changedSources.length">，其中 {{ changedSources.length }} 项版本变化</span></span>
          <Button v-if="editable" variant="link" size="sm" @click="show('batch')">批量处理</Button>
        </div>
        <p class="hint">
          {{ current }} · 自动 {{ usable.length - manual }} 项，手动 {{ manual }} 项。{{
            editable ? '启停影响所有工程，选择来源只影响当前范围。' : ''
          }}
        </p>
      </template>
      <div v-else class="line justify-start">
        <Button size="icon-sm" variant="ghost" aria-label="返回组合" @click="show('list')"><ArrowLeft /></Button>
        <strong>{{ titles[page] }}</strong>
      </div>
      <template v-if="page === 'import'">
        <p class="hint">仅复制所选目录的正文、声明的参考文档和资产。原文件变化不会同步到副本。</p>
        <label>~/.agents/skills/</label>
        <div class="line">
          <Input
            v-model="importDir"
            placeholder="输入技能目录名"
            aria-label="导入技能目录"
            @update:model-value="preview = undefined"
          />
          <Button variant="outline" size="sm" :disabled="!importDir.trim() || saving" @click="inspect">预览</Button>
        </div>
        <div v-if="preview" class="source">
          <strong>{{ preview.name }} · {{ preview.fingerprint.slice(0, 12) }}</strong>
          <p>{{ preview.description }}</p>
          <p v-if="assigned.has(preview.name)" class="warn">同名技能已分配，保存后只替换当前范围的来源。</p>
          <p v-if="preview.manualOnly">仅手动调用</p>
          <p v-for="path in [...Object.keys(preview.referenceDigests ?? {}), ...Object.keys(preview.assetDigests ?? {})]" :key="path">
            {{ path }}
          </p>
          <Button size="sm" @click="choose(preview, importDir.trim())">使用此副本</Button>
        </div>
      </template>
      <template v-else-if="page === 'batch'">
        <div class="flex gap-2">
          <Button
            v-for="key in ['project', 'bundle'] as const"
            :key="key"
            size="sm"
            :variant="prefer === key ? 'default' : 'outline'"
            @click="prefer = key"
          >
            {{ key === 'project' ? '当前工程版' : 'CLI 内置版' }}
          </Button>
        </div>
        <p>{{ current }} · 将修改 {{ batch.length }} 项，跳过缺失、不可用或有歧义的 {{ pending.length - batch.length }} 项。</p>
        <p v-for="row in batch" :key="row.id">{{ row.name }} · {{ row.fingerprint.slice(0, 8) }}</p>
        <Button :disabled="!batch.length" size="sm" @click="applyBatch">应用到草稿</Button>
      </template>
      <template v-else>
        <p v-if="page === 'template'" class="hint">
          模板中有 {{ missing.length }} 项尚未启用。现有的 {{ extra.length }} 项额外技能会保留。
        </p>
        <div class="relative">
          <Search class="absolute left-2 top-2 size-4 text-muted-foreground" />
          <Input v-model="query" class="pl-8" :placeholder="page === 'list' ? '搜索组合中的技能' : '搜索名称或简介'" />
        </div>
        <p v-if="!names.length" class="hint py-2">
          {{ query ? '没有匹配的技能' : page === 'list' ? '当前组合为空' : '没有可添加的技能' }}
        </p>
        <ul v-else class="divide-y rounded-lg border">
          <li v-for="name in names" :key="name">
            <div class="line px-2">
              <template v-for="row in [rows.find((r) => r.name === name)]" :key="row?.id ?? name">
                <Checkbox
                  v-if="row && page === 'list' && editable"
                  :aria-label="name"
                  :model-value="!!row.assigned"
                  :disabled="row.suppressedByWorkbench"
                  @update:model-value="stage(row, $event === true)"
                />
                <button
                  type="button"
                  class="line min-w-0 grow py-2.5 text-left"
                  :aria-expanded="detail === name"
                  @click="detail = detail === name ? '' : name"
                >
                  <span class="min-w-0 grow truncate font-medium" :title="name">{{ name }}</span>
                  <span v-if="row?.manualOnly" class="hint shrink-0">仅手动</span>
                  <span v-if="row" class="shrink-0" :class="row.assigned && !row.available ? 'warn' : 'hint'">{{
                    edits.has(name) ? '待保存' : skillSourceStatus(row)
                  }}</span>
                  <span v-else class="hint shrink-0">{{ catalog.get(name)?.length ?? 0 }} 个来源</span>
                  <ChevronRight class="size-3.5 shrink-0" :class="{ 'rotate-90': detail === name }" />
                </button>
              </template>
            </div>
            <div v-if="detail === name" class="source bg-muted/40">
              <template v-for="row in rows.filter((r) => r.name === name)" :key="row.id">
                <p v-if="row.reason" class="warn">{{ row.reason }}</p>
                <p v-if="row.description">{{ row.description }}</p>
                <details v-if="row.fingerprint || row.bindingIds?.length" class="hint">
                  <summary class="cursor-pointer">绑定记录{{ row.fingerprint ? ' · ' + row.fingerprint.slice(0, 10) : '' }}</summary>
                  <p v-for="id in row.bindingIds?.length ? row.bindingIds : [row.id]" :key="id">{{ id }}</p>
                  <p v-if="row.fingerprint">{{ row.fingerprint }}</p>
                  <p v-for="(digest,path) in row.referenceDigests" :key="path">直接引用 · {{ path }} · {{ digest.slice(0, 10) }}</p>
                  <p v-for="(digest,path) in row.assetDigests" :key="path">资产 · {{ path }} · {{ digest.slice(0, 10) }}</p>
                  <p v-if="row.limitation" class="warn">{{ row.limitation }}</p>
                </details>
                <SkillSupportFiles v-if="!editable" :source="row" :alternatives="catalog.get(name)" />
              </template>
              <template v-if="editable">
                <div v-for="s in catalog.get(name)" :key="s.id" class="grid gap-1 border-t pt-2">
                  <div class="line">
                    <b>{{ s.source.replace('CLI Bundle', 'CLI 内置') }}</b>
                    <span v-if="expanded?.available && expanded.id === s.id" class="shrink-0 text-primary">{{ edits.has(name) ? '待保存来源' : '当前来源' }}</span>
                    <Button v-if="!expanded?.available || expanded.id !== s.id || (page === 'template' && !expanded.assigned)" size="sm" variant="outline" :disabled="!s.available" @click="choose(s)">
                      {{ page === 'template' && expanded?.available && expanded.id === s.id ? '重新启用' : '采用此版本' }}
                    </Button>
                  </div>
                  <p v-if="s.description && s.description !== expanded?.description">{{ s.description }}</p>
                  <p class="hint">
                    {{ s.fingerprint.slice(0, 10) }}
                    {{ s.fingerprint && expanded?.available && expanded.id !== s.id && expanded.fingerprint === s.fingerprint ? ' · 绑定内容相同' : '' }}
                    · {{ s.manualOnly ? '仅手动' : '自动和手动' }} · 直接引用 {{ Object.keys(s.referenceDigests ?? {}).length }}
                    · 资产 {{ Object.keys(s.assetDigests ?? {}).length }}
                  </p>
                  <p v-if="expanded?.status === 'changed' && expanded.id === s.id" class="warn">
                    原绑定 {{ expanded.fingerprint.slice(0, 10) }} → 当前 {{ s.fingerprint.slice(0, 10) }}，核对后再采用。
                  </p>
                  <SkillSupportFiles :source="s" :alternatives="catalog.get(name)" />
                  <p v-if="s.reason || s.limitation" class="warn">{{ s.reason || s.limitation }}</p>
                </div>
                <p v-if="!catalog.has(name)" class="hint">当前没有可核验的工程或 CLI 来源。</p>
              </template>
            </div>
          </li>
        </ul>
        <div v-if="editable" class="flex flex-wrap gap-2">
          <Button variant="link" size="sm" @click="show('import')">导入副本</Button>
          <Button v-if="template.length" variant="link" size="sm" @click="show('template')">模板差异 ({{ missing.length }})</Button>
        </div>
      </template>
      <div v-if="page === 'list' && (editable || changed)" class="line sticky bottom-0 z-10 border-t bg-background py-2">
        <span class="hint">{{ edits.size && independent ? edits.size + ' 项修改' : '' }}</span>
        <div class="flex gap-2">
          <Button size="sm" variant="outline" :disabled="!changed || saving" @click="reset">撤销更改</Button>
          <Button size="sm" :disabled="!changed || saving" @click="save">保存组合</Button>
        </div>
      </div>
    </template>
    <p v-if="notice" role="status" class="break-words">{{ notice }}</p>
    <Button v-if="notice && !data && !loading" variant="outline" size="sm" @click="retry">重新读取</Button>
  </section>
</template>

<style scoped>
.composition {
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(0, 1fr);
}
.line {
  display: flex;
  align-items: center;
  gap: 7px;
}
.line:not(.justify-start) {
  justify-content: space-between;
}
.hint {
  color: var(--muted-foreground);
  line-height: 1.65;
}
.warn {
  color: light-dark(#99430e, #ffc78e);
}
.source {
  display: grid;
  gap: 6px;
  padding: 10px;
  overflow-wrap: anywhere;
}
</style>
