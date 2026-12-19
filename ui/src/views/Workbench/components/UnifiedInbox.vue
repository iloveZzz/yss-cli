<script setup lang="ts">
import { computed, useId } from 'vue'
import { AlertTriangle, ArrowRight, CircleCheck, ListTodo } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { hiddenScopeSummary, type WorkbenchHomeSummary } from '@/services/workbench-home'
import AiAttentionPanel from './AiAttentionPanel.vue'
const props = defineProps<{
  aiAttention?: WorkbenchHomeSummary['aiAttention']
  aiLoaded?: boolean
  aiLoading?: boolean
  aiError?: string
  projectId?: string
}>()

const emit = defineEmits<{
  retryAi: []
}>()

const headingId = useId()

const aiItems = computed(() => props.aiAttention?.items.filter(item => !item.reminderDismissed) ?? [])
const aiTotal = computed(() => props.aiAttention?.undismissedTotal ?? aiItems.value.length)
const hiddenGlobal = computed(() => props.aiAttention?.scopedHiddenGlobalCount ?? 0)
const hiddenOther = computed(() => props.aiAttention?.scopedHiddenOtherCount ?? 0)
const hasHiddenScopeItems = computed(() => Boolean(props.projectId && (hiddenGlobal.value > 0 || hiddenOther.value > 0)))
const hiddenScopeCopy = computed(() => hiddenScopeSummary(hiddenGlobal.value, hiddenOther.value, ' AI 待办'))

</script>

<template>
  <section v-if="!aiTotal" class="home-status" :aria-labelledby="headingId">
    <div class="home-status-row">
      <AlertTriangle v-if="aiError" class="home-status-icon is-warning" aria-hidden="true" />
      <CircleCheck v-else class="home-status-icon" aria-hidden="true" />
      <div class="home-status-copy">
        <h2 :id="headingId">AI 审批与协同</h2>
        <p v-if="aiError">
          AI 协同信息读取失败（{{ aiError }}）
        </p>
        <p v-else>
          {{ aiLoading && !aiLoaded ? '正在读取 AI 协同信息…' : '暂无 AI 审批或协同请求' }}
          <template v-if="hasHiddenScopeItems">
            · {{ hiddenScopeCopy }}
          </template>
        </p>
      </div>
      <div class="status-links">
        <Button v-if="aiError" type="button" variant="outline" size="sm" :disabled="aiLoading" @click="emit('retryAi')">
          重试 AI 待办
        </Button>
        <RouterLink v-if="hasHiddenScopeItems" to="/workbench" class="home-status-link">
          切回总览 <ArrowRight aria-hidden="true" />
        </RouterLink>
        <RouterLink to="/bots" class="home-status-link">
          Bot 总览 <ArrowRight aria-hidden="true" />
        </RouterLink>
      </div>
    </div>
  </section>

  <section
    v-else
    class="panel home-primary-panel unified-inbox"
    :aria-labelledby="headingId"
    data-glass-surface
  >
    <div class="home-panel-heading unified-inbox-heading">
      <div class="home-panel-title">
        <span class="home-panel-icon"><ListTodo :size="17" aria-hidden="true" /></span>
        <h2 :id="headingId">AI 审批与协同</h2>
        <Badge variant="secondary" class="tab-count">{{ aiTotal }}</Badge>
      </div>
      <RouterLink to="/bots" class="home-panel-link">进入 Bot 总览 <ArrowRight :size="14" aria-hidden="true" /></RouterLink>
    </div>
    <div class="unified-inbox-content min-w-0">
        <AiAttentionPanel
          :items="aiItems"
          :total="aiTotal"
          :scoped-hidden-global-count="hiddenGlobal"
          :scoped-hidden-other-count="hiddenOther"
          :project-id="projectId"
          :error="aiError"
          :loading="aiLoading"
          @retry="emit('retryAi')"
        />
    </div>
  </section>
</template>

<style scoped>
.unified-inbox {
  min-inline-size: 0;
}
.unified-inbox-content {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  gap: 0;
  min-inline-size: 0;
  min-block-size: 0;
}
.unified-inbox .home-panel-heading.unified-inbox-heading {
  gap: 6px 12px;
  padding-block-end: 6px;
  border-block-end: 1px solid var(--yss-colors-border);
}
</style>
