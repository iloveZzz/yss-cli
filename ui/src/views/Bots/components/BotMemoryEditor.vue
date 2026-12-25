<script setup lang="ts">
import { computed, ref, watch, useId } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import type { BotOptions } from '@/services/workbench-bots'
import { activeMemory, categories, resolveScope, scopeOptions, type MemoryChange, type MemoryDraft, type MemoryProject } from '../schemas/memory'
import BotMemoryDetails from './BotMemoryDetails.vue'

const props = defineProps<{ options: Pick<BotOptions, 'memories' | 'revision'>; projects: MemoryProject[]; busy: boolean; center?: boolean }>()
const memory = defineModel<MemoryDraft>({ required: true })
const emit = defineEmits<{ save: [change: MemoryChange]; cancel: [] }>()
const uid = useId()
const row = computed(() => props.options.memories.find(m => m.id === memory.value.id))
const forget = computed(() => row.value?.intent === 'forget')
const scope = computed(() => resolveScope(memory.value.scopeChoice, props.projects))
const scopes = computed(() => scopeOptions(props.projects))
const categoryOptions = Object.entries(categories).map(([value, label]) => ({ value, label }))
const targets = computed(() => props.options.memories.filter(item =>
  item.id !== memory.value.id && !item.locked && (activeMemory(item) || (item.reviewStatus === 'recheck' && item.state === 'saved' && !item.archived)) && item.scope === scope.value?.scope
  && (item.projectId ?? null) === scope.value?.projectId,
))
const requireTarget = computed(() => forget.value || row.value?.intent === 'replace' || (memory.value.candidate && row.value?.category === 'correction' && !row.value.lastVerifiedAt))
const target = computed(() => targets.value.find(t => t.id === memory.value.supersedes))
const targetOptions = computed(() => [
  ...(!requireTarget.value ? [{ value: '', label: '不替代已有记忆' }] : []),
  ...targets.value.map(item => ({ value: item.id, label: item.text, description: item.topic })),
])
const stale = computed(() => props.options.revision !== memory.value.baseRevision)
const confirmed = ref(false)
watch(() => memory.value.scopeChoice, () => { confirmed.value = false }, { flush: 'sync' })
const moved = computed(() => !!row.value && scope.value &&
  (scope.value.scope !== row.value.scope || scope.value.projectId !== (row.value.projectId ?? null)))
const issue = computed(() => {
  const m = memory.value
  if (scope.value?.scope === 'assistant' && (row.value?.projectOnly ||
    [row.value?.category, m.category].some(c => c === 'decision' || c === 'fact')))
    return '工程决定和事实只能保存在工程内，更改类别也不能改为助手通用。'
  if ([...m.text.trim()].length > 500 || m.text.trim().split(/\r?\n/).length > 4) return '正文最多 500 字、4 行。'
  const aliases = split(m.aliases), paths = split(m.pathPrefixes)
  if (aliases.length > 16 || paths.length > 16 || aliases.some(a => a.length > 64) || paths.some(a => a.length > 200))
    return '别名和路径各限 16 项，单个别名最多 64 字符，路径最多 200 字符。'
  return ''
})
const invalid = computed(() => issue.value || (props.center && !memory.value.title?.trim()) || (moved.value && !confirmed.value) || stale.value || !scope.value || !memory.value.text.trim() ||
  (requireTarget.value && !target.value))
function split(value: string) {
  return [...new Set(value.split(/[,，]/).map(s => s.trim()).filter(Boolean))]
}
function save() {
  if (props.busy || invalid.value || !scope.value) return
  const m = memory.value
  emit('save', {
    action: m.candidate ? 'confirmMemory' : 'saveMemory', id: m.id, ...scope.value, category: m.category,
    ...(target.value ? { supersedes: target.value.id } : {}),
    text: m.text, title: props.center ? m.title?.trim() : row.value?.title,
    topic: m.topic.trim() || (props.center && m.title?.trim().slice(0, 64)) || '默认', aliases: split(m.aliases), pathPrefixes: split(m.pathPrefixes),
    pinned: m.pinned, ...(m.isEdit && m.sensitiveRetraction ? { sensitiveRetraction: true } : {}),
  })
}
</script>

<template>
  <form class="bot-ui-surface bot-fields p-3 space-y-2" data-tone="brand" @submit.prevent="save">
    <template v-if="center">
      <Label :for="uid + '-title'">标题</Label>
      <Input :id="uid + '-title'" v-model="memory.title" maxlength="128" required :disabled="busy" />
      <Label :for="uid + '-text'">内容</Label>
      <Textarea :id="uid + '-text'" v-model="memory.text" rows="4" required :disabled="busy" :readonly="forget" />
    </template>
    <BotMemoryDetails v-if="row && !center"  :row="row" :projects="projects" />
    <p v-if="stale" role="alert" class="text-xs text-destructive">记忆或设置已变化，请保留修改内容，取消后重新核对。</p>
    <div class="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div class="min-w-0">
        <Label :for="uid + '-scope'">适用范围</Label>
        <SingleSelect :id="uid + '-scope'" class="w-full" :model-value="memory.scopeChoice" :options="scopes" placeholder="请选择适用范围"
          :disabled="busy" @update:model-value="memory.scopeChoice = $event; memory.supersedes = ''" />
      </div>
      <div class="min-w-0">
        <Label :for="uid + '-category'">类别</Label>
        <SingleSelect :id="uid + '-category'" v-model="memory.category" class="w-full" :options="categoryOptions" :disabled="busy || forget" />
      </div>
    </div>
    <label v-if="moved" class="flex gap-2 text-xs">
      <Checkbox v-model="confirmed" :disabled="busy" />
      {{ scope?.scope === 'assistant' ? '确认同一助手可跨工程使用这条偏好。' : '确认仅在所选工程使用。' }}
      将清除旧别名、路径和来源关联，受影响的旧话题将封闭。
    </label>
    <p v-if="!scope"  class="text-xs text-muted-foreground">未确认范围的记忆不会用于单聊。通用偏好会跨工程使用。</p>
    <div v-if="requireTarget || (!memory.isEdit && targets.length)" class="space-y-1">
      <Label :for="uid + '-replace'">{{ forget ? '选择要遗忘的记忆' : '替代同范围的记忆' }}</Label>
      <SingleSelect :id="uid + '-replace'" v-model="memory.supersedes" class="w-full" :options="targetOptions" :disabled="busy || !targets.length"
        :placeholder="targets.length ? '请选择目标' : '此范围暂无可选的未锁定记忆'" />
      <p v-if="target" class="whitespace-pre-wrap break-words text-xs text-muted-foreground">
        v{{ target.revision }} · {{ target.text }}
      </p>
      <p v-if="forget" class="text-xs text-destructive">确认后，目标记忆及可定位的衍生内容将退出模型上下文。</p>
    </div>
    <template v-if="!forget">
      <div class="grid gap-2 sm:grid-cols-2">
        <div>
          <Label :for="uid + '-topic'">专题标签</Label>
          <Input :id="uid + '-topic'" v-model="memory.topic" maxlength="64" placeholder="例如输出格式、代码规范" :disabled="busy" />
        </div>
        <div>
          <Label :for="uid + '-aliases'">召回别名（逗号分隔）</Label>
          <Input :id="uid + '-aliases'" v-model="memory.aliases" placeholder="sql, mybatis, 分页" :disabled="busy" />
        </div>
      </div>
      <div>
        <Label :for="uid + '-paths'">路径前缀（逗号分隔）</Label>
        <Input :id="uid + '-paths'" v-model="memory.pathPrefixes" placeholder="workbench-node/src/, ui/src/views/Bots/" :disabled="busy" />
      </div>
      <div class="flex flex-wrap gap-2">
        <div class="bot-inline-choice">
          <Checkbox :id="uid + '-pinned'" :model-value="memory.pinned" :disabled="busy"
            @update:model-value="memory.pinned = $event === true" />
          <Label :for="uid + '-pinned'">常驻注入（取消则按专题召回）</Label>
        </div>
        <div v-if="memory.isEdit" class="bot-inline-choice">
          <Checkbox :id="uid + '-retract'" :model-value="memory.sensitiveRetraction" :disabled="busy"
            @update:model-value="memory.sensitiveRetraction = $event === true" />
          <Label :for="uid + '-retract'">敏感撤回（立即失效旧单聊上下文）</Label>
        </div>
      </div>
    </template>
    <Label v-if="!center" :for="uid + '-text'">{{ forget ? '遗忘建议' : '记忆内容' }}</Label>
    <p class="text-xs text-muted-foreground">别名和路径前缀用逗号分隔。少于两个字符不触发匹配，路径不授予访问权。</p>
    <p v-if="issue" role="alert" class="text-xs text-destructive">{{ issue }}</p>
    <Textarea v-if="!center" :id="uid + '-text'" v-model="memory.text" rows="3" :disabled="busy" :readonly="forget" />
    <div class="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="outline" size="sm" :disabled="busy" @click="emit('cancel')">取消</Button>
      <Button type="submit" size="sm" :variant="forget ? 'destructive' : 'default'" :disabled="busy || invalid">
        {{ forget ? '确认遗忘' : target ? '确认替代' : memory.candidate ? '确认并保存' : '保存记忆' }}
      </Button>
    </div>
  </form>
</template>
