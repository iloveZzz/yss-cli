<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { ChevronDown, Eye, RefreshCw, ShieldCheck } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import HelpTip from '@/components/HelpTip.vue'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  getBotEffectiveContext,
  type BotEffectiveContextPreview,
} from '@/services/workbench-bots'

const props = defineProps<{
  assistantId: string
}>()
const emit = defineEmits<{ openProjectBinding: []; refresh: [] }>()

const refresh = ref(0)
const preview = ref<BotEffectiveContextPreview | null>(null)
const loading = ref(false)
const error = ref<{ message: string; checkBinding: boolean } | null>(null)
const boundariesOpen = shallowRef(false)

function refreshPreview() {
  if (loading.value) return
  refresh.value++
  emit('refresh')
}

function skillChipTooltip(item: BotEffectiveContextPreview['sections']['skills']['items'][number]): string {
  const parts = [item.source]
  if (item.available) parts.push(`正文 ${(item.bytes / 1024).toFixed(1)} KiB`)
  if (item.drifted) parts.push('版本变化待核对')
  else if (!item.available && item.reason) parts.push(item.reason)
  return parts.join(' · ')
}

watch([() => props.assistantId, refresh], async ([assistantId], _, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  preview.value = null
  error.value = null
  loading.value = true
  try {
    const result = await getBotEffectiveContext(assistantId, controller.signal)
    if (!controller.signal.aborted) preview.value = result
  } catch (err) {
    if (!controller.signal.aborted) {
      error.value = {
        message: errorMessage(err),
        checkBinding: err instanceof ApiError && err.context.kind === 'assistantProjectBinding',
      }
    }
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}, { immediate: true })
</script>

<template>
  <section class="space-y-3 text-xs" aria-label="生效上下文与能力边界预览">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div v-if="preview" class="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <span class="truncate">
          <template v-if="preview.selectedProject">
            项目 <strong class="text-foreground">{{ preview.selectedProject.name }}</strong>
          </template>
          <template v-else>
            未绑定工程 · <strong class="text-foreground">CLI Bundle 随包技能</strong>
          </template>
        </span>
        <HelpTip :text="preview.soloContextNotice" label="查看预览范围说明" />
      </div>
      <div class="ms-auto flex items-center gap-1.5">
        <Badge v-if="preview" variant="secondary" class="h-5 px-2 text-[11px] font-normal tabular-nums">
          约 {{ preview.totalChars }} 字 · ~{{ preview.estimatedTokens }} tokens
        </Badge>
        <Button type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs aria-disabled:opacity-50" :aria-disabled="loading" @click="refreshPreview">
          <RefreshCw :size="12" :class="loading ? 'animate-spin' : ''" aria-hidden="true" />
          <span>刷新</span>
        </Button>
      </div>
    </div>

    <slot />
    <div v-if="error" class="space-y-2 rounded-md border border-border p-3">
      <p role="alert" class="text-destructive m-0">{{ error.message }}</p>
      <Button v-if="error.checkBinding" type="button" size="sm" variant="outline" @click="emit('openProjectBinding')">
        检查绑定项目
      </Button>
    </div>
    <p v-if="loading" role="status" class="text-muted-foreground m-0">正在装配生效提示词与能力边界预览…</p>

    <template v-if="preview">
      <!-- Effective Prompt Sections & Budget -->
      <div class="rounded-md border border-border divide-y divide-border/70">
        <div class="flex items-center justify-between gap-2 px-3 py-2">
          <div class="flex items-center gap-1.5 font-semibold">
            <Eye :size="14" aria-hidden="true" />
            <span>提示词分段与预算</span>
          </div>
          <HelpTip
            text="展示该助手在个人单聊中实际装配的 5 段上下文预算；正文内容可点击各行右侧「?」查看。"
            label="查看提示词分段说明"
          />
        </div>

        <div class="flex items-center justify-between gap-2 px-3 py-2">
          <span class="font-medium">
            1. Profile 默认规则
            <span class="font-normal text-muted-foreground">({{ preview.sections.profileRule.profile }})</span>
          </span>
          <span class="flex shrink-0 items-center gap-1.5 tabular-nums text-muted-foreground">
            <span>{{ preview.sections.profileRule.chars }} 字</span>
            <HelpTip
              mode="popover"
              :title="`Profile 默认规则（${preview.sections.profileRule.profile}）`"
              :text="preview.sections.profileRule.text || '（无默认规则）'"
              label="查看 Profile 默认规则原文"
            />
          </span>
        </div>

        <div class="flex items-center justify-between gap-2 px-3 py-2">
          <span class="font-medium">2. 角色指令</span>
          <span class="flex shrink-0 items-center gap-1.5 tabular-nums text-muted-foreground">
            <span>{{ preview.sections.assistantInstruction.chars ? `${preview.sections.assistantInstruction.chars} 字` : '未填写' }}</span>
            <HelpTip
              v-if="preview.sections.assistantInstruction.text"
              mode="popover"
              title="角色指令原文"
              :text="preview.sections.assistantInstruction.text"
              label="查看角色指令原文"
            />
          </span>
        </div>

        <div class="flex items-center justify-between gap-2 px-3 py-2">
          <span class="flex items-center gap-1.5 font-medium">
            <span>3. 个人单聊记忆</span>
            <HelpTip
              :text="preview.sections.personalMemory.enabled
                ? `常驻 ${preview.sections.personalMemory.residentCount} 条 · 按专题召回 ${preview.sections.personalMemory.topicRecallCount} 条。仅用于本助手个人单聊，绝不泄漏至频道或其他助手。`
                : '已开启「暂停后续单聊使用记忆」，当前不向模型注入任何个人记忆。'"
              label="查看个人单聊记忆说明"
            />
          </span>
          <span v-if="!preview.sections.personalMemory.enabled" class="text-amber-700 dark:text-amber-300">
            {{ preview.sections.personalMemory.pausedNotice }}
          </span>
          <span v-else class="shrink-0 tabular-nums text-muted-foreground">
            {{ preview.sections.personalMemory.budget.residentLines }}/{{ preview.sections.personalMemory.budget.maxLines }} 行 ·
            {{ (preview.sections.personalMemory.budget.residentBytes / 1024).toFixed(1) }}/{{ (preview.sections.personalMemory.budget.maxBytes / 1024).toFixed(0) }} KiB
          </span>
        </div>

        <div class="flex items-center justify-between gap-2 px-3 py-2">
          <span class="flex items-center gap-1.5 font-medium">
            <span>4. 项目只读共享事实</span>
            <HelpTip
              :text="preview.sections.projectFacts
                ? `工程「${preview.sections.projectFacts.projectName}」已确认 ${preview.sections.projectFacts.count} 条（常驻 ${preview.sections.projectFacts.residentCount} 条），按 projectId 严格隔离。`
                : '当前绑定工程的共享事实暂不可用。'"
              label="查看项目共享事实说明"
            />
          </span>
          <span v-if="preview.sections.projectFacts" class="shrink-0 tabular-nums text-muted-foreground">
            {{ preview.sections.projectFacts.count }} 条 ·
            {{ (preview.sections.projectFacts.budget.residentBytes / 1024).toFixed(1) }}/{{ (preview.sections.projectFacts.budget.maxBytes / 1024).toFixed(0) }} KiB
          </span>
          <span v-else class="text-muted-foreground">暂不可用</span>
        </div>

        <div class="px-3 py-2.5 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="flex items-center gap-1.5 font-medium">
              <span>5. 启用技能</span>
              <HelpTip
                :text="preview.sections.skills.loadingMode === 'on_demand_index'
                  ? '轻索引按需加载：会话仅注入技能摘要索引，模型需要时再读取正文。悬停下方技能胶囊可查看来源与体积。'
                  : '全文拼接模式：启用技能将直接计入上下文预算。'"
                label="查看启用技能加载说明"
              />
            </span>
            <span class="shrink-0 tabular-nums text-muted-foreground">
              <template v-if="preview.sections.skills.loadingMode === 'on_demand_index'">
                {{ preview.sections.skills.availableCount }} 可用 ·
              </template>
              {{ (preview.sections.skills.totalBytes / 1024).toFixed(1) }}/{{ (preview.sections.skills.maxBytes / 1024).toFixed(0) }} KiB
            </span>
          </div>

          <div v-if="preview.sections.skills.items.length" class="flex flex-wrap gap-1.5">
            <Tooltip v-for="s in preview.sections.skills.items" :key="s.id">
              <TooltipTrigger as-child>
                <span
                  tabindex="0"
                  class="inline-flex max-w-full cursor-default items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  :class="s.drifted || !s.available
                    ? 'border-amber-500/45 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                    : 'border-border/80 bg-muted/40 text-foreground'"
                >
                  <span
                    v-if="s.drifted || !s.available"
                    class="size-1.5 shrink-0 rounded-full bg-amber-500"
                    aria-hidden="true"
                  />
                  <span class="truncate">{{ s.name }}</span>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" class="max-w-64 whitespace-normal text-left leading-relaxed">
                {{ skillChipTooltip(s) }}
              </TooltipContent>
            </Tooltip>
          </div>
          <p v-else class="text-muted-foreground m-0">当前未启用任何技能。</p>
        </div>
      </div>

      <!-- Capability Boundary Plain-Language Checklist ("本助手不会做什么", collapsed by default) -->
      <Collapsible v-model:open="boundariesOpen" class="rounded-md border border-border">
        <CollapsibleTrigger as-child>
          <button
            type="button"
            class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-accent/40 transition-colors"
          >
            <span class="flex items-center gap-1.5 font-semibold">
              <ShieldCheck :size="14" class="text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span>本助手不会做什么</span>
              <Badge variant="secondary" class="h-4 px-1.5 text-[10px] font-normal tabular-nums">
                {{ preview.boundaries.length }} 条红线
              </Badge>
            </span>
            <ChevronDown
              :size="14"
              class="text-muted-foreground transition-transform"
              :class="boundariesOpen ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent class="border-t border-border/70 px-3 py-2.5">
          <ul class="list-disc space-y-1.5 pl-4 text-muted-foreground m-0 leading-relaxed">
            <li v-for="(item, idx) in preview.boundaries" :key="idx">{{ item }}</li>
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </template>
  </section>
</template>
