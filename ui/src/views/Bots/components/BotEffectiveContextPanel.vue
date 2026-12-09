<script setup lang="ts">
import { ref, watch } from 'vue'
import { Eye, ShieldCheck } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  getBotEffectiveContext,
  type BotEffectiveContextPreview,
} from '@/services/workbench-bots'

const props = defineProps<{
  assistantId: string
}>()
const emit = defineEmits<{ openProjectBinding: [] }>()

const refresh = ref(0)
const preview = ref<BotEffectiveContextPreview | null>(null)
const loading = ref(false)
const error = ref<{ message: string; checkBinding: boolean } | null>(null)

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
      <p v-if="preview" class="min-w-0 break-words text-muted-foreground">
        绑定项目 <strong class="text-foreground">{{ preview.selectedProject.name }}</strong>
      </p>
      <Button type="button" size="sm" variant="ghost" class="ms-auto" :disabled="loading" @click="refresh += 1">刷新预览</Button>
    </div>

    <div v-if="error" class="space-y-2 rounded-md border border-border p-3">
      <p role="alert" class="text-destructive">{{ error.message }}</p>
      <Button v-if="error.checkBinding" type="button" size="sm" variant="outline" @click="emit('openProjectBinding')">
        检查绑定项目
      </Button>
    </div>
    <p v-if="loading" role="status" class="text-muted-foreground">正在装配生效提示词与能力边界预览…</p>

    <template v-if="preview">
      <div class="rounded-md border border-primary/40 bg-primary/5 p-2.5 font-medium">
        {{ preview.soloContextNotice }}
      </div>
      <!-- Effective Prompt Sections & Budget -->
      <div class="rounded-md border border-border p-3 space-y-2.5">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-1.5 font-semibold">
            <Eye :size="14" aria-hidden="true" />
            <span>生效提示词分段与预算预览</span>
          </div>
          <span class="tabular-nums text-muted-foreground">
            约 {{ preview.totalChars }} 字符 · ~{{ preview.estimatedTokens }} tokens
          </span>
        </div>

        <div class="space-y-2">
          <div class="rounded bg-muted/40 p-2">
            <div class="flex justify-between font-medium">
              <span>1. Profile 默认规则（{{ preview.sections.profileRule.profile }}）</span>
              <span class="tabular-nums text-muted-foreground">{{ preview.sections.profileRule.chars }} 字</span>
            </div>
            <p class="mt-1 whitespace-pre-wrap text-muted-foreground">{{ preview.sections.profileRule.text || '（无默认规则）' }}</p>
          </div>

          <div class="rounded bg-muted/40 p-2">
            <div class="flex justify-between font-medium">
              <span>2. 角色指令</span>
              <span class="tabular-nums text-muted-foreground">{{ preview.sections.assistantInstruction.chars }} 字</span>
            </div>
            <p class="mt-1 whitespace-pre-wrap text-muted-foreground">{{ preview.sections.assistantInstruction.text || '（未填写）' }}</p>
          </div>

          <div class="rounded bg-muted/40 p-2">
            <div class="flex justify-between font-medium">
              <span>3. 个人单聊记忆</span>
              <span v-if="!preview.sections.personalMemory.enabled" class="text-amber-700 dark:text-amber-300">
                {{ preview.sections.personalMemory.pausedNotice }}
              </span>
              <span v-else class="tabular-nums text-muted-foreground">
                {{ preview.sections.personalMemory.budget.residentLines }}/{{ preview.sections.personalMemory.budget.maxLines }} 行 ·
                {{ (preview.sections.personalMemory.budget.residentBytes / 1024).toFixed(1) }}/{{ (preview.sections.personalMemory.budget.maxBytes / 1024).toFixed(0) }} KiB
              </span>
            </div>
            <p v-if="!preview.sections.personalMemory.enabled" class="mt-1 text-muted-foreground">
              已开启「暂停后续单聊使用记忆」，当前不向模型注入任何个人记忆。
            </p>
            <p v-else class="mt-1 text-muted-foreground">
              常驻 {{ preview.sections.personalMemory.residentCount }} 条 · 按专题召回 {{ preview.sections.personalMemory.topicRecallCount }} 条
            </p>
          </div>

          <div class="rounded bg-muted/40 p-2">
            <div class="flex justify-between font-medium">
              <span>4. 项目只读共享事实</span>
              <span v-if="preview.sections.projectFacts" class="tabular-nums text-muted-foreground">
                {{ preview.sections.projectFacts.budget.residentLines }}/{{ preview.sections.projectFacts.budget.maxLines }} 行 ·
                {{ (preview.sections.projectFacts.budget.residentBytes / 1024).toFixed(1) }}/{{ (preview.sections.projectFacts.budget.maxBytes / 1024).toFixed(0) }} KiB
              </span>
              <span v-else class="text-muted-foreground">共享事实暂不可用</span>
            </div>
            <p v-if="preview.sections.projectFacts" class="mt-1 text-muted-foreground">
              工程「{{ preview.sections.projectFacts.projectName }}」已确认 {{ preview.sections.projectFacts.count }} 条（常驻 {{ preview.sections.projectFacts.residentCount }} 条，按 projectId 严格隔离）
            </p>
          </div>

          <div class="rounded bg-muted/40 p-2">
            <div class="flex justify-between font-medium">
              <span>5. 启用技能（{{ preview.sections.skills.loadingMode === 'on_demand_index' ? '轻索引按需加载' : '全文拼接模式' }}）</span>
              <span class="tabular-nums text-muted-foreground">
                <template v-if="preview.sections.skills.loadingMode === 'on_demand_index'">
                  {{ preview.sections.skills.availableCount }} 个可按需读取 ·
                </template>
                {{ (preview.sections.skills.totalBytes / 1024).toFixed(1) }}/{{ (preview.sections.skills.maxBytes / 1024).toFixed(0) }} KiB
              </span>
            </div>
            <ul v-if="preview.sections.skills.items.length" class="mt-1 space-y-0.5 text-muted-foreground">
              <li v-for="s in preview.sections.skills.items" :key="s.id">
                · {{ s.name }}（{{ s.source }}<template v-if="s.available">，正文 {{ (s.bytes / 1024).toFixed(1) }} KiB</template>）
                <span v-if="s.drifted" class="text-amber-700 dark:text-amber-300"> · 版本变化待核对</span>
                <span v-else-if="!s.available && s.reason" class="text-amber-700 dark:text-amber-300"> · {{ s.reason }}</span>
              </li>
            </ul>
            <p v-else class="mt-1 text-muted-foreground">当前未启用任何技能。</p>
          </div>
        </div>
      </div>

      <!-- Capability Boundary Plain-Language Checklist ("本助手不会做什么") -->
      <div class="rounded-md border border-border p-3 space-y-2">
        <div class="flex items-center gap-1.5 font-semibold">
          <ShieldCheck :size="14" class="text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <span>本助手不会做什么（动态能力边界清单）</span>
        </div>
        <ul class="list-disc space-y-1 pl-4 text-muted-foreground">
          <li v-for="(item, idx) in preview.boundaries" :key="idx">{{ item }}</li>
        </ul>
      </div>
    </template>
  </section>
</template>
