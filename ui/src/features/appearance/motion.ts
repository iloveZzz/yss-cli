import { computed, shallowRef } from 'vue'
import { useMediaQuery } from '@vueuse/core'

export const reduceByChoice = shallowRef(false)
export const systemReduce = useMediaQuery('(prefers-reduced-motion: reduce)')
export const reduced = computed(() => reduceByChoice.value || systemReduce.value)
export const preferredMotion = computed(() => (reduced.value ? 'reduce' : 'no-preference'))
