<script setup lang="ts">
import { fields,refs } from '../study'
import { Button } from './ui/button'
import { Label } from './ui/label'
import { Textarea } from './ui/textarea'
import { ArrowUpRight, PencilLine } from '@lucide/vue'
defineProps<{ text:string[], readonly:boolean, hiddenSource:boolean, conflict:boolean, resolved:boolean, late:boolean, manual:boolean }>()
const emit=defineEmits<{update:[index:number,value:string],source:[n:number]}>()
</script>
<template>
  <div class="field" v-for="(value,i) in text" :key="i">
    <div class="line field-title">
      <Label :for="'part'+i"><span class="idx">0{{i+1}}</span>{{fields[i]}}</Label>
      <span v-if="i===1&&resolved" class="fine">本次人工裁决</span>
      <span v-else-if="i===5&&manual" class="fine"><PencilLine :size="12"/> 人工补充</span>
      <Button v-else-if="!hiddenSource" variant="ghost" size="xs" @click="emit('source',i===0&&late?25:refs[i])" class="source">第 {{ i===0&&late?25:refs[i] }} 轮 <ArrowUpRight/></Button>
    </div>
    <p v-if="readonly" class="saved-text">{{value||'无'}}</p>
    <Textarea v-else :id="'part'+i" rows="1" :model-value="value" :readonly="i===1 && (conflict||resolved)" :aria-invalid="value.trim().length>2500||(!value.trim()&&i!==3)" :placeholder="i===5?'补充下一步，如「仅列出差异，等待确认」':'无'" @update:model-value="emit('update',i,String($event))" />
  </div>
</template>
