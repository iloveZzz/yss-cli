<script setup lang="ts">
import { computed } from 'vue'
import { ChevronLeft, CircleCheck, CircleAlert, Clock3, LockKeyhole } from '@lucide/vue'
import { receiptTime, stateText } from '@/stores/mobile-data'
import type { NotificationReceipt } from '@/stores/notification-target'
import Control from '@/ui/Control.vue'
import ReceiptAnswers from '@/ui/ReceiptAnswers.vue'

const props = defineProps<{ notice: NotificationReceipt; host: string }>()
defineEmits<{ back: [] }>()
const completed = computed(() =>
  ['approved', 'answered', 'completed', 'succeeded'].includes(props.notice.status),
)
const pending = computed(() => ['submitting', 'checking', 'accepted'].includes(props.notice.status))
const status = computed(() => {
  const value = props.notice.status
  const labels: Record<string, string> = {
    answered: '已答复',
    expired: '已过期',
    invalidated: '已失效',
    unavailable: '待核对',
    submitting: '已提交，等待送达',
    cancelled: '已取消',
    deliveryFailed: '答复未送达',
    rejected: '已拒绝',
    denied: '已拒绝',
    approved: '已批准',
  }
  return labels[value] ?? (stateText(value) === value ? '状态待核对' : stateText(value))
})
</script>
<template>
  <header class="receipt-header">
    <Control class="back" variant="ghost" aria-label="返回收件箱" @click="$emit('back')">
      <ChevronLeft />收件箱
    </Control>
    <h2>原通知</h2>
    <small><LockKeyhole />只读</small>
  </header>
  <slot />
  <main class="receipt-page">
    <section class="box">
      <div class="state" :class="{ completed, pending }" role="status">
        <CircleCheck v-if="completed" /><Clock3 v-else-if="pending" /><CircleAlert v-else />
        {{ status }}
      </div>
      <h3>{{ notice.title }}</h3>
      <ReceiptAnswers v-if="notice.summary" :summary="notice.summary" :structured="notice.structured" />
    </section>
    <h3 class="details-title">通知详情</h3>
    <dl class="box details-list">
      <div>
        <dt>主机</dt>
        <dd>{{ host }}</dd>
      </div>
      <div v-if="notice.topic">
        <dt>话题</dt>
        <dd>{{ notice.topic }}</dd>
      </div>
      <div v-if="notice.actor">
        <dt>办理人</dt>
        <dd>{{ notice.actor }}</dd>
      </div>
      <div v-if="receiptTime(notice.at)">
        <dt>更新时间</dt>
        <dd>{{ receiptTime(notice.at) }}</dd>
      </div>
      <div v-if="notice.progress">
        <dt>原轮状态</dt>
        <dd>{{ notice.progress }}</dd>
      </div>
    </dl>
    <details v-if="notice.excerpt" class="box excerpt">
      <summary>原轮回复摘要</summary>
      <p>{{ notice.excerpt }}</p>
    </details>
  </main>
</template>
<style scoped>
.receipt-header {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 6px;
  padding-bottom: 12px;
}
.receipt-header h2 {
  font-size: 1.125rem;
}
.receipt-header .back[data-slot] {
  justify-self: start;
  padding-inline: 0 6px;
  margin-left: -5px;
  gap: 1px;
  font-weight: 500;
}
.receipt-header small,
.state {
  display: flex;
  align-items: center;
  gap: 6px;
}
.receipt-header small {
  justify-self: end;
}
.receipt-page {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px var(--space) calc(20px + env(safe-area-inset-bottom));
}
.state {
  color: var(--amber);
  font-size: 0.9375rem;
  font-weight: 600;
}
.state.completed {
  color: var(--success);
}
.state.pending {
  color: var(--accent);
}
.state svg {
  width: 21px;
  height: 21px;
  flex: none;
}
.receipt-page section h3 {
  font-size: 1.375rem;
  margin-top: 12px;
}
.receipt-page section > p {
  margin-top: 10px;
}
.details-title {
  margin: 24px 4px 10px;
  font-size: 1.0625rem;
}
.details-list {
  padding-block: 2px;
}
.details-list > div {
  display: grid;
  grid-template-columns: minmax(4em, auto) 1fr;
  gap: 18px;
  align-items: baseline;
  padding-block: 13px;
}
.details-list > div + div {
  border-top: 1px solid var(--hair);
}
.details-list dt {
  color: var(--muted);
}
.details-list dd {
  text-align: right;
  color: var(--ink);
}
.excerpt {
  margin-top: 16px;
  padding-block: 6px;
}
.excerpt p {
  padding-bottom: 10px;
}
</style>
