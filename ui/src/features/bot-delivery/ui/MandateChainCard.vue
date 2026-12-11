<script setup lang="ts">
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { dateLabel } from '@/services/workbench'
import type { BotDistillRunItem } from '@/services/workbench-bots'
import type {
  MandateDetailView,
  StoredMandate,
  StoredVerifierCredential,
} from '@/services/workbench-autonomy'
import { MANDATE_STATUS_LABELS } from '../hooks/useAutonomyActions'
import BotQueuedNotesBar from './BotQueuedNotesBar.vue'
import BudgetGuardBadge from './BudgetGuardBadge.vue'

defineProps<{
  mandates: ReadonlyArray<StoredMandate>
  selectedMandateId: string
  mandateDetail?: MandateDetailView
  credentialDetail?: { credential: StoredVerifierCredential; logText: string }
  busy: boolean
  readOnly: boolean
  distillBusy: boolean
  distillRun: BotDistillRunItem | null
}>()

const emit = defineEmits<{
  selectMandate: [id: string]
  revokeMandate: [mandate: StoredMandate]
  distillMandate: []
  stopDistillMandate: []
  inspectCredential: [credentialId: string]
  changed: []
}>()
</script>

<template>
  <div v-if="mandates.length" class="delivery-inset">
    <h4>Mandate 版本链</h4>
    <div class="inline-actions">
      <Button
        v-for="m in mandates"
        :key="m.id"
        type="button"
        size="sm"
        :variant="selectedMandateId === m.id ? 'default' : 'outline'"
        @click="emit('selectMandate', m.id)"
      >
        v{{ m.revisionNo }} · {{ MANDATE_STATUS_LABELS[m.status] }}
      </Button>
    </div>

    <template v-if="mandateDetail">
      <dl class="delivery-facts">
        <dt>当前修订</dt>
        <dd>
          v{{ mandateDetail.mandate.revisionNo }} ·
          <Badge variant="secondary">{{ MANDATE_STATUS_LABELS[mandateDetail.mandate.status] }}</Badge>
          · 宿主 {{ mandateDetail.mandate.implement.runtimeHost ?? 'dsh' }}
        </dd>
        <dt>写入白名单</dt>
        <dd><code>{{ mandateDetail.mandate.implement.writePaths.join(', ') }}</code></dd>
        <dt>已用轮次 / 活跃耗时</dt>
        <dd>
          <BudgetGuardBadge
            :rounds-used="mandateDetail.cycle.roundsUsed"
            :max-rounds="mandateDetail.mandate.budget.maxRounds"
            :active-duration-ms="mandateDetail.cycle.activeElapsedMs"
            :max-active-duration-ms="mandateDetail.mandate.budget.maxActiveDurationMs"
            :tokens-used="mandateDetail.cycle.tokensReported ?? null"
            :max-tokens="mandateDetail.mandate.budget.maxTokens ?? null"
          />
          <span class="muted ml-1.5 text-xs">
            （{{ Math.round(mandateDetail.cycle.activeElapsedMs / 1000) }}s /
            {{ Math.round(mandateDetail.mandate.budget.maxActiveDurationMs / 1000) }}s）
          </span>
        </dd>
        <dt v-if="mandateDetail.mandate.autoReview.enabled">链式只读核对</dt>
        <dd v-if="mandateDetail.mandate.autoReview.enabled">
          {{ mandateDetail.mandate.autoReviewStatus }}
          <span v-if="mandateDetail.mandate.autoReviewDetail"> · {{ mandateDetail.mandate.autoReviewDetail }}</span>
        </dd>
        <dt v-if="mandateDetail.mandate.triageSource">来源分诊条目</dt>
        <dd v-if="mandateDetail.mandate.triageSource">
          <code>{{ mandateDetail.mandate.triageSource.mrId }}</code> @
          <code>{{ mandateDetail.mandate.triageSource.headSha.slice(0, 10) }}</code>
        </dd>
      </dl>

      <div
        v-if="['paused', 'revoking_paused'].includes(mandateDetail.mandate.status)"
        role="status"
        class="notice error"
      >
        <strong v-if="mandateDetail.mandate.status === 'revoking_paused'">撤权中断待核实：</strong>
        <strong v-else>服务重启已暂停：</strong>
        <span>
          {{ mandateDetail.queueItem?.pauseReason || '请前往「后台任务 → 统一崩溃安全队列」先核实或强制结束关联进程组以确认写入通道封闭，再执行恢复排队、转人工接管或确认终结撤销。' }}
        </span>
      </div>

      <div
        v-if="['queued', 'running', 'auto_review'].includes(mandateDetail.mandate.status)"
        class="inline-actions"
      >
        <Button
          type="button"
          variant="destructive"
          size="sm"
          :disabled="busy"
          @click="emit('revokeMandate', mandateDetail.mandate)"
        >
          紧急停止并撤销 Mandate
        </Button>
      </div>

      <div v-else-if="!readOnly" class="inline-actions">
        <Button
          type="button"
          variant="outline"
          size="sm"
          :disabled="busy || distillBusy"
          @click="emit('distillMandate')"
        >
          {{ distillBusy ? '正在提炼经验…' : '提炼本次 Mandate 为项目事实候选 (/learn)' }}
        </Button>
        <Button
          v-if="distillBusy && distillRun"
          type="button"
          variant="destructive"
          size="sm"
          @click="emit('stopDistillMandate')"
        >
          停止蒸馏
        </Button>
      </div>

      <div
        v-if="mandateDetail.cycle.subTurns.some(st => st.topicHitReasons?.length || st.readOnlyToolCalls?.length) || mandateDetail.cycle.autoReviewToolCalls?.length"
        class="delivery-inset space-y-1 text-xs"
      >
        <h4>受控上下文召回与只读检索追踪</h4>
        <template v-for="st in mandateDetail.cycle.subTurns" :key="'trace-' + st.roundNo">
          <p v-if="st.topicHitReasons?.length" class="muted">
            第 {{ st.roundNo }} 轮专题命中：{{ st.topicHitReasons.join('；') }}
          </p>
          <ul v-if="st.readOnlyToolCalls?.length" class="delivery-list">
            <li v-for="(call, idx) in st.readOnlyToolCalls" :key="'tc-' + st.roundNo + '-' + idx">
              第 {{ st.roundNo }} 轮 · <code>{{ call.tool }}</code>（{{ call.scope }}）· {{ call.query || call.target || '-' }} ·
              {{ call.denied ? `已拒访：${call.reason || '403'}` : `命中 ${call.hitCount}` }}
            </li>
          </ul>
        </template>
        <ul v-if="mandateDetail.cycle.autoReviewToolCalls?.length" class="delivery-list">
          <li v-for="(call, idx) in mandateDetail.cycle.autoReviewToolCalls" :key="'ar-tc-' + idx">
            链式核对 · <code>{{ call.tool }}</code>（{{ call.scope }}）· {{ call.query || call.target || '-' }} ·
            {{ call.denied ? `已拒访：${call.reason || '403'}` : `命中 ${call.hitCount}` }}
          </li>
        </ul>
      </div>

      <BotQueuedNotesBar
        target-kind="mandate"
        :target-id="mandateDetail.mandate.id"
        :active="['queued', 'running', 'auto_review'].includes(mandateDetail.mandate.status)"
        :read-only="readOnly"
        @changed="emit('changed')"
      />

      <!-- Verifier Credentials -->
      <div v-if="mandateDetail.cycle.credentials.length">
        <h4>受控验证原生凭据</h4>
        <ul class="delivery-list">
          <li v-for="cred in mandateDetail.cycle.credentials" :key="cred.id">
            <Badge :variant="cred.status === 'passed' ? 'secondary' : 'destructive'">{{ cred.status }}</Badge>
            <span>{{ cred.verifierId }} · {{ cred.durationMs }}ms</span>
            <small>{{ dateLabel(cred.createdAt) }}</small>
            <Button type="button" variant="outline" size="sm" :disabled="busy" @click="emit('inspectCredential', cred.id)">
              查看原生输出
            </Button>
          </li>
        </ul>
      </div>

      <div v-if="credentialDetail" class="delivery-inset">
        <h4>验证凭据详情 · {{ credentialDetail.credential.verifierName }}</h4>
        <p>
          状态：{{ credentialDetail.credential.status }} · 退出码：{{ credentialDetail.credential.exitCode ?? 'null' }} ·
          副作用回滚：{{ credentialDetail.credential.sideEffect.rollbackStatus }}
        </p>
        <p class="muted">
          执行命令：<code>{{ credentialDetail.credential.argv.join(' ') }}</code>
          <template v-if="credentialDetail.credential.filterTarget"> · 筛选目标：<code>{{ credentialDetail.credential.filterTarget }}</code></template>
        </p>
        <p class="muted">
          验证后工作树摘要：<code>{{ credentialDetail.credential.worktreeDigestAfter.slice(0, 16) }}</code>
        </p>
        <ul v-if="credentialDetail.credential.sideEffect.violations.length" class="delivery-list">
          <li v-for="v in credentialDetail.credential.sideEffect.violations" :key="v.path + v.kind">
            源码副作用违规：<code>{{ v.path }}</code>（{{ v.kind }}）
          </li>
        </ul>
        <pre>{{ credentialDetail.logText || credentialDetail.credential.logExcerpt || '（无输出）' }}</pre>
      </div>

      <slot name="suspended" />
    </template>
  </div>
</template>
