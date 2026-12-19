<script setup lang="ts">
import { ref } from 'vue'
import { Search, X } from '@lucide/vue'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@/components/ui/input-group'
defineProps<{ label:string }>()
const query=defineModel<string>({required:true})
const field=ref<{ $el: HTMLInputElement }>()
const focus=()=>field.value?.$el.focus()
function escape(event:KeyboardEvent){
  if(!event.isComposing)query.value=''
}
defineExpose({focus})
</script>
<template>
  <InputGroup class="finder">
    <InputGroupInput ref="field" v-model="query" autocomplete="off" :aria-label="label" :placeholder="label" @keydown.esc.stop="escape" />
    <InputGroupAddon align="inline-start"><Search /></InputGroupAddon>
    <InputGroupAddon align="inline-end">
      <InputGroupButton v-if="query" size="icon-xs" aria-label="清空查找" @click="query='';focus()"><X/></InputGroupButton>
      <kbd v-else aria-hidden="true">/</kbd>
    </InputGroupAddon>
  </InputGroup>
</template>
