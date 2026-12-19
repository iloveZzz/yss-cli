<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button } from '@/registry/new-york-v4/ui/button'
import {
  CircleCheck,
  Download,
  ChevronRight,
  ArrowRight,
  Pause,
  Play,
  LoaderCircle,
  CircleAlert,
  History,
  ShieldCheck,
  Clock3,
  Layers,
  FileCheck2,
  RotateCcw,
  Square,
  Hand,
} from '@lucide/vue'
import { workspace } from './workspace'
import { type Work, states, steps, passed, tests, pair, explain, canFetch, people, specName } from './catalog'
import v3 from './login-v3.zip?url'
import v4 from './login-v4.zip?url'
import v1 from './search-v1.zip?url'
const props = defineProps<{ task: Work }>()
const { s, open, review, change, decide, resume } = workspace()
const t = computed(() => props.task),
  state = computed(() => t.value.status)
const running = computed(() => ['run', 'recheck', 'stopping'].includes(state.value))
const danger = computed(() =>
  ['grant', 'lost', 'decision', 'member', 'missing', 'blocked'].includes(state.value),
)
const got = ref(false)
const file = computed(() => (t.value.version === 4 ? v4 : t.value.version === 1 ? v1 : v3))
const label = computed(() => (state.value === 'run' ? steps[t.value.stage] : states[state.value]))
</script>
<template>
  <article class="receipt" :class="{ running, urgent: danger }">
    <div class="receipt-head">
      <FileCheck2 class="artifact" />
      <div class="receipt-name">
        <strong>{{ t.title }}</strong>
        <span
          >第 {{ t.version }} 版 · {{ t.actorIds.length }} 位成员{{
            t.status === 'done' ? ' · 隔离成果' : ''
          }}</span
        >
      </div>
      <span class="status" role="status">
        <CircleCheck v-if="state === 'done'" /><LoaderCircle class="spin" v-else-if="running" /><CircleAlert
          v-else-if="danger"
        /><Clock3 v-else />{{ label }}
      </span>
    </div>
    <div
      class="flow"
      v-if="running || ['paused', 'hold', 'decision', 'lost'].includes(state)"
      aria-label="当前步骤"
    >
      <span v-for="(x, i) of steps" :key="x" :class="{ done: t.stage > i, here: t.stage === i }">{{
        x
      }}</span>
    </div>
    <div class="checks-line" v-if="['done', 'missing'].includes(state)">
      <Button variant="ghost" class="item" @click="open('evidence', t)"
        ><FileCheck2 /><span>组合实测</span><b>{{ passed(t) }} / {{ tests(t).length }} 通过</b><ChevronRight
      /></Button>
      <Button variant="ghost" class="item" @click="open('activity', t)"
        ><Layers /><span>前后端版本</span><b>{{ pair(t).join('　/　') }}</b
        ><ChevronRight
      /></Button>
    </div>
    <p class="explanation" :class="{ ready: state === 'done' }">
      <ShieldCheck v-if="state === 'done'" />{{
        s.suspended && state === 'lost' ? '本机服务已中断，恢复后会先核对上次结果。' : explain(t)
      }}
    </p>
    <p v-if="state === 'member'" class="tip">缺少{{ t.needs.map((i) => people[i].short).join('、') }}</p>
    <div class="actions">
      <template v-if="canFetch(t)">
        <Button as-child
          ><a
            :href="file"
            :download="'hello-' + (t.version === 1 ? 'search' : 'login') + '-v' + t.version + '-demo.zip'"
            @click="got = true"
            ><Download />{{ got ? '再次取回示例包' : '取回两端成果' }}</a
          ></Button
        >
        <Button variant="outline" @click="open('evidence', t)">查看实测</Button>
      </template>
      <Button v-else-if="['grant', 'blocked'].includes(state)" @click="review(t)"
        >核对本次权限<ArrowRight
      /></Button>
      <Button v-else-if="state === 'member'" @click="open('settings')">补充成员</Button>
      <Button
        v-else-if="s.suspended && ['decision', 'hold', 'paused'].includes(state)"
        @click="open('service')"
        >恢复服务后继续</Button
      >
      <template v-else-if="state === 'decision'">
        <Button @click="decide(t)">按第 3 版隐藏入口</Button>
        <Button variant="outline" @click="open('spec')">查看原文</Button>
      </template>
      <Button v-else-if="(state === 'lost' || state === 'missing') && s.suspended" @click="open('service')"
        >检查本机服务</Button
      >
      <Button v-else-if="state === 'lost' || state === 'missing'" @click="change(t, 'recheck')"
        ><RotateCcw />{{ state === 'lost' ? '核对原执行' : '找回原版本' }}</Button
      >
      <template v-else-if="state === 'run'">
        <Button variant="outline" @click="change(t, 'paused')"><Pause />暂停</Button>
        <Button variant="ghost" @click="change(t, 'hold')"><Hand />接管</Button>
      </template>
      <Button v-else-if="state === 'paused' || state === 'hold'" @click="resume(t)"
        ><Play />恢复自动推进</Button
      >
      <Button
        v-if="['run', 'paused', 'hold', 'decision', 'blocked', 'grant', 'member', 'lost'].includes(state)"
        variant="ghost"
        @click="open('stop', t)"
        ><Square />停止</Button
      >
      <Button class="secondary-link" variant="ghost" @click="open('activity', t)"><History />过程</Button>
    </div>
    <small v-if="got" class="tip" role="status">已请求下载模拟 ZIP，含两端变更说明和组合实测样例。</small>
  </article>
  <div v-if="state === 'done' && s.room === 0 && t.title === specName" class="soft-link bot-round-footer">
    <Button variant="ghost" @click="open('subscription')"
      >{{ s.follow ? '已订阅新版差异' : '订阅新版差异' }}<ChevronRight /></Button
    ><span>新版确认后，只比较变化。</span>
  </div>
</template>
