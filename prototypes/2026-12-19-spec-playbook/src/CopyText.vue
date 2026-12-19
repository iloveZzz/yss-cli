<script setup lang="ts">
import { Check, Copy } from '@lucide/vue'
import { ref,onBeforeUnmount } from 'vue'
import { Button } from '@/components/ui/button'
const p=defineProps<{text:string; label:string}>()
const state=ref('')
let timer:number
async function copy(){
  try {await navigator.clipboard.writeText(p.text);state.value='已复制'}
  catch {state.value='请选取文字复制'}
  clearTimeout(timer)
  timer=window.setTimeout(()=>state.value='',1800)
}
onBeforeUnmount(()=>clearTimeout(timer))
</script>
<template>
  <Button variant="ghost" size="icon-xs" class="copy" :title="label" :aria-label="label" @click="copy">
    <Check v-if="state==='已复制'"/><Copy v-else/>
    <span v-if="state" role="status">{{state}}</span>
  </Button>
</template>
