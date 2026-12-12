<script setup lang="ts">
import { computed, h, onErrorCaptured,ref } from 'vue'
import { createLibrary,defineComponent as component,Renderer } from '@openuidev/vue-lang'
import { z } from 'zod'
import type { Insight } from './logic'
const props=defineProps<{items:Insight[],fallback:boolean}>()
const emit=defineEmits<{locate:[key:string]}>()
const failed=ref(false)
onErrorCaptured(()=>{failed.value=true; return false})
const library=createLibrary({
  root:'Review',
  components:[
    component({name:'Review',description:'当前话题所选方案的影响',props:z.object({children:z.array(z.unknown())}),
      component:p=>h('div',{'data-view':'openui'},(p.props.children as unknown[]).map(it=>p.renderNode(it)))}),
    component({name:'Finding',description:'已核对的条款与引用',props:z.object({anchor:z.string()}),
      component:p=>{
        const entry=props.items.find(i=>i.key===p.props.anchor)
        if(!entry)throw Error('过期引用')
        return h('section',{class:'finding '+(entry.tone||''),'data-ref':entry.key},[
          h('div',{class:'between'},[h('b',entry.title),entry.key==='done'?h('small',entry.source):h('button',{class:'source-link',type:'button',title:'定位相关内容',onClick:()=>emit('locate',entry.key)},entry.source)]),h('p',entry.body)
        ])
      }})
  ]
})
const program=computed(()=>['root = Review(['+props.items.map((_,i)=>'part'+i).join(', ')+'])',
  ...props.items.map((item,i)=>'part'+i+' = Finding('+JSON.stringify(item.key)+')')].join('\n'))
</script>
<template>
  <div aria-live="polite">
    <template v-if="fallback||failed">
      <div class="alert" role="status">动态分析暂不可用，已保留条款清单和答复。</div>
      <section v-for="item in items" :key="item.key" class="finding"><b>{{item.source}}　{{item.title}}</b><p>{{item.body}}</p></section>
    </template>
    <Renderer v-else :key="program" :library="library" :response="program" :is-streaming="false" @error="errors=>{if(errors.some(e=>e.severity!=='warning'))failed=true}"/>
  </div>
</template>
