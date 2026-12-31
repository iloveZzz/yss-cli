<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import type { ManualMeasurement, ProjectRecheck } from '@yss/protocol/board-progress'
import type { Clause } from '@/services/spec-reader'
import { describe, verificationContext } from '../schemas/acceptance'

const props = defineProps<{
  capture: NonNullable<ProjectRecheck['checks'][number]['capture']>
  ac: Clause
  destination: string
  failure?: string
  initialEnvironment?: string
  remaining: number
  busy: boolean
  saving: boolean
  stale: boolean
  error: string
}>()
const emit = defineEmits<{ save: [input: ManualMeasurement]; cancel: []; skip: [] }>()
const id = useId()
const form = useTemplateRef('form')
const heading = useTemplateRef('heading')
const environment = ref(props.initialEnvironment ?? '')
const observation = ref('')
const original = ref('')
const confirmed = ref(false)
const result = ref<ManualMeasurement['result']>()
const attempted = ref(false)
const service = computed(() => props.capture.scope === '真实服务')
const steps = computed(() => verificationContext(props.ac).steps)
const dirty = computed(() => result.value || observation.value || original.value || confirmed.value ||
  environment.value !== (props.initialEnvironment ?? ''))
const invalid = computed(() => {
  if (!attempted.value) return undefined
  if (!result.value) return { field:'verdict', message:'请先选出本次实测结果。' }
  if (environment.value.trim().length < 2) return { field:'environment', message:'请填写实际测试环境。' }
  if (props.capture.target && !environment.value.includes(props.capture.target))
    return { field:'environment', message:'环境须包含“' + props.capture.target + '”。' }
  if (observation.value.trim().length < 2) return { field:'observation', message:'请写下实际看到的结果。' }
  if (original.value.trim().length < 10) return { field:'original', message:'请粘贴至少 10 个字符的原始记录。' }
  if (!confirmed.value) return { field:'confirmed', message:'请确认已实测、脱敏并同意保存。' }
  return undefined
})
function validation(field: string) {
  return invalid.value?.field === field ? { 'aria-invalid': true, 'aria-describedby': id + '-error' } : {}
}
function submit() {
  if (props.busy || props.stale) return
  attempted.value = true
  if (invalid.value || !result.value) {
    void nextTick(() => form.value?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus())
    return
  }
  emit('save', { token:props.capture.token, clause:props.ac.id, confirmed:true, result:result.value,
    environment:environment.value.trim(), observation:observation.value.trim(), original:original.value })
}
onMounted(() => {
  heading.value?.focus({ preventScroll:true })
  form.value?.scrollIntoView({ block:'nearest' })
})
watch(() => props.error || props.stale, message => {
  if (message) form.value?.querySelector<HTMLElement>('[role=alert]')?.focus()
}, { flush:'post' })
</script>

<template>
  <form ref="form" class="measurement" :aria-labelledby="id" :aria-busy="saving" novalidate @submit.prevent="submit">
    <div class="heading">
      <span>{{ ac.id }} · {{ capture.scope }}</span>
      <span role="status">本轮剩 {{ remaining }} 条</span>
    </div>
    <h3 :id="id" ref="heading" tabindex="-1">{{ ac.title }}</h3>
    <dl>
      <template v-if="steps"><dt>操作</dt><dd>{{ steps }}</dd></template>
      <dt>预期</dt><dd>{{ describe(ac) }}</dd>
      <template v-if="failure"><dt>上次</dt><dd class="failure">{{ failure }}</dd></template>
    </dl>
    <div v-if="stale && !saving" class="stale" tabindex="-1" role="alert">
      原实测范围已变化，本条输入未保存。请保留需要的内容，再按当前版本复验。
      <Button size="sm" variant="outline" type="button" @click="emit('cancel')">查看当前范围</Button>
    </div>
    <fieldset :disabled="busy" class="observation">
      <legend class="sr-only">记录本次实测</legend>
      <div class="verdict" role="radiogroup" aria-label="实测结果">
        <label><input v-model="result" type="radio" :disabled="stale" :name="id" value="passed" v-bind="validation('verdict')" />符合预期</label>
        <label><input v-model="result" type="radio" :disabled="stale" :name="id" value="failed" v-bind="validation('verdict')" />发现问题</label>
      </div>
      <label>测试环境
        <Input v-model="environment" :readonly="stale" autocomplete="off" :maxlength="200" v-bind="validation('environment')"
          :placeholder="capture.target || (service ? '实际使用的服务和测试环境' : '使用的设备、浏览器或应用版本')" />
      </label>
      <label>实际观察
        <Textarea v-model="observation" :readonly="stale" :maxlength="1000" rows="2" v-bind="validation('observation')"
          placeholder="写下具体结果或差异，避免只填“通过”" />
      </label>
      <label>脱敏原始记录
        <Textarea v-model="original" :readonly="stale" :maxlength="24576" rows="2" spellcheck="false" autocomplete="off" v-bind="validation('original')"
          :placeholder="service ? '粘贴实际响应状态码（如 HTTP 200）和脱敏后的响应内容' : '粘贴本次实测的页面读数或操作记录'" />
      </label>
      <small v-if="!stale">仅用测试数据，移除真实姓名、联系方式、医疗信息和登录凭据。</small>
      <label v-if="!stale" class="confirm">
        <Checkbox v-model="confirmed" aria-label="确认实测、脱敏并保存到工程" v-bind="validation('confirmed')" />
        <span>我已实测并脱敏，同意在「{{ destination }}」新增记录、原件和清单，保留历史记录。</span>
      </label>
      <p v-if="!stale && (invalid || error)" :id="id+'-error'" tabindex="-1" role="alert">{{ invalid?.message || error }}</p>
      <div v-if="!stale" class="save">
        <Button size="sm" type="submit">{{ saving ? '正在保存…' : remaining > 1 ? '保存并继续' : '保存本次实测' }}</Button>
        <Button v-if="remaining > 1 && !dirty" size="sm" variant="outline" type="button" @click="emit('skip')">暂跳过</Button>
        <Button size="sm" variant="ghost" type="button" @click="emit('cancel')">{{ dirty ? '放弃本条并退出' : '退出复验' }}</Button>
      </div>
      <small v-if="!stale">保存后还需核对实测，任务状态和验收通过数不会自动改变。</small>
    </fieldset>
  </form>
</template>

<style scoped>
.measurement {
  display:grid; min-width:0; gap:7px; font-size:13px; color:var(--acb-ink);
  scroll-margin-block:12px; line-height:1.5;
}
.heading, .save, .verdict, .measurement .verdict label { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
.heading { justify-content:space-between; color:var(--acb-accent); font-size:12px; font-weight:500; }
.measurement h3 { font-size:15px; line-height:1.4; font-weight:600; }
dl { display:grid; grid-template-columns:auto minmax(0,1fr); gap:4px 12px; }
dt, small { color:var(--acb-muted); }
.failure { color:var(--workbench-warning); }
.measurement fieldset.observation { min-width:0; display:grid; gap:7px; }
.observation > label { display:grid; gap:3px; }
.verdict { border-block-start:1px solid var(--acb-line); padding-top:4px; }
.measurement .verdict label { flex-direction:row; min-height:32px; margin-inline-end:10px; cursor:pointer; }
.measurement .verdict input { appearance:auto; width:16px; height:16px; min-height:16px; accent-color:var(--acb-accent); }
.measurement :deep(textarea), .measurement :deep([data-slot=input]) { font-size:13px; background:var(--acb-paper); }
.measurement :deep(textarea) { min-height:54px; max-height:12rem; }
.measurement .confirm { display:grid; grid-template-columns:auto minmax(0, 1fr); gap:7px; align-items:start; cursor:pointer; }
.confirm :deep([role=checkbox]) { margin-top:2px; }
small { font-size:12px; }
[role=alert] { color:var(--destructive); }
.stale { display:flex; flex-wrap:wrap; align-items:center; gap:6px; color:var(--workbench-warning); }
@media (width < 720px), (pointer:coarse) {
  .measurement .verdict label, .measurement .confirm, .measurement :deep(button[data-slot=button]) { min-height:44px; }
}
</style>
