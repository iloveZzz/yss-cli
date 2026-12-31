<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import SingleSelect from './SingleSelect.vue'
import SkillSupportFiles from './SkillSupportFiles.vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { errorMessage } from '@/services/workbench'
import { getBotCatalog, getBotConfiguration, skillSourceStatus, type BotConfiguration } from '@/services/workbench-bots'
import type { EngineeringInspection } from '@/services/workbench-engineering'

const props = defineProps<{ inspection: EngineeringInspection; changes: {name: string}[] }>()
const open = shallowRef(false)
const refresh = shallowRef(0)
const options = shallowRef<{ value: string; label: string }[]>([])
const project = shallowRef('')
const assistant = shallowRef('')
const data = shallowRef<Pick<BotConfiguration, 'skills' | 'skillCandidates'>>()
const loading = shallowRef(false)
const failure = shallowRef('')

// Only inspect an explicitly selected assistant in this registered project.
// Neither an unbound conversation nor a channel inherits this preview.
watch([open, refresh, () => props.inspection], async ([visible], _, cleanup) => {
  const reader = new AbortController()
  cleanup(() => reader.abort())
  project.value = ''
  options.value = []
  failure.value = ''
  if (!visible) return
  loading.value = true
  try {
    const { catalog, projects } = await getBotCatalog(reader.signal)
    if (reader.signal.aborted) return
    const root = props.inspection.root.replace(/\/+$/, '')
    project.value = projects.find(p => p.rootPath === root)?.id ?? ''
    options.value = catalog.assistants.filter(a => !a.archived).map(a =>
      ({ value: a.id, label: [a.settings.name, a.settings.title].filter(Boolean).join(' · ') }))
    if (!options.value.some(o => o.value === assistant.value)) assistant.value = ''
  } catch (cause) {
    if (!reader.signal.aborted) failure.value = errorMessage(cause)
  } finally {
    if (!reader.signal.aborted) loading.value = false
  }
})
watch([project, assistant], async ([scope, id], _, cleanup) => {
  data.value = undefined
  if (!scope || !id) return
  const reader = new AbortController()
  cleanup(() => reader.abort())
  failure.value = ''
  try {
    const { skills, skillCandidates } = await getBotConfiguration(id, scope, undefined, reader.signal)
    if (!reader.signal.aborted) data.value = { skills, skillCandidates }
  } catch (cause) {
    if (!reader.signal.aborted) failure.value = errorMessage(cause)
  }
})
const affected = computed(() => new Set(props.changes.map(s => s.name)))
const rows = computed(() => {
  const priority = (s: BotConfiguration['skills'][number]) => Number(!s.available) * 2 + Number(affected.value.has(s.name))
  return (data.value?.skills ?? []).filter(s => s.assigned).sort((a, b) => priority(b) - priority(a)).map(row => {
    const candidates = data.value?.skillCandidates?.filter(s => s.name === row.name && s.available)
    const candidate = row.status === 'changed' ? candidates?.find(s => s.id === row.id) : undefined
    return { ...row, candidates, candidate }
  })
})
</script>

<template>
  <Collapsible v-model:open="open" class="mb-3 wrap-anywhere">
    <CollapsibleTrigger>核对助手技能来源</CollapsibleTrigger>
    <CollapsibleContent class="grid gap-2 py-2 text-xs">
      <p v-if="loading" role="status">正在读取本机登记…</p>
      <p v-else-if="failure" role="alert">{{ failure }}</p>
      <p v-else-if="!project" class="muted">当前目录不在可见的登记工程中，无法核对该工程的助手来源。</p>
      <p v-else-if="!options.length" class="muted">当前没有可选助手。</p>
      <template v-if="project && options.length">
        <SingleSelect v-model="assistant" aria-label="核对助手" placeholder="选择助手" :options="options" />
        <p v-if="assistant && !failure && !data" role="status">正在核对本工程可用来源…</p>
        <template v-if="data">
          <p role="status">已分配 {{ rows.length }} 项，其中 {{ rows.filter(s => !s.available).length }} 项待核对。
            <span v-if="changes.length">与同步预览同名 {{ rows.filter(s => affected.has(s.name)).length }} 项。</span>
          </p>
          <p class="muted">仅显示该助手在本工程的当前组合。同步不自动替换绑定，修改来源请到助手的技能设置。</p>
          <ul class="divide-y">
            <li v-for="row in rows" :key="row.name" class="py-1.5">
              <strong>{{ row.name }}</strong> · {{ skillSourceStatus(row) }}
              <span v-if="row.manualOnly"> · 仅手动</span><span v-if="affected.has(row.name)"> · 预览涉及同名技能</span>
              <p v-if="row.reason" class="warning-text">{{ row.reason }}</p>
              <p v-if="row.fingerprint" class="muted">{{ row.source }} · 绑定 {{ row.fingerprint.slice(0, 12) }}</p>
              <p v-if="row.candidate" class="muted">当前来源 {{ row.candidate.fingerprint.slice(0, 12) }} · 尚未采用</p>
              <SkillSupportFiles v-if="row.available || row.candidate" :source="row.candidate ?? row" :alternatives="row.candidates" />
            </li>
          </ul>
        </template>
      </template>
      <Button v-if="!loading" type="button" variant="outline" size="sm" class="justify-self-start" @click="refresh++">刷新助手来源</Button>
    </CollapsibleContent>
  </Collapsible>
</template>
