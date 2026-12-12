<script setup lang="ts">
import { watch,computed } from 'vue'
import { Button } from '@/components/ui/button'
import { Check } from '@lucide/vue'
import { catalogId,usePrototypeSurface } from './surface'
import { ages,priorities } from './logic'
const props=defineProps<{value:string,priority:string,revision:number,topic:string,locked:boolean}>()
const emit=defineEmits<{choose:[key:string,value:string]}>()
const surfaceId='spec_choice'
const {root,error,show}=usePrototypeSurface(surfaceId,e=>{
  const {key,value,rev,topic}=e.context
  if(props.locked || e.surfaceId!==surfaceId || rev!==String(props.revision) || topic!==props.topic || e.name!=='pick')return
  if(typeof value!=='string' || (key!=='age' && key!=='priority') || e.sourceComponentId!==key+'_'+value)return
  if(key==='priority' && props.value!=='both')return
  if(Object.hasOwn(key==='age'?ages:priorities,value))emit('choose',key,value)
})
watch(()=>[props.value,props.priority,props.topic,props.revision],()=>{
  const components:Record<string,unknown>[]=[]
  const data:Record<string,string>={}
  const children:string[]=[]
  const text=(id:string,label:string)=>{
    data[id]=label;components.push({id,component:'Text',text:{'@path':'/'+id}});return id
  }
  const row=(key:string,values:Record<string,string>,selected:string)=>{
    const buttons=Object.entries(values).map(([value,label])=>{
      const id=key+'_'+value
      components.push({id,component:'Button',child:text(id+'_label',label),variant:selected===value?'primary':'default',
        action:{event:{name:'pick',context:{key,value,rev:String(props.revision),topic:props.topic}}}})
      return id
    })
    components.push({id:key,component:'Row',children:buttons});children.push(key)
  }
  children.push(text('age_label','Q4　年龄怎么录入？'))
  row('age',ages,props.value)
  if(props.value==='both'){
    children.push(text('priority_label','Q4.1　两者不一致时，按哪个值显示？'))
    row('priority',priorities,props.priority)
  }
  components.push({id:'root',component:'Column',children})
  show([{version:'1.0',createSurface:{catalogId,surfaceId}},{version:'1.0',updateDataModel:{surfaceId,path:'/',value:data}},{version:'1.0',updateComponents:{surfaceId,components}}])
},{immediate:true})
const nodes=computed(()=>root.value?.kind==='Column'?root.value.children:[])
</script>
<template>
  <div class="a2" data-surface="spec_choice">
    <p v-if="error" role="alert">选项暂时无法载入，可用原题文字答复。</p>
    <template v-for="node in nodes" :key="node.id">
      <h3 v-if="node.kind==='Text'">{{node.text}}</h3>
      <div v-else-if="node.kind==='Row'" class="choices" role="group" :aria-label="node.id==='age'?'年龄录入':'优先顺序'">
        <template v-for="choice in node.children" :key="choice.id">
          <Button v-if="choice.kind==='Button'" :aria-pressed="choice.variant==='default'" :disabled="locked" variant="outline" @click="choice.activate()">
            <Check v-if="choice.variant==='default'"/>{{choice.label}}<small v-if="choice.id==='age_birth'">推荐</small>
          </Button>
        </template>
      </div>
    </template>
  </div>
</template>
