<script setup lang="ts">
import { ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import BotMemorySearch from '@/views/Bots/components/BotMemorySearch.vue'
import BotExperienceEditor from '@/views/Bots/components/BotExperienceEditor.vue'
import BotMemoryGovernance from '@/views/Bots/components/BotMemoryGovernance.vue'
import Overview from './components/Overview.vue'
import { projects,bots,entries,revoke,withdrawn } from './demo'

const open = ref(true)
const hashes = ['mem31','mem4','mem5','mem6']
const stage = ref(Math.max(0,hashes.indexOf(location.hash.slice(1))))
const keys = Object.keys(entries)
const pid = ref('pay-team')
function go(i:number) { stage.value=i; location.hash=hashes[i];open.value=true }
window.addEventListener('hashchange',()=>{stage.value=Math.max(0,hashes.indexOf(location.hash.slice(1)))})
const confirmed = ref(false)
const draft = () => ({title:'断网构建前预取依赖',symptom:'首次离线构建缺少依赖',conditions:'macOS, arm64, Node 22',
  exclusions:'锁文件已改变',cause:'本地缓存不完整',solution:'按锁文件预取依赖后再离线构建。',result:'连续三次离线构建通过',
  proof:'manual' as const,evidence:''})
const model = ref(draft())
</script>
<template>
  <Sheet v-model:open="open">
    <Overview :entry="keys[stage]" @enter="go(keys.indexOf($event))"/>
    <SheetContent side="right" class="memory-sheet flex w-full flex-col gap-0 p-0 sm:max-w-[780px]">
      <SheetHeader class="sheet-heading border-b border-border text-start">
        <SheetTitle class="text-base font-semibold">治理与协同工具</SheetTitle>
        <SheetDescription class="context-path">四期交互演练 · 仅使用本页样例，关闭页面后重置</SheetDescription>
      </SheetHeader>
      <div class="sheet-scroll">
        <nav class="demo-tabs" aria-label="阶段演练">
          <Button v-for="(name,i) in Object.values(entries)" :key="name" size="sm"
            :variant="stage===i?'default':'ghost'" :aria-pressed="stage===i" @click="go(i)">{{ name }}</Button>
        </nav>
        <template v-if="stage < 2">
          <div class="demo-tools">
            <span>{{ stage===0?'检索「重复扣款怎么避免」，模拟撤回后核对正文和筛选条件。':'检索「CSV」，展开来源与依据中的结论演进。' }}</span>
            <Button v-if="stage===0" variant="outline" size="sm" @click="revoke">{{ withdrawn?'重置示例':'模拟撤回' }}</Button>
          </div>
          <BotMemorySearch :key="stage" :projects="projects" :bots="bots" :initial-project="pid" :read-only="false"/>
        </template>
        <div v-else-if="stage===2" class="mt-4">
          <BotExperienceEditor v-if="!confirmed" v-model="model" review :busy="false" @save="confirmed=true" @cancel="model=draft()" />
          <div v-else class="bot-ui-surface space-y-3 p-4">
            <h3>已确认 · {{model.title}}</h3><p>适用条件 · {{ model.conditions }}</p>
            <p>{{model.solution}}</p><p>验证依据 · {{model.evidence}}</p>
            <Button size="sm" variant="outline" @click="confirmed=false;model=draft()">重新演练</Button>
          </div>
        </div>
        <BotMemoryGovernance v-else class="mt-4" :projects="projects" :bots="bots" @manage="pid=$event;go(0)"/>
      </div>
    </SheetContent>
  </Sheet>
</template>
