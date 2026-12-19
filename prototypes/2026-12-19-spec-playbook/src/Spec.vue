<script setup lang="ts">
import { ref,watch } from 'vue'
import { ArrowLeft, ArrowUpRight, BookOpenText, ListTree } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { requirements,acceptance, type Mode } from './content'
import { linksFor, type ResourceId } from './resources'
import ResourceLinks from './ResourceLinks.vue'
const p=defineProps<{anchor:string;active:boolean;returnLabel:string;mode:Mode}>()
const emit=defineEmits<{back:[];open:[id:string];material:[id:ResourceId,key:string]}>()
const body=ref<HTMLElement>()
function locate(id:string){
  const target=document.getElementById('source-'+id)
  if(!target||!body.value)return
  target.focus({preventScroll:true})
  body.value.scrollTop+=target.getBoundingClientRect().top-body.value.getBoundingClientRect().top-18
}
// The tab panel becomes measurable only after Reka removes its hidden state.
watch(()=>[p.anchor,p.active,p.returnLabel],(_,__,cleanup)=>{
  let frame=0
  function settle(){
    if(!p.active || (!p.anchor && !p.returnLabel))return
    if(!body.value?.clientHeight){frame=requestAnimationFrame(settle);return}
    if(p.anchor)locate(p.anchor)
    else {body.value.scrollTop=0;body.value.focus({preventScroll:true})}
  }
  frame=requestAnimationFrame(settle)
  cleanup(()=>cancelAnimationFrame(frame))
},{immediate:true,flush:'post'})
</script>
<template>
  <div class="panel manuscript">
    <div class="doc-bar">
      <span><BookOpenText/>主规格</span>
      <ResourceLinks :ids="linksFor(mode)" :mode="mode" place="spec" @open="(id,key)=>emit('material',id,key)"/>
      <Button v-if="anchor || returnLabel" size="sm" variant="outline" @click="emit('back')"><ArrowLeft/>返回 {{anchor || returnLabel}}</Button>
    </div>
    <div class="doc-layout" ref="body" tabindex="-1" aria-label="主规格正文" data-scroll="doc">
      <article>
        <h1>医疗 SCRM 一期 MVP 主规格</h1>
        <p>演示节选 · 依据截图重排。其余条款和验收使用示例内容。</p>
        <section v-for="(section,i) in [requirements,acceptance]" :key="i">
          <h2>{{i?'验收条件':'业务结果与边界'}}</h2>
          <div v-for="c in section" :key="c.id" :id="'source-'+c.id" :class="{located:anchor===c.id}" tabindex="-1" class="paragraph">
            <h3>{{c.id}} {{c.title}}</h3><p>{{c.given}} {{c.when}} {{c.body}} {{c.exception}}</p>
            <small>{{c.refs.length?c.refs.join('、'):c.ref}}</small>
            <Button variant="link" size="sm" :data-key="'para'+c.id" @click="emit('open',c.id)">查看条款<ArrowUpRight/></Button>
          </div>
        </section>
      </article>
      <aside><h3><ListTree/>本页目录</h3>
        <Button variant="ghost" v-for="c in [...requirements,...acceptance]" :key="c.id" @click="locate(c.id)">{{c.id}} {{c.title}}</Button>
      </aside>
    </div>
  </div>
</template>
