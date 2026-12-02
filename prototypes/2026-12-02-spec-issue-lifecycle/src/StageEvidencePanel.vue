<script setup lang="ts">
import { computed } from 'vue'
import { Check, Clock3 } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import FeltIcon from './FeltIcon.vue'
import { stageStatusLabels, type StageEvidence } from './stageEvidence'

const props = defineProps<{ stages: StageEvidence[]; verifiedAt: string | null }>()
const selected = defineModel<string>({ required: true })
const emit = defineEmits<{ 'view-spec': [] }>()
const activeStage = computed(() => props.stages.find(stage => stage.id === selected.value))

function moveStageFocus(event: KeyboardEvent) {
  const { key, currentTarget, target } = event
  if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(key) || !(currentTarget instanceof HTMLElement) || !(target instanceof HTMLButtonElement)) return
  const buttons = Array.from(currentTarget.querySelectorAll('button'))
  const index = buttons.indexOf(target)
  if (index < 0) return
  const last = buttons.length - 1
  const destination = { Home: 0, End: last, ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1 }
  event.preventDefault()
  buttons[destination[key as keyof typeof destination]]?.focus()
}
</script>

<template>
  <section class="evidence-pane" aria-labelledby="evidence-title">
    <div class="section-header evidence-header">
      <h2 id="evidence-title">阶段证据</h2>
      <span class="read-time"><Clock3 aria-hidden="true" /> {{ verifiedAt ? verifiedAt + ' 核对' : '尚未核实' }}</span>
    </div>
    <div class="stage-grid" role="group" aria-label="生命周期阶段证据" @keydown="moveStageFocus">
      <Button
        v-for="stage in stages" :key="stage.id" type="button" variant="outline" class="stage-button"
        :aria-pressed="selected === stage.id" aria-controls="stage-evidence-detail" :data-evidence="stage.status" @click="selected = stage.id"
      >
        <Check v-if="selected === stage.id" class="stage-selection-mark" aria-hidden="true" />
        <strong>{{ stage.label }}</strong>
        <span>{{ stageStatusLabels[stage.status] }}</span>
      </Button>
    </div>
    <section v-if="activeStage" id="stage-evidence-detail" class="stage-evidence-detail" aria-labelledby="active-stage-title">
      <header class="stage-detail-heading">
        <FeltIcon :kind="activeStage.icon" :size="28" />
        <h3 id="active-stage-title">{{ activeStage.label }}</h3>
        <Badge variant="outline" class="stage-state" :data-evidence="activeStage.status">{{ stageStatusLabels[activeStage.status] }}</Badge>
      </header>
      <p>{{ activeStage.detail }}</p>
      <Button variant="link" class="evidence-source" @click="emit('view-spec')">查看采用的 Spec</Button>
    </section>
  </section>
</template>
