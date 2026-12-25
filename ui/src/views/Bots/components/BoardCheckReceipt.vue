<script setup lang="ts">
import { onBeforeUnmount, shallowRef } from 'vue'
import type { Attempt } from '@/services/acceptance-board'
import { Check, ChevronDown, CircleHelp, X } from '@lucide/vue'
import { getVerifierCredential } from '@/services/workbench-autonomy'

const props = defineProps<{ check: NonNullable<Attempt['candidate']>['checks'][number]; label: string; time: string }>()
const rows = shallowRef<Awaited<ReturnType<typeof getVerifierCredential>>[]>([])
const error = shallowRef(false)
let active: AbortController | undefined
async function toggle(event: Event) {
  active?.abort()
  if (!(event.target as HTMLDetailsElement).open) {
    rows.value = []
    return
  }
  error.value = false
  const { evidence, repeatEvidence } = props.check
  if (!evidence) return
  const controller = new AbortController()
  active = controller
  const ids = repeatEvidence ? [evidence, repeatEvidence] : [evidence]
  try {
    const results = await Promise.all(ids.map(id => getVerifierCredential(id, controller.signal)))
    if (results.some(({ credential }, index) => credential.id !== ids[index])) throw new Error()
    if (!controller.signal.aborted) rows.value = results
  } catch {
    if (!controller.signal.aborted) error.value = true
  }
}
onBeforeUnmount(() => active?.abort())
</script>

<template>
  <details class="check-receipt" @toggle="toggle">
    <summary :data-result="check.status">
      <span class="marker">
        <Check v-if="check.status === 'passed'" :size="16" />
        <X v-else-if="check.status === 'failed'" :size="16" />
        <CircleHelp v-else :size="16" />
      </span>
      <span class="name">{{ label }} <b>{{ check.status === 'passed' ? '通过' : check.status === 'failed' ? '未通过' : '未核实' }}</b></span>
      <time :datetime="check.at" :title="check.at">{{ time }}</time>
      <span class="hint">{{ check.repeatEvidence ? '检查与复现凭证' : check.evidence ? '检查凭证' : '版本信息' }}<ChevronDown :size="14" /></span>
    </summary>
    <div class="receipt-body">
      <small>候选 <code>{{ check.digest.slice(0,12) }}</code> · 基线 <code>{{ check.head.slice(0,12) }}</code></small>
      <small v-if="!check.evidence">暂无检查凭证</small>
      <div v-else-if="error" role="alert">
        当前无法核对原件，请回原工作台或收起后重试。
        <small>检查凭证 {{ check.evidence }}</small>
        <small v-if="check.repeatEvidence">失败复现凭证 {{ check.repeatEvidence }}</small>
      </div>
      <small v-else-if="!rows.length" role="status">正在读取凭证…</small>
      <div v-for="({ credential: item, logText }, index) in rows" :key="item.id">
        <b>{{ index ? '失败复现凭证' : '检查凭证' }} · {{ item.verifierName }} · 退出码 {{ item.exitCode ?? '未知' }}</b>
        <small>{{ item.id }}</small>
        <small>受测内容 {{ item.worktreeDigestBefore.slice(0,12) }} · 配置 {{ item.verifierConfigDigest.slice(0,12) }}</small>
        <pre v-if="logText" tabindex="0" aria-label="本轮检查输出">{{ logText }}</pre>
        <small v-if="item.logTruncated">原始输出已截断。</small>
      </div>
    </div>
  </details>
</template>

<style scoped>
.check-receipt { min-width: 0; font-size: 12px; overflow-wrap: anywhere; }
summary { display: grid; grid-template-columns: 27px minmax(0,1fr) auto; gap: 1px 10px; align-items: baseline; cursor: pointer; min-height: 44px; font-variant-numeric: tabular-nums; --tone: var(--secondary); --marker: var(--brand-color-fill-secondary); }
summary[data-result='failed'] { --tone: var(--workbench-danger); --marker: var(--workbench-danger-bg); }
summary[data-result='passed'] { --tone: var(--workbench-success); --marker: var(--workbench-success-bg); }
.marker { display: grid; place-items: center; align-self: start; grid-row: 1 / 3; width: 27px; height: 27px; border-radius: 50%; color: var(--tone); background: var(--marker); }
.name { display: flex; gap: 0 8px; flex-wrap: wrap; font-size: 13px; font-weight: 600; }
.name b { color: var(--tone); font-size: 12px; font-weight: 550; }
time { color: var(--secondary); }
.hint { display: flex; align-items: center; gap: 3px; grid-column: 2 / -1; color: var(--accent-text); }
summary:hover .hint { text-decoration: underline; }
summary::-webkit-details-marker { display: none; }
details[open] .hint svg { transform: rotate(180deg); }
.receipt-body { margin: 5px 0 2px 37px; display: grid; gap: 8px; grid-template-columns: minmax(0,1fr); }
.receipt-body > div { display: grid; gap: 2px; min-width: 0; }
small { display: block; color: var(--secondary); font-size: inherit; line-height: 1.55; }
pre { margin: 6px 0 10px; padding: 8px; background: var(--brand-color-fill-secondary); border-radius: 6px; max-height: 9rem; overflow: auto; white-space: pre-wrap; min-width: 0; overflow-wrap: anywhere; }

</style>
