<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { X } from '@lucide/vue'
import Control from './Control.vue'
import { enter } from './motion'
defineProps<{ title: string }>()
defineEmits<{ close: [] }>()
const el = ref<HTMLDialogElement>()
onMounted(() => {
  el.value?.showModal()
  enter(el.value ?? null, 0, 22)
})
onBeforeUnmount(() => el.value?.close())
</script>
<template>
  <dialog
    ref="el"
    :aria-label="title"
    class="native-panel"
    @cancel.prevent="$emit('close')"
    @click.self="$emit('close')"
  >
    <div class="stack">
      <div class="row heading">
        <h3 class="grow">{{ title }}</h3>
        <Control class="icon orb" aria-label="关闭" variant="ghost" @click="$emit('close')"><X /></Control>
      </div>
      <slot />
    </div>
  </dialog>
</template>
