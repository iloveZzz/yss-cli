<script setup lang="ts">
import { ChevronRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { DeliveryView } from '@/services/workbench-delivery'

defineProps<{
  current: DeliveryView
  canRevise: boolean
  available: boolean
  busy: boolean
  collapsed: boolean
}>()

const emit = defineEmits<{
  'update:collapsed': [value: boolean]
  openRevise: []
  createWorkspace: []
}>()
</script>

<template>
  <section v-if="current.scope" class="delivery-scope">
    <div class="scope-header">
      <button type="button" class="scope-toggle"
        :aria-expanded="!collapsed" @click="emit('update:collapsed', !collapsed)">
        <ChevronRight class="delivery-chevron" />工程范围 · {{ current.scope.implement.checkout.name }}
      </button>
      <Button v-if="canRevise" type="button" variant="ghost" size="sm" :disabled="busy" @click="emit('openRevise')">核对新修订</Button>
    </div>
    <div v-if="!collapsed" class="delivery-section">
      <p>{{ current.scope.draft.deliverable }}</p>
      <p v-if="current.scope.draft.note" class="scope-note">{{ current.scope.draft.note }}</p>
      <dl class="delivery-facts">
        <dt>目标工程</dt><dd>{{ current.scope.implement.checkout.name }} · <code>{{ current.scope.implement.checkout.path }}</code></dd>
        <dt>候选基线</dt><dd><code>{{ current.scope.implement.base }}</code></dd>
        <dt>允许路径</dt><dd>{{ current.scope.implement.paths.join('、') || '全部允许路径（受保护文件除外）' }}</dd>
        <template v-if="current.scope.review">
          <dt>只读核对</dt><dd>{{ current.scope.review.checkout.name }} · <code>{{ current.scope.review.checkout.path }}</code><br /><code>{{ current.scope.review.base }}</code></dd>
        </template>
        <template v-if="current.candidate">
          <dt>候选工作区</dt><dd><code>{{ current.candidate.path }}</code><br /><code>{{ current.candidate.branch }}</code></dd>
        </template>
      </dl>
      <Button
        v-if="available && !['verify', 'analyze'].includes(current.scope.draft.purpose ?? '') && current.candidate && !current.candidate.created"
        type="button"
        variant="outline"
        :disabled="busy"
        @click="emit('createWorkspace')"
      >
        创建候选工作区
      </Button>
    </div>
  </section>
</template>

<style scoped>
.scope-header { display: flex; align-items: center; gap: 10px; border-bottom: 1px solid var(--yss-colors-border); }
.scope-toggle { display: flex; align-items: center; flex: 1; min-width: 0; gap: 8px; padding: 10px 0; font-weight: 550; font-size: 13px; text-align: left; }
.scope-toggle:hover { color: var(--yss-color-primary-control); }
.scope-header > button + button { color: var(--yss-color-primary-control); }
.scope-note { white-space: pre-wrap; color: var(--brand-color-text-secondary); }
.delivery-section { margin-top: 8px; }
</style>
