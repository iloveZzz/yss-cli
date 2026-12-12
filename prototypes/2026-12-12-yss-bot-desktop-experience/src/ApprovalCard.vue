<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { CircleX, CheckCircle2, CircleOff, AlertTriangle, Clock3, Copy, Check } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { Task, PriorRound } from './model'
import { online, scene } from './offline'
import { assistants } from './catalog'
import { decide, reconcile } from './decisions'
const props = defineProps<{ round: Task | PriorRound; task: Task; baseline: boolean; archived: boolean }>()
const write = computed(() => props.round.type === 'write')
const manual = computed(() => !write.value && scene === 'manual')
const current = computed(() => props.round === props.task)
const checking = computed(() => current.value && !!props.task.request)
const receipt = computed(() => props.round.receipt)
const heading = computed(() =>
  write.value ? '写入确认' : manual.value ? '人工浏览器接管' : '单次切前台执行审批',
)
const progress = computed(() =>
  checking.value ? '核对中' : manual.value ? '等待人工接管' : write.value ? '等待确认' : '等待本机确认',
)
const tone = computed(() => receipt.value?.tone ?? 'checking')
const detail = ref<HTMLElement>()
const notDelivered = ref(false)
const card = ref<HTMLElement>()
const dirs = ['src/main/java/order', 'src/test/java/order']
const copyMessage = ref('')
async function copyDirs() {
  try {
    await navigator.clipboard.writeText(dirs.join('\n'))
    copyMessage.value = '已复制'
  } catch {
    copyMessage.value = '请选中目录复制'
  }
}
function isAtCard() {
  return card.value?.isConnected && card.value.contains(document.activeElement)
}
watch(
  [checking, receipt],
  async () => {
    if (!current.value || !isAtCard()) return
    await nextTick()
    if (!detail.value?.isConnected) return
    detail.value.focus({ preventScroll: true })
    detail.value.scrollIntoView({ block: 'nearest' })
  },
  { flush: 'pre' },
)
function choose(allow: boolean) {
  if (!current.value || props.archived || !online.value) return
  if (write.value && scene === 'failed' && !notDelivered.value) {
    notDelivered.value = true
    return
  }
  decide(props.task, allow)
}
</script>
<template>
  <section
    ref="card"
    class="bot-preference-card approval-card"
    :aria-label="heading"
    :data-bot-question="current ? task.id : undefined"
    :data-art="write ? 'files' : 'window'"
    tabindex="-1"
  >
    <div class="approval-heading">
      <h4>{{ heading }}</h4>
      <span v-if="!receipt" class="approval-phase">{{ progress }}</span>
      <span v-else class="approval-phase">{{
        current ? (round.stopped ? '已停止' : '已处理') : '历史记录'
      }}</span>
    </div>
    <template v-if="write">
      <p class="approval-path">
        {{ assistants[round.author].settings.name }} · {{ task.project }} · <code>{{ round.bound }}</code>
      </p>
      <dl class="bot-scope-facts">
        <dt>检出</dt>
        <dd>~/Projects/order-service · <code>ac0132b</code></dd>
        <dt>{{ baseline ? '编辑目标' : '当前已知改动' }}</dt>
        <dd><code>src/main/java/order/Inventory.java</code></dd>
        <dt>{{ baseline ? '拟批准范围' : '本轮可写目录' }}</dt>
        <dd class="scope-dirs">
          <code v-for="path in dirs" :key="path">{{ path }}</code>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="复制可写目录"
            title="复制可写目录"
            @click="copyDirs"
            @blur="copyMessage = ''"
          >
            <Check v-if="copyMessage === '已复制'" /><Copy v-else />
          </Button>
          <span v-if="copyMessage" role="status">{{ copyMessage }}</span>
        </dd>
      </dl>
    </template>
    <template v-else-if="manual">
      <p class="approval-path">请在本机确认打印预览的合计行，再交还助手。</p>
      <dl class="bot-scope-facts">
        <dt>目标页面</dt>
        <dd>结算工作台 · 打印预览</dd>
        <dt>接手助手</dt>
        <dd>{{ assistants[round.author].settings.name }}</dd>
      </dl>
    </template>
    <template v-else>
      <p class="approval-path">检查打印预览末页的合计行是否完整。</p>
      <dl class="bot-scope-facts">
        <dt>接手助手</dt>
        <dd>{{ assistants[round.author].settings.name }}</dd>
        <dt>目标应用</dt>
        <dd>预览</dd>
        <dt>精确窗口</dt>
        <dd>结算单.pdf — 打印预览</dd>
        <dt>单步动作</dt>
        <dd>将该窗口置前一次</dd>
      </dl>
      <p v-if="!receipt" class="approval-note">仅本次生效，不改变本轮权限。等待期间，本轮仍保留桌面控制权。</p>
    </template>
    <div
      v-if="receipt || checking"
      ref="detail"
      class="decision-receipt"
      tabindex="-1"
      :data-tone="tone"
      :role="receipt?.clash ? 'alert' : 'status'"
      aria-atomic="true"
    >
      <component
        :is="{ checking: Clock3, success: CheckCircle2, neutral: CircleOff, conflict: AlertTriangle }[tone]"
        :size="17"
        aria-hidden="true"
      />
      <template v-if="receipt">
        <div>
          <strong>{{ receipt.clash ? '手机已先批准本轮写入' : receipt.decision }}</strong>
          <p v-if="receipt.clash">{{ receipt.clash }}{{ round.stopped ? '任务已停止。' : '' }}</p>
          <p v-else-if="receipt.detail && receipt.detail !== receipt.decision">{{ receipt.detail }}</p>
        </div>
        <small>{{ receipt.actor }} · {{ receipt.time }}</small>
      </template>
      <template v-else>
        <div>
          <strong>已提交，正在核对原请求。</strong>
          <p>
            {{ task.stopped ? '任务已停止。原决定核对完成后可发送下一轮。' : '核对完成前，请勿重复提交。' }}
          </p>
        </div>
        <Button size="sm" variant="outline" :disabled="!online" @click="reconcile(task)">重新核对</Button>
      </template>
    </div>
    <div v-if="notDelivered && !checking && !receipt" class="decision-receipt" data-tone="failed" role="alert">
      <CircleX :size="17" aria-hidden="true" />
      <div>
        <strong>提交失败，决定未送达</strong>
        <p>工作台未收到本次操作。当前仍为只读，请核对后重新选择。</p>
      </div>
    </div>
    <div
      v-if="current && !receipt && (task.phase === 'review' || task.phase === 'handoff')"
      class="decision-row"
    >
      <span v-if="write && !baseline" id="decline-result" class="decision-hint"
        >拒绝后，助手会继续只读分析。</span
      >
      <Button
        :aria-describedby="write && !baseline ? 'decline-result' : undefined"
        size="sm"
        variant="outline"
        :disabled="!online || archived"
        @click="choose(false)"
        >{{ write ? (baseline ? '继续只读' : '拒绝写入') : manual ? '放弃接管' : '拒绝（保持后台）' }}</Button
      >
      <Button size="sm" :disabled="!online || archived" @click="choose(true)">{{
        write ? '允许本轮写入' : manual ? '我已完成，继续执行' : '批准单次切前台'
      }}</Button>
    </div>
  </section>
</template>
