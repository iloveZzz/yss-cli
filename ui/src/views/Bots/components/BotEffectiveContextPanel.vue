<script setup lang="ts">
import { ref, watch } from 'vue'
import { Eye, ShieldCheck } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import {
  getBotEffectiveContext,
  type BotEffectiveContextPreview,
  type BotProject,
} from '@/services/workbench-bots'

const props = defineProps<{
  assistantId: string
  projects: BotProject[]
  currentProject?: string
}>()

const selectedProjectId = ref(props.currentProject ?? '')
const preview = ref<BotEffectiveContextPreview | null>(null)
const loading = ref(false)
const error = ref('')

async function load() {
  if (!props.assistantId) return
  loading.value = true
  error.value = ''
  try {
    preview.value = await getBotEffectiveContext(props.assistantId, selectedProjectId.value || undefined)
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    loading.value = false
  }
}

watch(() => props.assistantId, () => {
  selectedProjectId.value = props.currentProject ?? ''
  void load()
}, { immediate: true })

watch(selectedProjectId, () => {
  void load()
})
</script>

<template>
  <section class="space-y-3 text-xs" aria-label="生效上下文与能力边界预览">
    <div class="rounded-md border border-primary/40 bg-primary/5 p-2.5 font-medium">
      {{ preview?.soloContextNotice || '此预览对应个人单聊生效上下文（在频道中不注入个人单聊记忆，并叠加所属频道指令）。' }}
    </div>

    <div class="flex flex-wrap items-center justify-between gap-2">
      <select
        v-model="selectedProjectId"
        class="h-8 flex-1 rounded-md border border-input bg-background px-2 text-xs"
        aria-label="选择预览关联工程"
      >
        <option value="">未关联工程（独立只读讨论模式）</option>
        <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <Button type="button" size="sm" variant="ghost" :disabled="loading" @click="load">刷新预览</Button>
    </div>

    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <p v-if="loading && !preview" class="text-muted-foreground">正在装配生效提示词与能力边界预览…</p>

    <template v-if="preview">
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
              <span v-else class="text-muted-foreground">未关联工程</span>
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
                  已索引 {{ preview.sections.skills.totalEnabled }} 个
                </template>
                <template v-else>
                  {{ (preview.sections.skills.totalBytes / 1024).toFixed(1) }}/{{ (preview.sections.skills.maxBytes / 1024).toFixed(0) }} KiB
                </template>
              </span>
            </div>
            <ul v-if="preview.sections.skills.items.length" class="mt-1 space-y-0.5 text-muted-foreground">
              <li v-for="s in preview.sections.skills.items" :key="s.id">
                · {{ s.name }}（{{ s.source }}，{{ (s.bytes / 1024).toFixed(1) }} KiB）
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
