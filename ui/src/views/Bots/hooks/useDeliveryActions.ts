import { computed, type Ref } from 'vue'
import type { DeliveryStatusDto } from '@yss/protocol'

export const DELIVERY_STATUS_LABELS: Readonly<Record<DeliveryStatusDto, string>> = {
  draft: '待核对草稿',
  review: '待验收核对',
  running: '执行中',
  admissionPending: '准入核对中',
  stopPending: '停止收口中',
  canceling: '取消收口中',
  canceled: '已取消',
  passed: '已通过验收',
  returned: '已退回修改',
}

export function deliveryStatusLabel(status: string): string {
  return DELIVERY_STATUS_LABELS[status as DeliveryStatusDto] ?? status
}

export function canReviseDeliveryStatus(status: string | undefined): boolean {
  return status === 'draft' || status === 'review' || status === 'returned'
}

export function canCancelDeliveryStatus(status: string | undefined): boolean {
  return Boolean(status && status !== 'passed' && status !== 'canceled')
}

export function useDeliveryActions(statusRef: Ref<string | undefined>) {
  const label = computed(() => deliveryStatusLabel(statusRef.value ?? ''))
  const canRevise = computed(() => canReviseDeliveryStatus(statusRef.value))
  const canCancel = computed(() => canCancelDeliveryStatus(statusRef.value))
  const isTerminal = computed(() => statusRef.value === 'passed' || statusRef.value === 'canceled')
  return { label, canRevise, canCancel, isTerminal }
}
