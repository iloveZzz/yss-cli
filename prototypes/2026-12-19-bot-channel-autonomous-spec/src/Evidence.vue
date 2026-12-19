<script setup lang="ts">
import { computed } from 'vue'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/registry/new-york-v4/ui/collapsible'
import { Button } from '@/registry/new-york-v4/ui/button'
import { Check, ChevronDown, Clock3, FileWarning, ShieldCheck } from '@lucide/vue'
import { type Work, pair, tests, passed, states, explain, specName } from './catalog'
import { workspace } from './workspace'
import Face from './Face.vue'
const props = defineProps<{ t: Work; activity: boolean }>()
const { open, s, close } = workspace()
const list = computed(() => tests(props.t))
const events = computed(() => {
  const t = props.t
  const rows = [['范围', '第 ' + t.version + ' 版 · ' + s.rooms[t.room].title]]
  if (t.from >= 0) rows.push(['来源', '单聊确认的摘要。未接收私聊原文。'])
  if (!['grant', 'blocked', 'member'].includes(t.status))
    rows.push([
      '权限',
      t.status === 'done'
        ? '本次权限已结束，原工程未改。'
        : ['stopped', 'revoked'].includes(t.status)
          ? '已结束'
          : t.bg
            ? '允许本机限时后台'
            : '仅当前窗口',
    ])
  if (t.stage >= 1) rows.push(['复用', '核对了两个工程。复用已有后端校验，仅补齐本次差额。'])
  if (t.title === specName && t.stage >= 3)
    rows.push(['首测', 'AC-04 未通过。FE-' + t.version + '.1 在停用邮件后仍显示自助入口。'])
  if (t.stage >= 4 && t.title === specName)
    rows.push(['修正', '前端候选已更新为 ' + pair(t)[0] + '。保留首测结果。'])
  if (t.stage === 5) rows.push(['复验', pair(t).join(' + ') + '，测试验收助手独立复验通过。'])
  return rows
})
</script>
<template>
  <div class="scroll content">
    <p class="eyeline">{{ t.title }} · 第 {{ t.version }} 版</p>
    <template v-if="activity">
      <strong>{{ states[t.status] }} · {{ explain(t) }}</strong>
      <div class="mini-team">
        <div v-for="i in t.actorIds" :key="i">
          <Face :person="i" :size="26" /><span>{{
            ['核对规则', '后端开发', '前端开发', '独立验收', '核对依赖'][i]
          }}</span>
        </div>
      </div>
      <div v-if="t.stage >= 2" class="bases">
        <p v-for="(v, i) in pair(t)" :key="v">
          {{ i === 0 ? 'hello-frontend' : 'hello-backend' }}<b>{{ v }}</b
          ><small>基线 HELLO-{{ i === 0 ? 'FRONTEND' : 'BACKEND' }}-{{ t.version }}.0</small>
        </p>
      </div>
      <ol class="history">
        <li v-for="([title, body], i) of events" :key="i">
          <b>{{ title }}</b><span>{{ body }}</span>
        </li>
        <li v-for="(e, i) in t.events" :key="'e' + i">
          <b>记录</b><span>{{ e }}</span>
        </li>
      </ol>
    </template>
    <template v-else>
      <h3>组合实测 · {{ passed(t) }} / {{ list.length }} 通过</h3>
      <p>hello-local 隔离环境 · {{ pair(t).join(' + ') }}</p>
      <div class="meta"><ShieldCheck />测试验收助手独立验证 · 仅为模拟记录</div>
      <p v-if="t.stage === 4" class="tip">前端已换版，旧版本的 3 项通过记录仍在原组合，本组合等待复验。</p>
      <Collapsible
        v-for="([code, title, result], i) of list"
        :key="code"
        :default-open="i === 3"
        class="test"
      >
        <CollapsibleTrigger as-child>
          <Button variant="ghost"
            ><Check v-if="i < passed(t)" /><FileWarning v-else-if="i === 3 && t.stage === 3" /><Clock3
              v-else /><span>{{ code }}</span
            >{{ title }}<ChevronDown
          /></Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p v-if="code === 'AC-04' && t.title === specName && t.stage >= 3" class="failed">
            首测 · FE-{{ t.version }}.1 仍显示自助入口，已退回前端。
          </p>
          <p v-if="i < passed(t)">{{ i === 3 ? '复验' : '实测' }} · {{ result }}</p>
          <p v-else>当前组合尚未通过这项验证。</p>
        </CollapsibleContent>
      </Collapsible>
      <p class="tip">记录归属于上述版本，未作业务签收。</p>
    </template>
  </div>
  <footer>
    <Button
      v-if="activity && ['paused', 'decision', 'run', 'hold', 'lost'].includes(t.status)"
      variant="ghost"
      class="danger"
      @click="open('revoke', t)"
      >撤回本次授权</Button
    >
    <Button v-if="t.stage >= 2" variant="outline" @click="open(activity ? 'evidence' : 'activity', t)">{{
      activity ? '实测依据' : '工作过程'
    }}</Button>
    <Button @click="close">完成查看</Button>
  </footer>
</template>
