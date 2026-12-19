<script setup lang="ts">
import { ref,computed, nextTick } from 'vue'
import { ChevronDown, FileText, Hash, Info, UserRound, MessageSquareText } from '@lucide/vue'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Collapsible,CollapsibleTrigger,CollapsibleContent } from '@/components/ui/collapsible'
import { records, type RecordRow } from './content'
import CopyText from './CopyText.vue'

const props=defineProps<{scope:string}>()
const review=computed(()=>records.find(i=>i.id==='review' && (!props.scope || i.clauses.includes(props.scope))))
const selected=ref<RecordRow>(),index=ref<number>(),pair=ref(false),visible=ref(false),technical=ref(false)
const file=computed(()=>selected.value?.files?.[index.value??-1])
const comparisons=computed(()=>records.filter(i=>i.id===selected.value?.id||i.id===selected.value?.pair))
let trigger:HTMLElement|null
function show(item:RecordRow,attachment?:number,compare=false){
  trigger=document.activeElement as HTMLElement
  selected.value=item;index.value=attachment;pair.value=compare;technical.value=false;visible.value=true
}
function closeFocus(e:Event){
  e.preventDefault()
  nextTick(()=>trigger?.isConnected&&trigger.focus({preventScroll:true}))
}
defineExpose({show})
</script>
<template>
  <Sheet v-model:open="visible">
    <SheetContent v-if="selected" class="source-sheet" :class="{comparison:pair}" @close-auto-focus="closeFocus">
      <div class="sheet-head">
        <SheetTitle>{{pair?'对照实测':file?'引用材料':selected.excerpt?'核对出处':'查看原件'}}</SheetTitle>
        <SheetDescription>{{pair?'同一验收条件下的两次独立观察':selected.kind+' · '+selected.version}}</SheetDescription>
      </div>
      <div class="sheet-inside">
        <template v-if="pair">
          <h2>AC-02 · 重复号码的可见范围</h2>
          <p>{{selected.action}}</p>
          <div class="twins">
            <section v-for="item in comparisons" :key="item.id">
              <small>{{item.kind}}</small><h2>{{item.env}}</h2>
              <div v-if="item.sample" class="sample" aria-label="当次实测数值">
                <div><UserRound/>列表显示<strong>{{item.sample.listed}} 人</strong></div>
                <div :class="{diff:item.sample.hint!==item.sample.listed}"><MessageSquareText/>提示显示<strong>{{item.sample.hint}} 人</strong></div>
              </div>
              <p>{{item.text}}</p>
              <footer>{{item.source}}<br/>{{item.actor}} · {{item.day}}</footer>
            </section>
          </div>
          <p class="limit"><Info/>仅比较甲版验收在两个候选构建上的表现，不能推断主干或生产环境的结果。</p>
          <section v-if="review" class="opinion">
            <h3>单独记录的体验意见</h3>
            <p>{{review.text}}</p><small>{{review.actor}} · {{review.day}} · {{review.env}}</small>
          </section>
        </template>
        <template v-else>
          <h2>{{file?.name ?? selected.title}}</h2>
          <p class="raw-text">{{file?.text??selected.text}}</p>
          <div v-if="selected.note" class="limit"><Info/>{{selected.note}}</div>
          <dl class="sheet-meta">
            <template v-for="(v,k) in {出处:selected.source,材料:file?.path,适用条款:selected.clauses.join('、'),版本:selected.version,环境:selected.env,操作:selected.action,提供者:selected.actor,时间:selected.day}" :key="k">
              <template v-if="v"><dt>{{k}}</dt><dd>{{v}}</dd></template>
            </template>
          </dl>
          <Collapsible v-if="selected.raw" v-model:open="technical">
            <CollapsibleTrigger as-child><Button variant="outline" size="sm"><Hash/>{{technical?'收起':'展开'}}原始标识<ChevronDown/></Button></CollapsibleTrigger>
            <CollapsibleContent class="tech"><code>{{selected.raw}}</code><CopyText :text="selected.raw" label="复制原始标识"/></CollapsibleContent>
          </Collapsible>
        </template>
      </div>
      <div class="sheet-footer"><span><FileText/>演示材料</span><Button size="sm" variant="outline" @click="visible=false">返回证据</Button></div>
    </SheetContent>
  </Sheet>
</template>
