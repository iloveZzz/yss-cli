import { computed } from 'vue'
import { createSharedComposable, useDocumentVisibility, useStorage } from '@vueuse/core'

import { preferredMotion as system } from '@/features/appearance'

export const useChannelMotion = createSharedComposable(() => {
  const reduced = useStorage('yss.bot.channel.reduceMotion', false)
  const visibility = useDocumentVisibility()
  const enabled = computed(() => !reduced.value && system.value !== 'reduce' && visibility.value === 'visible')
  return { enabled, reduced, system }
})
