<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { Button } from '@/components/ui/button'
import BotMemorySearch from '@/views/Bots/components/BotMemorySearch.vue'
import { projects,bots,revoke,withdrawn,examples } from './demo'
const host = ref<HTMLElement>()

// Exercise the real form, including its scope switch, cancellation and validation.
async function tryExample(value:string) {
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
        <h1>MEM6.1 · 检索与依据</h1>
        <p>选择样例发起检索。仅使用本页模拟资料，刷新后重置。</p>
        <nav aria-label="检索样例">
          <Button v-for="[title,value] in examples" :key="title" variant="outline" @click="tryExample(value)">{{ title }}</Button>
          <Button variant="ghost" @click="revoke">{{ withdrawn ? '恢复支付规则' : '撤回支付规则' }}</Button>
        </nav>
      </section>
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
