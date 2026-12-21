<script setup lang="ts">
import { computed, reactive } from 'vue'
import AuthenticatedMediaImage from '@/components/AuthenticatedMediaImage.vue'
import type { ToolScreenshotItem } from '@/features/assistant-conversation'
import type { GuiEvidenceItem } from '@/services/workbench-cua'

const props = defineProps<{
  evidence: GuiEvidenceItem[]
  screenshots: Map<string, ToolScreenshotItem[]>
}>()
const expanded = reactive(new Set<string>())
const actions: Record<string, string> = {
  cua_browser_click: '点击', cua_browser_type: '输入', cua_browser_select: '选择', cua_capture_screenshot: '留图',
}
const groups = computed(() => {
  const grouped = new Map<string, Map<string, GuiEvidenceItem[]>>()
  for (const item of props.evidence) {
    if (!item.scenario || !item.stepId || !item.toolCallId || item.mediaHiddenForReadonly) continue
    const steps = grouped.get(item.toolCallId) ?? new Map<string, GuiEvidenceItem[]>()
    const items = steps.get(item.stepId) ?? []
    items.push(item)
    steps.set(item.stepId, items)
    grouped.set(item.toolCallId, steps)
  }
  return [...grouped].map(([id, byStep]) => {
    const pictures = props.screenshots.get(id) ?? []
    const steps = [...byStep].map(([key, items]) => {
      const event = items.find(item => item.assertion) ?? items[items.length - 1]!
      const shots = pictures.filter(shot => items.some(item => shot.id.startsWith('cua:' + item.id + ':')))
      return { key, event, shots, ms: event.timingsMs?.total ?? 0, number: Number(key.split('.').at(-1)),
        missing: items.some(item => item.recordedPartial), label: event.detail ?? actions[event.toolName] ?? event.toolName }
    }).sort((a,b) => a.number - b.number)
    const last = steps[steps.length - 1]!.event
    const failed = steps.some(s => s.event.assertion === 'failed')
    const complete = steps.length === last.stepCount && last.assertion === 'passed' &&
      steps.every(s => s.event.assertion === 'passed' || s.event.actionExecuted === true)
    return { id, title: last.scenario, steps, failed, complete, total: last.stepCount ?? steps.length,
      duration: steps.reduce((n,s) => n+s.ms, 0), checks: steps.filter(s => s.event.assertion === 'passed').length }
  })
})
function toggle(id: string, event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open) expanded.add(id)
  else expanded.delete(id)
}
</script>

<template>
  <section v-if="groups.length" aria-label="浏览器场景核验" class="my-2 space-y-1 text-xs">
    <details v-for="group in groups" :key="group.id" class="rounded-md border px-3 py-2" @toggle="toggle(group.id, $event)">
      <summary class="cursor-pointer break-words">
        <span class="font-medium">{{ group.title }}</span>
        <span class="mx-2" :class="group.failed ? 'text-destructive' : 'text-muted-foreground'">
          {{ group.failed ? '不符' : group.complete ? '功能核对通过' : '未验证' }}
        </span>
        <span class="text-muted-foreground">{{ group.steps.length }}/{{ group.total }} 步 · {{ group.checks }} 项满足 · {{ group.duration }} ms</span>
      </summary>
      <ol v-if="expanded.has(group.id)" class="mt-2 space-y-2">
        <li v-for="s in group.steps" :key="s.key" class="break-words border-t pt-2">
          {{ s.number }}. {{ s.label }}
          <span v-if="s.event.actionExecuted"> · 已执行</span>
          <span v-if="s.event.clickPoint"> · 落点 ({{ s.event.clickPoint.x }}, {{ s.event.clickPoint.y }})</span>
          <span class="text-muted-foreground"> · {{ s.ms }} ms · 证据 {{ s.event.id.slice(0,8) }}</span>
          <span v-if="s.event.revision" class="text-muted-foreground"> · 页面 {{ s.event.revision.slice(0,8) }}</span>
          <span v-if="s.missing" class="text-destructive"> · 画面未验证</span>
          <div v-if="s.shots.length" class="mt-1 flex flex-wrap gap-2">
            <AuthenticatedMediaImage v-for="shot in s.shots" :key="shot.id"
              :url="shot.url" :alt="shot.alt" :badge="shot.badge" :badge-tone="shot.badgeTone"
              :download-url="shot.downloadUrl" :download-name="shot.fileName" :lightbox-item="shot.lightboxItem" compact />
          </div>
        </li>
      </ol>
    </details>
  </section>
</template>
