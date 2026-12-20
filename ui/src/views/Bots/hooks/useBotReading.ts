import { shallowRef } from 'vue'

export const readingModes = [
  { id: 'orca', name: 'Orca 默认', size: 13, line: 20 },
  { id: 'balanced', name: '均衡', size: 14, line: 23 },
  { id: 'comfortable', name: '舒适', size: 15, line: 25 },
] as const

// Shared across topics in this page. Reloading restores the agreed default.
export const reading = shallowRef<(typeof readingModes)[number]['id']>('orca')
