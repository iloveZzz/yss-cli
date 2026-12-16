<script setup lang="ts">
import { fields,refs } from '../study'
import { Button } from './ui/button'
import { Label } from './ui/label'
import { Textarea } from './ui/textarea'
import { ArrowUpRight, PencilLine, Target, CheckCircle2, FileCode2, Ban, ShieldAlert, Waypoints } from '@lucide/vue'
const specRefs=[1,2,3,4,4,4]
const icons=[Target,CheckCircle2,FileCode2,Ban,ShieldAlert,Waypoints]
defineProps<{ spec:boolean, text:string[], readonly:boolean, hiddenSource:boolean, conflict:boolean, resolved:boolean, issue?:number|string|null, late:boolean, manual:boolean }>()
const emit=defineEmits<{update:[index:number,value:string],source:[n:number]}>()
</script>
<template>
  <div class="field" v-for="(value,i) in text" :key="i">
    <div class="line field-title">
      <Label :for="'part'+i"><component :is="icons[i]" :size="14"/>{{fields[i]}}</Label>
      <span v-if="i===1&&resolved" class="fine">交接时已确认</span>
      <span v-else-if="i===1&&conflict" class="fine">按上方选择预览</span>
      <span v-else-if="i===5&&manual" class="fine"><PencilLine :size="12"/> 人工补充</span>
      <Button v-else-if="!hiddenSource" variant="ghost" size="xs" @click="emit('source',spec?specRefs[i]:i===0&&late?25:refs[i])" class="source">第 {{ spec?specRefs[i]:i===0&&late?25:refs[i] }} 轮 <ArrowUpRight/></Button>
    </div>
    <p v-if="readonly||(i===1&&conflict)" class="saved-text">{{value||'无'}}</p>
    <Textarea v-else :id="'part'+i" rows="2" :model-value="value" :aria-invalid="issue===i||Array.from(value.trim()).length>2500||(!value.trim()&&i!==3)" :placeholder="i===5?'补充下一步，如「仅列出差异，等待确认」':'无'" @update:model-value="emit('update',i,String($event))" />
  </div>
</template>
