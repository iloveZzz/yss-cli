<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ArrowRight, Check, CircleAlert, FileText, History, Layers, Paperclip, Route, ShieldCheck, Sparkles, Star, UsersRound } from '@lucide/vue'
import { Button } from './components/ui/button'
import { Badge } from './components/ui/badge'
import { Card } from './components/ui/card'
import { Label } from './components/ui/label'
import Pick from './Pick.vue'
import Identity from './Identity.vue'
import Glyph from './Glyph.vue'
import Room from './Room.vue'
import { channels, duties, inherit, invalid, lead, none, projects, reused, roles, spec, type Starter } from './scenarios'

const index = ref(0), open = ref(false), legacy = ref(false)
const channel = computed(() => channels[index.value])
const mode = ref(roles[0]), reply = ref(spec), member = ref(spec), existing = ref(reused)
const project = ref(none), overrides = ref<Record<string,string>>({})
const coordinator = computed(() => mode.value === roles[0] ? lead : mode.value === roles[1] ? existing.value : member.value)
const people = computed(() => [...new Set([coordinator.value, ...channel.value.people])])
const example = ref<Starter>()
const replyMissing = computed(() => !people.value.includes(reply.value) || reply.value===invalid)
const blocked = computed(() => coordinator.value===invalid || replyMissing.value)
function leave() {
  open.value = false
  nextTick(() => {
    const selector = legacy.value ? '.heading-row button' : '.roster footer button'
    document.querySelector<HTMLElement>(selector)?.focus()
  })
}
function select(i: number) {
  if (index.value === i) return
  index.value = i
  mode.value = roles[0]
  existing.value = reused
  member.value = reply.value = channel.value.people[0]
  overrides.value = {}
  example.value = undefined
}
function enter(old: boolean) {
  if (!old && blocked.value) return
  legacy.value = old
  open.value = true
  nextTick(() => {
    window.scrollTo(0,0)
    document.querySelector<HTMLElement>('.roomhead h1')?.focus()
  })
}
</script>

<template>
  <header class="bar">
    <div class="row"><Glyph :icon="6" class="mini"/><b>Bot 总览</b><span class="path">/</span>{{ open ? (legacy ? '原有研发频道' : channel.name) : '用对话搭建助手与频道' }}</div>
    <div class="row"><span class="offline"><i/> 本地演练</span><span class="wide">模拟数据 · 不访问真实工程</span></div>
  </header>
  <Room v-if="open" :index="legacy ? 0 : index" :reply="legacy ? spec : reply" :leader="legacy ? spec : coordinator"
    :main="legacy ? none : project" :overrides="legacy ? {} : overrides" :legacy="legacy" :starter="legacy ? undefined : example"
    @back="leave"/>
  <main v-else class="setup">
    <div class="between wrap heading-row">
      <div><h1><Sparkles/>用对话搭建助手与频道</h1><p>选择协作场景，分别指定谁回答问题、谁跟进事项。</p></div>
      <Button variant="outline" @click="enter(true)"><History/>体验已有频道</Button>
    </div>
    <section class="sheet setup-grid">
      <aside>
        <h2><Layers/>协作频道 <span class="count">3</span></h2>
        <div class="templates">
          <Button v-for="(c,i) in channels" :key="c.name" variant="ghost" class="template" :aria-pressed="index===i" @click="select(i)">
            <Glyph :icon="c.icon"/>
            <span><b>{{ c.name }}</b><small>{{ c.sub }}</small></span>
            <Check v-if="index===i" class="blue"/>
          </Button>
        </div>
        <div class="examples">
          <h3><FileText/>起步案例 <span class="count">{{ channel.starters.length }}</span></h3>
          <p>选择后只填入草稿，可在频道中编辑。</p>
          <Button v-for="item in channel.starters" :key="item.title" variant="outline" class="sample" :aria-pressed="example?.title===item.title" @click="example=example?.title===item.title ? undefined : item">
            <span><b>{{ item.title }}</b><small>{{ item.text }}</small></span>
            <Check v-if="example?.title===item.title" class="blue"/><Paperclip v-else/>
          </Button>
        </div>
      </aside>
      <article class="roster">
        <div class="between wrap">
          <div class="row"><Glyph :icon="channel.icon"/><div><h2>{{ channel.name }}</h2><p>主工程可在原话题首次绑定</p></div></div>
          <div class="project"><Pick v-model="project" label="频道主工程" :options="[none,...projects]"/></div>
        </div>
        <Card class="settings">
          <div class="answer">
            <div><Label for="reply"><Star class="gold"/>默认答复助手</Label><p id="reply-desc">处理未点名的日常问答</p></div>
            <Pick id="reply" :model-value="replyMissing ? '' : reply" @update:model-value="v=>reply=v"
              placeholder="请重新指定答复助手" label="默认答复助手" description-id="reply-desc"
              :error-id="replyMissing?'reply-error':undefined" :options="people.filter(p => p!==invalid)"/>
          </div>
          <div class="answer">
            <div><h3 id="coordinator-role"><Route class="blue"/>频道协调员</h3><p>主持新事项，安排分工并跟进结果</p></div>
            <div class="choice"><div class="segments" role="group" aria-labelledby="coordinator-role">
              <Button v-for="v in roles" :key="v" variant="ghost" :aria-pressed="mode===v" @click="mode=v">{{ v }}</Button>
            </div>
            <Pick v-if="mode===roles[2]" v-model="member" label="指定兼任成员" :options="channel.people"/>
            <Pick v-if="mode===roles[1]" v-model="existing" label="复用协调员" :options="[reused,invalid]" :error-id="coordinator===invalid?'coordinator-error':undefined"/>
            </div>
          </div>
          <div v-if="replyMissing" id="reply-error" class="hint warn" role="alert"><CircleAlert/>原答复助手“{{reply}}”不在当前名单中，请重新选择或恢复原成员。</div>
          <div v-if="coordinator===invalid" id="coordinator-error" class="hint warn" role="alert"><CircleAlert/>该助手已停用，无法主持。请重选或新建。</div>
          <div v-else class="hint"><ShieldCheck/>{{ mode===roles[2] ? '协调职责只读。专业工作单独核对授权，不自派、不自批。' : '专职协调员只读，不代替专业成员执行、审批或验收。' }}</div>
        </Card>
        <div class="between wrap"><h3><UsersRound/>成员编排 <span class="count">{{ people.length }}</span></h3><span class="sub">负责工程 · 只在本频道生效</span></div>
        <div class="rosterlist">
          <div v-for="p in people" :key="p" class="person">
            <Identity :person="p"/>
            <div><div class="row wrap"><b>{{ p }}</b><Badge v-if="p===reply" variant="outline" class="amber"><Star/>答复</Badge><Badge v-if="p===coordinator" variant="outline"><Route/>{{mode===roles[2] ? '兼任协调' : '专职协调'}}</Badge></div>
              <small>{{ duties[p] }}</small></div>
            <Pick v-if="channel.people.includes(p)" :model-value="overrides[p]||inherit" :label="p+'负责工程'" :options="[inherit,...projects]" @update:model-value="v=>overrides[p]=v"/>
            <span v-else class="sub right">按事项范围只读</span>
          </div>
        </div>
        <footer class="between wrap"><span>{{ project===none?'未绑定时只使用本次材料，成员工程暂不启用。':'执行前逐项复核实际工程与权限。' }}</span>
          <Button :disabled="blocked" @click="enter(false)">创建并打开<ArrowRight/></Button>
        </footer>
      </article>
    </section>
  </main>
</template>
