<script setup lang="ts">
import { onScopeDispose, ref } from 'vue'
import { BookOpenText, Image, MonitorPlay, RotateCw, TriangleAlert } from '@lucide/vue'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { resources, type ResourceId } from './resources'
import ContactSample from './ContactSample.vue'

const props=defineProps<{id:ResourceId;failure:boolean;from:string}>()
const emit=defineEmits<{close:[];recovered:[]}>()
const item=resources[props.id]
const state=ref(props.failure?'failed':'ready')
const title=ref<HTMLElement>()
let timer:number
function retry(){
  state.value='loading'
  title.value?.focus({preventScroll:true})
  timer=window.setTimeout(()=>{state.value='ready';emit('recovered')},550)
}
onScopeDispose(()=>clearTimeout(timer))
</script>
<template>
  <Sheet :open="true" @update:open="v=>{if(!v)emit('close')}">
    <SheetContent class="source-sheet material-sheet" @close-auto-focus.prevent
                  @open-auto-focus.prevent="title?.focus({preventScroll:true})">
      <div class="sheet-head" tabindex="-1" ref="title">
        <SheetTitle>{{item.label}}</SheetTitle>
        <SheetDescription><component :is="id==='still'?Image:item.kind==='prototype'?MonitorPlay:BookOpenText"/>
          {{item.note}} · 模拟数据</SheetDescription>
      </div>
      <div class="sheet-inside">
        <div v-if="state==='failed'" role="alert" class="material-error">
          <TriangleAlert/><h2>暂时无法打开这个原型</h2>
          <p>可以重新读取，或返回查看交互说明。</p>
          <Button size="sm" variant="outline" @click="retry"><RotateCw/>重新读取</Button>
        </div>
        <p v-else-if="state==='loading'" class="material-error" role="status"><RotateCw class="animate-spin"/>正在读取原型…</p>
        <template v-else-if="id==='contacts'">
          <ContactSample preview/>
          <p class="sample-note">切换角色，对照相同号码下的可见名单。这里只模拟查重，不保存联系人。</p>
        </template>
        <article v-else-if="id==='steps'" class="sample-guide">
          <h2>同一个号码，不同角色看到什么？</h2>
          <p>在「新增联系人」中，用示例号码核对当前可见的疑似联系人。提示人数应和列表一致。</p>
          <ol>
            <li>选择「普通员工」，保留尾号 0001。列表只有甲，点「核对归属」查看第一组。</li>
            <li>选择「主管」。同一号码下可见甲和乙，提示也变为两人。</li>
            <li>选择「换一个号码」。尾号 0002 没有匹配，换回后重新显示当前角色可见的人。</li>
          </ol>
          <p class="sample-note">以上是演示范围，实际权限和查重结果需要另查实测。</p>
        </article>
        <article v-else-if="id==='archive'" class="sample-guide">
          <h2>先核对机会状态</h2>
          <p>有编辑资格的员工可以归档待成单的销售机会。已成单或已丢单的机会，需先按权限恢复待成单。</p>
          <p>归档后保留归属和历史。所附参考图仅展示确认画面。</p>
        </article>
        <figure v-else class="sample-still">
          <div role="img" aria-label="静态参考，归档前确认历史记录将保留">
            <h2>归档这条销售机会？</h2><p>归档后保留机会归属和历史记录。</p>
          </div>
          <figcaption>静态参考图 · 仅用于核对文案和画面，不能执行归档。</figcaption>
        </figure>
      </div>
      <div class="sheet-footer"><span>{{item.kind==='interaction'?'交互说明':id==='still'?'静态参考':'原型预览'}}</span>
        <Button size="sm" variant="outline" @click="emit('close')">返回{{from}}</Button>
      </div>
    </SheetContent>
  </Sheet>
</template>
