<script setup lang="ts">
import { computed } from 'vue'
import { ArrowLeft, Bot, CheckCheck, Columns3, FileText, History, Inbox, ListChecks, RotateCcw } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import Choice from '../Choice.vue'
import { roles, titles, type Page } from './sample'
import { useLinked } from './useLinked'
import Runtime from './Runtime.vue'
import Tasks from './Tasks.vue'
import Evidence from './Evidence.vue'
import Detail from './Detail.vue'

const app=useLinked()
const {v,go,depth,role,todo,allBot,back,reset,last}=app
const isBot=computed(()=>v.page==='bots')
const main=[['bots','Bot',Bot],['scope','任务',CheckCheck],['spec','规格',FileText]] as const
const taskTabs=[['scope',ListChecks],['board',Columns3],['list',History],['inbox',Inbox]] as const
function current(k:Page){return (isBot.value?'bots':v.page==='spec'?'spec':'scope')===k}
</script>

<template>
  <div class="linked">
    <header class="strip flexline">
      <img src="../images/blue.webp" alt="">
      <b>YSS 工作台</b><span class="quiet extra">/　SCRM 研发群</span>
      <span class="mark">本地模拟 · P4</span><i class="grow"/>
      <Choice v-model="role" :options="roles" label="模拟身份和数据状态"/>
      <Button variant="ghost" title="重置示例" aria-label="重置示例" @click="reset"><RotateCcw/><span class="extra">重置</span></Button>
    </header>
    <div class="workspace">
      <nav class="rail" aria-label="工作台">
        <Button v-for="[key,label,icon] of main" :key="key" variant="ghost" :data-return="'nav'+key" :aria-current="current(key)?'page':undefined" @click="go(key)">
          <component :is="icon"/>{{ label }}<span v-if="key==='bots'&&allBot" class="bubble">{{allBot}}</span>
        </Button>
      </nav>
      <main data-scroll>
        <div class="bar flexline">
          <Button v-if="depth" variant="ghost" aria-label="返回上一级" title="返回上一级" @click="back"><ArrowLeft/></Button>
          <h1 tabindex="-1" data-heading>{{isBot?'运行看板':v.page==='spec'?'规格':'任务'}}</h1>
          <nav v-if="!isBot" class="tabrow" aria-label="视图">
            <Button v-for="[key,icon] of taskTabs" :key="key" :data-return="'tab'+key" variant="ghost"
              :aria-current="v.page===key?'page':undefined" @click="go(key)">
              <component :is="icon"/>{{key==='inbox'&&todo?'需要我决定':titles[key]}}
              <span v-if="key==='inbox'&&todo" class="amount">{{todo}}</span>
            </Button>
          </nav>
        </div>
        <div v-if="last" class="caution flexline" role="status">上次读取 14:39 · 当前状态待更新，暂停答复与派发。<Button variant="outline" @click="role='normal'">模拟刷新</Button></div>
        <div v-else-if="role==='reader'" class="caution" role="status">顾言只读视角 · 仅可查阅可见工作，不能代林舟答复。独立话题不可见。</div>
        <Runtime v-if="isBot" :app="app"/>
        <Tasks v-else-if="['board','list','inbox'].includes(v.page)" :app="app"/>
        <Evidence v-else :app="app"/>
      </main>
    </div>
    <Detail :app="app"/>
  </div>
</template>
