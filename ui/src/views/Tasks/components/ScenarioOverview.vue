<script setup lang="ts">
import { computed } from 'vue'
import { ListChecks } from '@lucide/vue'
import type { VerificationScenario } from '@yss/protocol/board-progress'
import { Button } from '@/components/ui/button'
import type { Clause } from '@/services/spec-reader'
import { describe, scenarioSource, verificationContext } from '../schemas/acceptance'

const props=defineProps<{
  items:{ ac:Clause; plan:VerificationScenario; token?:string }[]
  busy:boolean
}>()
defineEmits<{ start:[] }>()
const executable=computed(()=>props.items.filter(item=>item.token))
const available=computed(()=>executable.value.length)
const generated=computed(()=>executable.value.filter(i=>i.plan.via==='generated').reduce((n,i)=>n+i.plan.count,0))
const reused=computed(()=>executable.value.filter(i=>i.plan.via==='library').reduce((n,i)=>n+i.plan.count,0))
const services=computed(()=>executable.value.filter(item=>item.plan.kind==='service').length)
const roles=computed(()=>[...new Set(props.items.map(item=>item.plan.role).filter(Boolean))])
</script>

<template>
  <section class="scenarios" aria-label="验证场景">
    <div class="intro">
      <div>
        <h3 v-if="available"><ListChecks aria-hidden="true" />可自动验证 {{ available }}/{{ items.length }} 条
          <span v-if="services">含 {{ services }} 条真实服务实测</span>
        </h3>
        <h3 v-else><ListChecks aria-hidden="true" />{{ items.length }} 条待体验或核对</h3>
        <p v-if="generated || reused">
          <template v-if="generated">已按规格生成 {{generated}} 组用例，通过后自动收录到本机。</template>
          <template v-if="reused">将复用 {{reused}} 组已验证用例，在当前版本重新运行。</template>
        </p>
        <p v-if="available>200">请选择范围，每次最多验证 200 条。</p>
        <p v-else-if="available">启动后创建本人任务。工程有变化时自动复验，完成后由你体验并确认。</p>
        <p v-if="roles.length">{{roles.join('、')}}的体验意见需单独记录。</p>
        <p v-if="available && available<items.length">另有 {{items.length-available}} 条未自动验证，展开可查看原因。</p>
        <p v-else-if="!available && items.some(item=>item.plan.kind==='uncovered')">规格或工程更新后会重新核对。尚未实测的条件不计为通过。</p>
      </div>
      <Button v-if="available && available<=200" type="button" :disabled="busy" @click="$emit('start')">开始自动验证 {{available}} 条</Button>
    </div>
    <details>
      <summary>查看{{available ? '验证场景与依据' : '体验步骤与预期'}}</summary>
      <ol>
        <li v-for="{ac,plan} in items" :key="ac.id">
          <div><strong>{{ac.title}}</strong> <small>{{scenarioSource(plan)}}</small></div>
          <p v-if="verificationContext(ac).steps">{{verificationContext(ac).steps}}</p>
          <p v-if="describe(ac)">预期　{{describe(ac)}}</p>
          <p v-if="plan.note" class="note">{{plan.note}}</p>
          <p v-for="(example,index) in plan.via==='table' ? [] : plan.examples" :key="index" class="example"><span v-if="plan.generated">用例 {{index+1}}　</span>{{example}}</p>
        </li>
      </ol>
    </details>
  </section>
</template>

<style scoped>
.scenarios {
  margin-block:14px; padding:12px 15px 7px; font-size:13px; line-height:1.6; overflow-wrap:anywhere;
  background:color-mix(in srgb,var(--acb-accent) 4%,var(--acb-paper));
  border:1px solid color-mix(in srgb,var(--acb-accent) 16%,var(--acb-paper)); border-radius:10px;
}
.intro,h3,li>div { display:flex; align-items:center; gap:4px 10px; flex-wrap:wrap; }
.intro { justify-content:space-between; gap:10px; }
.intro>div { flex:1 1 300px; min-width:0; }
h3 { font-size:14px; font-weight:600; color:var(--acb-accent); margin-block-end:3px; }
h3 svg { width:16px; height:16px; margin-inline-end:-4px; }
small,.example,h3 span { font-size:12px; color:var(--acb-muted); font-weight:400; }
.example { white-space:pre-wrap; }
summary { width:fit-content; cursor:pointer; color:var(--acb-accent); font-weight:500; line-height:30px; }
summary:hover { text-decoration:underline; }
li { display:grid; gap:3px; padding-block:9px; border-block-start:1px solid var(--acb-line); }
li>div { justify-content:space-between; }
.note { color:var(--workbench-warning); }
:deep(button[data-slot=button]) { min-height:34px; height:auto; font-size:13px; white-space:normal; }
@media (width < 720px), (pointer:coarse) {
  summary { line-height:44px; }
  :deep(button[data-slot=button]) { min-height:44px; }
}
</style>
