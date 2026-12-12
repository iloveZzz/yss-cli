<script setup lang="ts">
import { computed } from 'vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { row, str, stateText } from '@/stores/mobile-data'
import Panel from '@/ui/Panel.vue'
import Control from '@/ui/Control.vue'
const hub = useMobileHubStore(),
  service = hub.mandates,
  d = service.state
const budget = computed(() => row(d.draft.id ? d.draft.recommendedBudget : d.mandate.budget))
const h = computed(() => hub.hosts[d.target?.host ?? ''])
const question = computed(() => row(d.cycle.pendingQuestion))
</script>
<template>
  <Panel v-if="h" :title="d.target?.kind === 'draft' ? '核对授权草稿' : '处理挂起事项'" @close="service.close">
    <div class="row">
      <strong>{{ hub.hostDisplayLabel(h.profile.hostId) }}</strong
      ><Control variant="outline" :disabled="d.busy" @click="service.refresh">刷新</Control>
    </div>
    <p role="alert" v-if="d.error">{{ d.error }}</p>
    <p role="status" v-if="d.notice">{{ d.notice }}</p>
    <fieldset class="stack" :disabled="d.busy || !d.verified">
      <template v-if="d.draft.id">
        <strong>{{ d.draft.goalSummary }}</strong><small
          >{{ d.draft.projectId }} · {{ d.draft.specId }} · 修订 {{ d.draft.revision }}</small
        >
        <p>写入范围</p>
        <code v-for="path in d.draft.suggestedAllowedPaths as string[]" :key="path">{{ path }}</code>
        <p>最多 {{ budget.maxRounds }} 轮 · {{ budget.maxActiveDurationMinutes }} 分钟</p>
        <template v-if="d.draft.status === 'pendingReview'">
          <p v-if="!d.draft.deliveryId || d.draft.draftAction === 'new_delivery'">请先在工作台关联有效交付。</p>
          <template v-else>
            <small>交付 {{ d.draft.deliveryId }}</small>
            <strong>必跑验证项</strong>
            <p v-if="!d.choices.length">请先在工作台配置受控验证项。</p>
            <label v-for="v in d.choices" :key="str(v.id)" class="check"
              ><input type="checkbox" v-model="d.selected" :value="v.id" /><span
                >{{ v.name }}<small v-if="Array.isArray(v.command)">{{ v.command.join(' ') }}</small></span
              ></label
            >
            <Control
              :disabled="!d.selected.length || !h.profile.highPrivilege || !d.verified"
              @click="service.submit"
              >单独核验并签发 · L3</Control
            >
          </template></template
        >
        <small v-else>{{ stateText(d.draft.status) }} · {{ d.draft.convertedMandateId }}</small>
      </template>
      <template v-else-if="d.mandate.id">
        <strong>{{ d.mandate.specId }} · {{ d.mandate.specVersion }}</strong>
        <small
          >{{ row(d.mandate.implement).projectId }} · {{ row(d.mandate.implement).assistantName }} · 最多
          {{ budget.maxRounds }} 轮</small
        >
        <code v-for="path in row(d.mandate.implement).writePaths as string[]" :key="path">{{ path }}</code>
        <p>{{ d.cycle.suspendedMessage || stateText(d.mandate.status) }}</p>
        <template v-if="d.mandate.status === 'suspended'">
          <p v-if="d.cycle.externalModificationDetected">工作区发生外部改动，请在工作台核对。</p>
          <template v-else-if="d.cycle.suspendedCategory === 'business_question' && question.prompt">
            <label class="field">{{ question.prompt }}<textarea rows="3" v-model="d.answer" /></label>
            <Control :disabled="!d.answer.trim() || !d.verified" @click="service.submit"
              >答复并恢复 · L2</Control
            >
          </template>
          <template v-else-if="d.cycle.suspendedCategory === 'budget_exhausted'">
            <label class="field"
              >增加轮数<input type="number" v-model.number="d.rounds" min="1" max="24"
            /></label>
            <Control
              :disabled="
                !Number.isInteger(d.rounds) ||
                d.rounds < 1 ||
                d.rounds > 24 ||
                !h.profile.highPrivilege ||
                !d.verified
              "
              @click="service.submit"
              >核验增加 {{ d.rounds || 0 }} 轮并恢复 · L3</Control
            >
          </template>
          <p v-else>请在工作台处理本次挂起。</p></template
        >
      </template>
    </fieldset>
  </Panel>
</template>
<style scoped>
fieldset {
  min-width: 0;
  padding: 0;
  margin: 0;
  border: 0;
}
small,
code {
  overflow-wrap: anywhere;
  display: block;
}
</style>
