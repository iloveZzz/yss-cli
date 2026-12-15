<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { Button } from '@/components/ui/button'
import BotQuestionCard from '@/views/Bots/components/BotQuestionCard.vue'
import BotMemorySearch from '@/views/Bots/components/BotMemorySearch.vue'
import { projects,bots,revoke,withdrawn,examples,submitted } from './demo'
const asking=ref(false)
const session=ref(0)
const outcome=ref('')
const question={id:'condition',eventId:1,prompt:'请确认适用身份，是会员还是非会员？',reason:'需要补充条件才能核实适用的记忆。',options:[{label:'会员'},{label:'非会员'}],state:'open' as const,answer:null}
async function startQuestion(){
  session.value++
  outcome.value=''
  await tryExample('退款上限是多少')
  asking.value=true
}
async function complete(answer:string) {
  asking.value=false
  const resolved=['会员','非会员'].includes(answer)
  if(resolved) await tryExample(answer+'退款上限')
  outcome.value=resolved?'已按补充身份重新核验 · 本次检索计 1 次命中':'条件仍不明确，本次未提供依据。'
  return true
}
const host = ref<HTMLElement>()

// Exercise the real form, including its scope switch, cancellation and validation.
async function tryExample(value:string) {
  asking.value=false
  outcome.value=''
  const input = host.value?.querySelector<HTMLInputElement>('.query input')
  if (!input) return
  input.value = value
  input.dispatchEvent(new Event('input',{bubbles:true}))
  await nextTick()
  input.form?.requestSubmit()
}
</script>
<template>
  <main class="overview app-shell" data-bot-workspace>
    <div class="demo" ref="host">
      <header class="row">
        <strong>YSS Bot</strong><span>治理与协同工具 / 项目事实与全文检索</span>
      </header>
      <section class="examples">
        <h1>MEM6.2 · 中文记忆与适用条件</h1>
        <p>选择样例发起检索。仅使用本页模拟资料，刷新后重置。</p>
        <nav aria-label="检索样例">
          <Button @click="startQuestion">体验一次追问</Button>
          <Button v-for="[title,value] in examples" :key="title" variant="outline" @click="tryExample(value)">{{ title }}</Button>
          <Button variant="ghost" @click="revoke">{{ withdrawn ? '恢复支付规则' : '撤回支付规则' }}</Button>
        </nav>
      </section>
      <div v-if="asking" class="mb-4 space-y-2">
        <BotQuestionCard conversation-id="preview" :job-id="'demo-'+session" :disabled="false" :question="question" @accepted="complete(submitted)" />
        <Button variant="outline" @click="asking=false;outcome='已取消，未交付资料，不计入查询。'">取消本次任务</Button>
      </div>
      <p v-if="!asking && outcome" role="status" class="mb-3">{{ outcome }}</p>
      <BotMemorySearch :projects="projects" :bots="bots" initial-project="pay-team" :read-only="false" />
    </div>
  </main>
</template>
<style scoped>
.overview {overflow:auto;background:var(--workbench-bg);display:block}
.demo {width:min(880px,100%);margin:0 auto;padding:16px 20px 40px;color:var(--workbench-text)}
header, p {font-size:12px;color:var(--workbench-secondary)}
header {border-bottom:1px solid var(--workbench-border);padding-bottom:12px}
h1 {font-size:19px;letter-spacing:-.02em;margin-bottom:4px}
strong, h1 {font-weight:600;color:var(--workbench-title)}
.examples {margin:20px 0 16px}
nav {display:flex;gap:6px;flex-wrap:wrap;margin-top:12px}
@media (max-width:720px) {.demo{padding:12px}nav button {min-height:44px}}
</style>
