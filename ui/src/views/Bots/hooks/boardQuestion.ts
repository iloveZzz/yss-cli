import type { InjectionKey, ShallowRef } from 'vue'

// Move the live card, keeping the same draft, permission checks and pending submission.
export const boardQuestionKey: InjectionKey<ShallowRef<{
  conversation: string; job: string; input: string; target: HTMLElement
} | undefined>> = Symbol('board-question')
