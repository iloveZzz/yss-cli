<script setup lang="ts">
import { computed } from 'vue'
import { BookMarked, ChevronDown, CircleAlert, FolderOpen, GitBranch, Puzzle } from '@lucide/vue'
import { botProfiles, type Assistant, type BotCheckout, type BotConfiguration, type BotSkill, type Channel } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  checkout?: BotCheckout
  recipient?: Assistant
  channel?: Channel
  config?: BotConfiguration
  showDirectories: boolean
  pending: BotSkill[]
}>()

const automatic = computed(() => props.config?.skills.filter(skill => skill.enabled && skill.available) ?? [])
const manual = computed(() => props.config?.composerSkills?.filter(skill => skill.manualOnly) ?? [])
const reviewGroups = computed(() => {
  const groups = new Map<string, BotSkill[]>()
  for (const skill of props.pending) {
    const reason = skill.reason || '技能不可用，请核对来源和版本。'
    const matching = groups.get(reason)
    if (matching) matching.push(skill)
    else groups.set(reason, [skill])
  }
  return groups
})
const memory = computed(() => {
  if (props.channel) return '频道不使用私有记忆'
  const options = props.config?.options
  if (!options?.memoryEnabled) return '已暂停'
  return '已保存 ' + options.memories.filter(row => row.state === 'saved' && row.lifecycleStatus !== 'forgotten').length + ' 条 · 以本轮选入为准'
})
</script>

<template>
  <div class="grid min-w-0 gap-2 border-t pt-2 text-[12px] wrap-anywhere">
    <div v-if="recipient" class="flex min-w-0 items-center gap-2">
      <BotAvatar :identity="recipient.id" :avatar="recipient.settings.avatar" :size="30" />
      <div class="min-w-0">
        <strong class="font-medium"><span class="sr-only">接手助手</span>{{ recipient.settings.name }}</strong>
        <div class="text-muted-foreground">
          <span class="sr-only">指令来源</span>{{ botProfiles[recipient.settings.profile].label }}{{ recipient.settings.instruction ? ' · 角色指令' : '' }}{{ channel?.settings.instruction ? ' · 频道指令' : '' }}
        </div>
      </div>
    </div>
    <details v-if="checkout">
      <summary>
        <GitBranch :size="15" aria-hidden="true" />项目路径与版本
        <code class="ms-auto">{{ checkout.head.slice(0, 8) }}</code>
        <ChevronDown class="arrow" :size="14" aria-hidden="true" />
      </summary>
      <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 py-1">
        <dt>项目路径</dt><dd class="select-all">{{ checkout.path }}</dd>
        <dt>完整版本</dt><dd><code class="select-all">{{ checkout.head }}</code></dd>
      </dl>
    </details>
    <template v-if="config">
      <div v-if="showDirectories" class="flex items-start gap-2">
        <FolderOpen :size="15" aria-hidden="true" /><span class="shrink-0">目录范围</span>
        <span class="ms-auto text-muted-foreground">{{ config.scope.reason || Object.keys(config.scope.directories).join('、') || '工程默认范围' }}</span>
      </div>
      <div class="flex items-center gap-2">
        <BookMarked :size="15" aria-hidden="true" />记忆
        <span class="ms-auto text-muted-foreground">{{ memory }}</span>
      </div>
      <details>
        <summary>
          <Puzzle :size="15" aria-hidden="true" />技能组合
          <span class="ms-auto flex flex-wrap justify-end gap-1 tabular-nums">
            <span class="rounded bg-muted px-1.5">已分配 {{ config.skills.length }}</span>
            <span class="rounded bg-muted px-1.5">自动 {{ automatic.length }}</span>
            <span v-if="manual.length" class="rounded bg-muted px-1.5">仅手动 {{ manual.length }}</span>
          </span>
          <ChevronDown class="arrow" :size="14" aria-hidden="true" />
        </summary>
        <div class="grid gap-2 py-2">
          <p class="text-muted-foreground">{{ config.skillOwner === 'channel' ? '频道独立组合' : '沿用接手助手的技能组合' }}</p>
          <div v-for="group in [{ label: '自动技能', skills: automatic }, { label: '仅手动', skills: manual }]" :key="group.label">
            <p>{{ group.label }}<span v-if="!group.skills.length" class="text-muted-foreground"> · 暂无</span></p>
            <ul v-if="group.skills.length" class="mt-1 flex flex-wrap gap-1">
              <li v-for="skill in group.skills" :key="skill.id" class="rounded bg-muted px-1.5 py-0.5">{{ skill.name }}</li>
            </ul>
          </div>
        </div>
      </details>
      <details v-if="pending.length" class="rounded-md bg-amber-500/10 px-2 py-1 text-amber-800 dark:text-amber-300">
        <summary>
          <CircleAlert :size="15" aria-hidden="true" />待核对技能 {{ pending.length }}
          <ChevronDown class="arrow ms-auto" :size="14" aria-hidden="true" />
        </summary>
        <div v-for="[reason, skills] in reviewGroups" :key="reason" class="grid gap-1 py-1">
          <p>{{ reason }}</p>
          <ul class="flex flex-wrap gap-1">
            <li v-for="skill in skills" :key="skill.id" class="rounded bg-amber-500/10 px-1.5 py-0.5">{{ skill.name }}</li>
          </ul>
        </div>
      </details>
    </template>
  </div>
</template>

<style scoped>
summary {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  min-height: 26px;
  white-space: nowrap;
}
summary::-webkit-details-marker { display: none; }
summary:hover { color: var(--color-primary); }
svg { flex: none; }
details[open] > summary .arrow { rotate: 180deg; }
@media (width < 720px), (pointer: coarse) {
  summary { min-height: 44px; }
}
</style>
