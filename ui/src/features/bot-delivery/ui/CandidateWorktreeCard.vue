<script setup lang="ts">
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
  <section v-if="current.scope" class="delivery-section">
    <div class="delivery-heading">
      <h3>工程范围</h3>
      <div class="inline-actions">
        <Button v-if="canRevise" type="button" variant="outline" size="sm" :disabled="busy" @click="emit('openRevise')">核对新修订</Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class="query-collapse-toggle"
          :aria-expanded="!collapsed"
          @click="emit('update:collapsed', !collapsed)"
        >
          {{ collapsed ? '展开范围' : '收起范围' }}
        </Button>
      </div>
    </div>
    <template v-if="!collapsed">
      <p>{{ current.scope.draft.deliverable }}</p>
      <dl class="delivery-facts">
        <dt>实现工程</dt><dd>{{ current.scope.implement.checkout.name }} · <code>{{ current.scope.implement.checkout.path }}</code></dd>
        <dt>候选基线</dt><dd><code>{{ current.scope.implement.base }}</code></dd>
        <dt>读写路径</dt><dd>{{ current.scope.implement.paths.join('、') }}</dd>
        <template v-if="current.scope.review">
          <dt>只读核对</dt><dd>{{ current.scope.review.checkout.name }} · <code>{{ current.scope.review.checkout.path }}</code><br /><code>{{ current.scope.review.base }}</code></dd>
        </template>
        <template v-if="current.candidate">
          <dt>候选工作区</dt><dd><code>{{ current.candidate.path }}</code><br /><code>{{ current.candidate.branch }}</code></dd>
        </template>
      </dl>
      <Button
        v-if="available && current.candidate && !current.candidate.created"
        type="button"
        variant="outline"
        :disabled="busy"
        @click="emit('createWorkspace')"
      >
        创建候选工作区
      </Button>
    </template>
  </section>
</template>
