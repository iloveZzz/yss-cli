<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { ChevronDown, FolderOpen, GitBranch, Info, Settings2, ShieldCheck } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  botPermissions, botPermissionDescriptions, botPermissionLabels, botProfiles, limitBotPermission,
  type Assistant, type BotCatalog, type BotCheckout, type BotConfiguration, type BotConversation,
  type BotPermission, type BotRuntime, type Channel,
} from '@/services/workbench-bots'
import { agentHostLabels } from '@/services/workbench-platform'
import BotRuntimeFields from './BotRuntimeFields.vue'

const props = defineProps<{
  conv?: BotConversation
  hasRounds: boolean
  projects: BotCatalog['projects']
  stagedScope?: BotCheckout
  checkBusy: boolean
  scopeError: string
  conversationError: string
  canChange: boolean
  operation: boolean
  runtimeLabel: string
  runtimeModelLabel: string
  runtimeReason: string
  recipient?: Assistant
  channelOwner?: Channel
  effectiveConfiguration?: BotConfiguration
  configurationError: string
}>()

const open = defineModel<boolean>('open', { required: true })
const scopeProject = defineModel<string>('scopeProject', { required: true })
const scopeRuntime = defineModel<BotRuntime | undefined>('scopeRuntime', { required: true })
const permission = defineModel<BotPermission | null>('permission', { required: true })
const emit = defineEmits<{ saveScope: []; recheck: []; returnFocus: [event: Event] }>()
const fieldId = useId()
const ceiling = computed(() => props.effectiveConfiguration?.options.permission)
const permissionMode = computed(() => ceiling.value ? limitBotPermission(permission.value, ceiling.value) : undefined)
const missingProject = computed(() => scopeProject.value && !props.projects.some(project => project.id === scopeProject.value)
  ? props.conv?.unavailableProject?.name ?? props.conv?.checkout?.name ?? scopeProject.value : '')
const blockedReason = computed(() => scopeProject.value ? props.effectiveConfiguration?.scope.reason : '独立会话可对话，工程文件访问关闭。')
const exceedsCeiling = (mode: BotPermission) => !ceiling.value || limitBotPermission(mode, ceiling.value) !== mode
const locked = computed(() => !props.canChange || props.operation)
const stagedRuntimeChanged = computed(() => Boolean(scopeRuntime.value && !props.hasRounds &&
  JSON.stringify(scopeRuntime.value) !== JSON.stringify(props.conv?.runtime)))
const runtimeSummary = computed(() => {
  if (stagedRuntimeChanged.value && scopeRuntime.value) {
    return agentHostLabels[scopeRuntime.value.host] + ' · ' + (scopeRuntime.value.model?.id ?? '默认模型')
  }
  return props.runtimeLabel + ' · ' + props.runtimeModelLabel
})
const limitNotice = computed(() => blockedReason.value || (!stagedRuntimeChanged.value && props.runtimeReason))

const detailsOpen = shallowRef(false)
const scrollArea = useTemplateRef<HTMLElement>('scrollArea')
const scrollHeight = shallowRef<number>()
watch(open, shown => {
  if (shown) {
    detailsOpen.value = false
    scrollHeight.value = undefined
  }
})

async function toggleDetails(value: boolean) {
  const area = scrollArea.value
  if (value && area && !scrollHeight.value) scrollHeight.value = area.clientHeight
  detailsOpen.value = value
  await nextTick()
  // Reka mounts the disclosure body on the next paint. Scroll after its bounds exist.
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  if (!area?.isConnected || detailsOpen.value !== value || !open.value) return
  const details = area.querySelector<HTMLElement>('.bot-run-details')
  if (!details) return
  const top = value ? area.scrollTop + details.getBoundingClientRect().top - area.getBoundingClientRect().top - 8 : 0
  area.scrollTo({ top, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
}


function dismissWhileSaving(event: Event) {
  if (props.operation) event.preventDefault()
}
</script>

<template>
  <Dialog :open="open" @update:open="value => { if (!operation) open = value }">
    <DialogContent class="bot-run-dialog" :show-close-button="!operation"
      :aria-busy="operation" @escape-key-down="dismissWhileSaving" @interact-outside.prevent
      @close-auto-focus="emit('returnFocus', $event)">
      <DialogHeader class="bot-run-header">
        <span class="bot-run-header-icon" aria-hidden="true"><Settings2 :size="20" /></span>
        <div class="min-w-0 space-y-1">
          <DialogTitle class="text-lg leading-tight font-semibold">运行设置</DialogTitle>
          <DialogDescription>核对本会话的项目、访问权限和运行详情。</DialogDescription>
        </div>
      </DialogHeader>
      <div v-if="conv" ref="scrollArea" class="bot-run-scroll"
        :style="scrollHeight ? { '--bot-run-scroll-height': scrollHeight + 'px' } : undefined">
        <div class="bot-run-project">
          <Label :for="fieldId + '-project'" class="bot-run-section-label"><FolderOpen :size="16" />绑定项目</Label>
          <div class="min-w-0 space-y-1.5">
            <Select :model-value="scopeProject || 'standalone'" :disabled="locked || hasRounds"
              @update:model-value="scopeProject = $event === 'standalone' ? '' : String($event)">
              <SelectTrigger :id="fieldId + '-project'" class="bot-run-project-select w-full bg-background">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="standalone">独立范围</SelectItem>
                <SelectItem v-if="missingProject" :value="scopeProject" disabled>{{ missingProject }} · 不可用</SelectItem>
                <SelectItem v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem>
              </SelectContent>
            </Select>
            <div class="min-h-4 break-words text-xs text-muted-foreground">
              <span v-if="checkBusy" role="status">正在核对检出…</span>
              <span v-else-if="stagedScope" class="inline-flex max-w-full flex-wrap items-center gap-x-1.5">
                <GitBranch :size="13" aria-hidden="true" />{{ stagedScope.branch ?? '分离 HEAD' }}<span aria-hidden="true">·</span>
                <code>{{ stagedScope.head.slice(0, 8) }}</code>
              </span>
              <span v-else-if="!scopeProject">使用独立会话。</span>
            </div>
            <p v-if="hasRounds" class="text-xs text-muted-foreground">切换项目需要新建会话。</p>
          </div>
        </div>

        <section class="bot-run-access" :aria-labelledby="fieldId + '-permission'">
          <div class="bot-run-access-heading">
            <h3 :id="fieldId + '-permission'" class="bot-run-section-label"><ShieldCheck :size="16" />访问权限</h3>
            <p v-if="ceiling && ceiling !== 'fullAccess'" class="text-xs text-muted-foreground">
              助手上限 · {{ botPermissionLabels[ceiling] }}
            </p>
          </div>
          <RadioGroup :model-value="permissionMode" :disabled="locked || !ceiling" orientation="vertical" class="bot-run-permissions"
            :aria-labelledby="fieldId + '-permission'" @update:model-value="permission = $event as BotPermission">
            <Label v-for="mode in botPermissions" :key="mode" :for="fieldId + '-' + mode" class="bot-run-permission"
              :data-selected="permissionMode === mode" :data-locked="locked || exceedsCeiling(mode)">
              <RadioGroupItem :id="fieldId + '-' + mode" :value="mode" :disabled="exceedsCeiling(mode)"
                :aria-labelledby="fieldId + '-' + mode + '-name'" :aria-describedby="fieldId + '-' + mode + '-desc'" />
              <span class="grid min-w-0 gap-0.5">
                <span :id="fieldId + '-' + mode + '-name'" class="font-medium">{{ botPermissionLabels[mode] }}</span>
                <span :id="fieldId + '-' + mode + '-desc'" class="text-xs leading-relaxed text-muted-foreground">
                  {{ botPermissionDescriptions[mode] }}
                </span>
              </span>
            </Label>
          </RadioGroup>
          <p v-if="limitNotice" class="bot-run-limit" role="status">
            <Info :size="14" class="mt-px shrink-0" aria-hidden="true" />{{ limitNotice }}
          </p>
        </section>

        <div v-if="scopeError || conversationError || configurationError" class="bot-notice bot-run-error">
          <p role="alert">{{ scopeError || conversationError || configurationError }}</p>
          <Button type="button" variant="ghost" size="sm" :disabled="operation || checkBusy" @click="emit('recheck')">重新核对</Button>
        </div>
        <Collapsible :open="detailsOpen" class="bot-run-details" @update:open="toggleDetails">
          <CollapsibleTrigger type="button" class="bot-run-details-trigger">
            <span class="font-medium">运行详情</span>
            <span class="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              <span class="truncate">{{ runtimeSummary }}</span>
              <ChevronDown :size="15" class="bot-run-details-arrow shrink-0" aria-hidden="true" />
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent class="bot-run-details-content">
            <div class="bot-run-details-inner">
              <BotRuntimeFields v-if="scopeRuntime && !hasRounds" :model-value="scopeRuntime"
                host-label="本会话宿主" model-label="本会话模型" :disabled="locked"
                @update:model-value="scopeRuntime = $event" />
              <dl class="bot-run-facts">
                <template v-if="stagedScope">
                  <dt>项目路径</dt><dd>{{ stagedScope.path }}</dd>
                  <dt>完整版本</dt><dd><code>{{ stagedScope.head }}</code></dd>
                </template>
                <template v-if="recipient">
                  <dt>接手助手</dt><dd>{{ recipient.settings.name }}</dd>
                  <dt>指令来源</dt><dd>{{ botProfiles[recipient.settings.profile].label }} Profile{{ recipient.settings.instruction ? ' · 角色指令' : '' }}{{ channelOwner?.settings.instruction ? ' · 频道指令' : '' }}</dd>
                </template>
                <template v-if="effectiveConfiguration">
                  <dt>记忆</dt><dd>{{ channelOwner ? '频道不使用私有记忆' : effectiveConfiguration.options.memoryEnabled
                    ? '已启用 · ' + effectiveConfiguration.options.memories.filter(row => row.state === 'saved').length + ' 条' : '已暂停' }}</dd>
                  <dt>可用技能</dt><dd>{{ effectiveConfiguration.skills.filter(skill => skill.enabled && skill.available).map(skill => skill.name).join('、') || '暂无' }}</dd>
                  <template v-if="effectiveConfiguration.skills.some(skill => skill.enabled && !skill.available)">
                    <dt>待核对技能</dt><dd>{{ effectiveConfiguration.skills.filter(skill => skill.enabled && !skill.available).map(skill => skill.name + ' · ' + skill.reason).join('、') }}</dd>
                  </template>
                  <template v-if="scopeProject">
                    <dt>目录范围</dt><dd>{{ effectiveConfiguration.scope.reason || Object.keys(effectiveConfiguration.scope.directories).join('、') || '工程默认范围' }}</dd>
                  </template>
                </template>
              </dl>
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
      <DialogFooter class="bot-run-actions">
        <Button type="button" variant="ghost" :disabled="operation" @click="open = false">{{ canChange ? '取消' : '关闭' }}</Button>
        <Button v-if="canChange || operation" type="button" :disabled="locked || checkBusy || (!!scopeProject && !stagedScope?.identity)"
          @click="emit('saveScope')">{{ operation ? '正在采用…' : '采用设置' }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<style>
.bot-run-dialog[data-slot="dialog-content"] {
  --bot-run-padding: 24px;
  width: min(calc(100% - 32px), 584px);
  max-width: none;
  max-height: calc(100dvh - 32px);
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: 0;
  padding: 0;
  overflow: clip;
  border-radius: 14px;
  transform-origin: 50% 78%;
}

.bot-run-dialog[data-slot="dialog-content"][data-state="open"]::before { content: none; animation: none; }

.bot-run-dialog [data-slot="dialog-close"] {
  inset-block-start: 15px;
  inset-inline-end: 15px;
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  padding: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--color-muted-foreground);
  opacity: 1;
}

.bot-run-dialog [data-slot="dialog-close"]:hover { background: var(--color-accent); color: var(--color-foreground); }

.bot-run-dialog .bot-run-header {
  flex-direction: row;
  align-items: center;
  gap: 12px;
  padding: 18px calc(var(--bot-run-padding) + 34px) 18px var(--bot-run-padding);
  border-block-end: 1px solid var(--color-border);
  text-align: start;
}

.bot-run-header-icon {
  display: grid;
  width: 38px;
  height: 38px;
  place-items: center;
  flex: none;
  color: var(--color-primary);
  border: 1px solid color-mix(in srgb, var(--color-primary) 18%, var(--color-border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--color-primary) 8%, var(--color-background));
}

.bot-run-scroll {
  min-height: 0;
  block-size: var(--bot-run-scroll-height, auto);
  max-block-size: 100%;
  display: grid;
  gap: 18px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 18px var(--bot-run-padding) 20px;
}

.bot-run-project, .bot-run-access { display: grid; gap: 8px; }
.bot-run-project { grid-template-columns: 124px minmax(0, 1fr); }
.bot-run-project > .bot-run-section-label { min-height: 36px; align-self: start; }
.bot-run-project-select { min-height: 36px; }
.bot-run-section-label { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 650; }
.bot-run-section-label > svg { flex: none; color: var(--color-muted-foreground); }

.bot-run-access-heading { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; }
.bot-run-permissions {
  display: grid;
  gap: 0;
  overflow: clip;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: color-mix(in srgb, var(--color-muted) 34%, var(--color-background));
}

.bot-run-permission {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  min-height: 50px;
  cursor: pointer;
}

.bot-run-permission + .bot-run-permission { border-block-start: 1px solid var(--color-border); }
.bot-run-permission[data-locked="true"] { cursor: default; }
.bot-run-permission:hover:not([data-locked="true"]) { background: var(--color-accent); }
.bot-run-permission[data-selected="true"],
.bot-run-permission[data-selected="true"]:hover { background: color-mix(in srgb, var(--color-primary) 9%, var(--color-background)); }
.bot-run-permission[data-selected="true"] [data-slot="radio-group-item"] { border-color: var(--color-primary); }
.bot-run-permission [data-slot="radio-group-indicator"] { animation: none; }
.bot-run-permission:focus-within { box-shadow: inset 0 0 0 1px var(--color-ring); }
.bot-run-limit { display: flex; gap: 7px; align-items: start; color: var(--color-muted-foreground); font-size: 12px; line-height: 1.5; }

.bot-run-details { border-block-start: 1px solid var(--color-border); }
.bot-run-details-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 36px;
  gap: 12px;
  margin-block-start: 4px;
  padding: 7px 2px;
  cursor: pointer;
  border-radius: 6px;
  text-align: start;
}
.bot-run-details-trigger:hover { color: var(--color-primary); }
.bot-run-details-trigger:focus-visible { outline: 2px solid var(--color-ring); outline-offset: -2px; }
.bot-run-details-trigger[data-state="open"] .bot-run-details-arrow { rotate: 180deg; }
.bot-run-details-content { overflow: hidden; }
.bot-run-details-inner { display: grid; gap: 12px; padding: 6px 2px 0; }
.bot-run-facts { display: grid; grid-template-columns: minmax(65px, max-content) minmax(0, 1fr); gap: 8px 14px; font-size: 12px; }
.bot-run-facts dt { color: var(--color-muted-foreground); }
.bot-run-facts dd { margin: 0; overflow-wrap: anywhere; }
.bot-run-error { display: flex; align-items: center; justify-content: space-between; gap: 8px; }

.bot-run-dialog .bot-run-actions {
  flex-direction: row;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px var(--bot-run-padding);
  border-block-start: 1px solid var(--color-border);
  background: color-mix(in srgb, var(--color-background) 75%, var(--color-muted));
}

@media (max-width: 540px) {
  .bot-run-dialog[data-slot="dialog-content"] { --bot-run-padding: 16px; }
  .bot-run-project { grid-template-columns: minmax(0, 1fr); }
  .bot-run-project > .bot-run-section-label { min-height: 0; }
  .bot-run-project-select, .bot-run-details-trigger, .bot-run-actions button { min-height: 44px; }
  .bot-run-dialog [data-slot="dialog-close"] { width: 44px; height: 44px; inset-block-start: 12px; inset-inline-end: 8px; }
}
@media (prefers-reduced-motion: no-preference) {
  .bot-run-dialog[data-slot="dialog-content"][data-state="open"] {
    animation: bot-run-entrance 225ms var(--workbench-motion-ease, cubic-bezier(.16, 1, .3, 1)) both;
  }
  .bot-run-dialog[data-slot="dialog-content"][data-state="open"] > * { animation: bot-run-show-content 145ms ease-out both; }
  .bot-run-dialog[data-slot="dialog-content"][data-state="closed"] {
    animation: bot-run-exit 125ms linear both;
    pointer-events: none;
  }
  .bot-run-dialog[data-slot="dialog-content"][data-state="closed"] > * { animation: bot-run-fade-content 88ms ease-out both; }
  .bot-run-dialog[data-slot="dialog-content"][data-state="closed"] :focus-visible,
  .bot-run-dialog[data-slot="dialog-content"][data-state="closed"] .bot-run-permission:focus-within {
    outline: none;
    box-shadow: none;
  }
  .bot-run-permission { transition: background-color 130ms ease-out; }
  .bot-run-details-arrow { transition: rotate 160ms var(--workbench-motion-ease, ease-out); }
  .bot-run-details-content[data-state="open"] { animation: bot-run-details-in 160ms ease-out; }
  .bot-run-details-content[data-state="closed"] { animation: bot-run-fade-content 100ms ease-in; }
}

@keyframes bot-run-entrance {
  from { transform: translateY(9px) scale(.987); }
  to { transform: none; }
}
@keyframes bot-run-exit {
  70% { opacity: 1; transform: translateY(3px) scale(.997); }
  to { opacity: 0; transform: translateY(4px) scale(.995); }
}
@keyframes bot-run-show-content {
  from { opacity: .4; }
  to { opacity: 1; }
}
@keyframes bot-run-fade-content {
  to { opacity: 0; }
}
@keyframes bot-run-details-in {
  from { opacity: .35; }
  to { opacity: 1; }
}
</style>
