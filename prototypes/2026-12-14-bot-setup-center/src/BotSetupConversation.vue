<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowUp, History, Plus, Trash2, Sparkles, Square } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import BotSetupProposalCard from './BotSetupProposalCard.vue'
import Disclosure from './Disclosure.vue'
import Pick from './Pick.vue'
import { catalog } from './catalog'
import { actionable, type StudioModel } from './useStudio'
const props = defineProps<{ studio:StudioModel }>()
const { state, pending, session, running, blocked, previewOnly, apply, openEntity, send, stop, choose, reset,
  prepare, revise, dismiss, draft, missingSkill } = props.studio
const handled = computed(() => session.value.proposals.filter(p => !actionable(p)))
const action = ref<'new'|'clear'|'history'>()
const choice = ref('')
const scroller = ref<HTMLElement>()
const input = ref<HTMLElement>()
const suggestions = ['搭建前后端协作频道', '创建一个测试验收助手', '创建独立代码审查助手']
function focusDraft() {
  input.value?.querySelector('textarea')?.focus()
}
function locate(id:number) {
  const card = scroller.value?.querySelector<HTMLElement>('[data-proposal="' + id + '"]')
  card?.focus({ preventScroll:true })
  card?.scrollIntoView({ block:'nearest' })
}
function type(value:string) {
  session.value.draft = value
  if (!value.trim()) session.value.source = undefined
}
function toBottom() {
  nextTick(() => { if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight })
}
function submit() { send(); toBottom() }
function confirmReset() {
  if (running.value || previewOnly.value) return
  reset(action.value === 'clear')
  action.value = undefined
  choice.value = ''
}
watch(() => session.value.run, status => {
  if (status === 'waiting') choice.value = ''
  if (props.studio.tab.value !== 'chat') return
  if (status === 'waiting') toBottom()
  if (status === 'idle' && pending.value[0]) nextTick(() => locate(pending.value[0].id))
})
defineExpose({ focusDraft, locate })
</script>
<template>
  <main class="conversation">
    <div class="chat-tools row spread wrap">
      <h2>当前搭建会话</h2>
      <div class="row">
        <Button variant="outline" :disabled="running || previewOnly" @click="action = 'new'"><Plus />新建会话</Button>
        <Button variant="ghost" @click="action = 'history'"><History />历史记录</Button>
        <Button variant="ghost" size="icon" aria-label="清空记录" title="清空记录" :disabled="running || previewOnly" @click="action = 'clear'"><Trash2 /></Button>
      </div>
    </div>
    <div class="chat-scroll" ref="scroller">
      <section v-if="pending.length" class="stack">
        <h3>待处理提案（{{ pending.length }}）</h3>
        <BotSetupProposalCard v-for="p in pending" :key="p.id" :proposal="p" :read-only="previewOnly"
          :prepare="prepare" :missing-skill="missingSkill" @revise="revise" @dismiss="dismiss"
          @apply="(p, ack) => apply(p.setup,p,ack)" @open="openEntity" />
      </section>
      <div v-if="!pending.length && !session.rounds.length" class="empty chat-welcome">
        <Sparkles /><h2>想搭建怎样的助手或频道？</h2><p>描述目标、角色与分工，先生成提案供你核对。</p>
        <div class="row wrap">
          <Button v-for="s in suggestions" :key="s" variant="outline" :disabled="!!session.draft || previewOnly" @click="type(s); focusDraft()">{{ s }}</Button>
        </div>
      </div>
      <section v-if="session.rounds.length" class="stack">
        <h3>搭建对话</h3>
        <div v-for="(r,i) in session.rounds" :key="i" class="round">
          <div>{{ r.text }}</div>
          <p role="status"><Sparkles />{{ r.answer }}</p>
        </div>
        <div class="row" v-if="session.run === 'waiting'">
          <Pick v-model="choice" label="希望搭建的模板" placeholder="请选择模板" :options="catalog.map(t => ({value:t.id, label:t.name}))"/>
          <Button :disabled="!choice || previewOnly || studio.offline.value" @click="choose(choice)">继续</Button>
        </div>
      </section>
      <Disclosure v-if="handled.length" :label="'已处理的提案与回执（' + handled.length + '）'">
        <BotSetupProposalCard v-for="p in handled" :key="p.id" :proposal="p" read-only @open="openEntity"/>
      </Disclosure>
    </div>
    <div class="composer" ref="input">
      <Textarea aria-label="搭建草稿" :model-value="session.draft" @update:model-value="v => type(String(v))"
        placeholder="描述你需要的助手或协作频道…" :disabled="previewOnly" rows="3"
        @keydown.enter="(e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.isComposing) { e.preventDefault(); submit() } }" />
      <small v-if="draft.error" class="warning" role="alert">{{ draft.error }}</small>
      <div class="row spread">
        <small>本地模拟 · 仅生成提案</small>
        <Button v-if="running" variant="outline" @click="stop"><Square />停止搭建</Button>
        <Button v-else :disabled="blocked || !!draft.error || !session.draft.trim()" @click="submit">发送<ArrowUp /></Button>
      </div>
    </div>
    <Dialog :open="!!action" @update:open="v => !v && (action = undefined)">
      <DialogContent v-if="action === 'history'">
        <DialogTitle>历史记录</DialogTitle>
        <DialogDescription>可回看之前的搭建对话与创建结果。</DialogDescription>
        <p v-if="!state.past.length">暂无历史会话。新建会话后，上一段记录会保存在这里。</p>
        <Disclosure v-for="(s,i) in state.past" :key="i" :label="'会话 ' + (state.past.length - i) + ' · ' + s.proposals.length + ' 个提案'">
          <p v-for="(r,j) in s.rounds" :key="j">{{ r.text }}<br>{{ r.answer }}</p>
          <p v-if="s.draft">未发送 · {{ s.draft }}</p>
          <BotSetupProposalCard v-for="p in s.proposals" :key="p.id" :proposal="p" read-only
            @open="id => { action = undefined; openEntity(id) }"/>
        </Disclosure>
      </DialogContent>
      <DialogContent v-else-if="action">
        <DialogTitle>{{ action === 'new' ? '新建搭建会话？' : '清空搭建记录？' }}</DialogTitle>
        <DialogDescription>{{ action === 'new' ? '当前会话将转入历史记录。' : '将清空当前和历史会话，包括未发送草稿。' }}{{ pending.length ? '有 ' + pending.length + ' 张未处理提案将作废。' : '' }}已创建的助手和频道会保留。</DialogDescription>
        <div class="row actions"><Button variant="outline" @click="action = undefined">取消</Button>
          <Button :variant="action === 'clear' ? 'destructive' : 'default'" @click="confirmReset">{{ action === 'new' ? '确认新建' : '确认清空' }}</Button></div>
      </DialogContent>
    </Dialog>
  </main>
</template>
