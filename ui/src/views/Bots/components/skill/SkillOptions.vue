<script setup lang="ts">
import { onScopeDispose, shallowRef, watch } from 'vue'
import { Check } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import type { SkillQuestion, SkillValues } from '@yss/protocol/bot-skill-interaction'
import { roundSurface, type RoundSurface } from '../../schemas/bot-round'

const props = defineProps<{ cardId: string; conversation: string; questions: SkillQuestion[]; values: SkillValues; disabled: boolean }>()
const emit = defineEmits<{ pick: [id: string, label: string] }>()
const surface = shallowRef<RoundSurface>()
watch(() => [props.cardId, props.conversation, props.questions.map(q => q.id).join('|')], () => {
  surface.value?.dispose()
  surface.value = undefined
  try {
    const current = roundSurface(props.conversation, props.cardId, {
      plan: [], running: true, questions: props.questions.map((q, i) => ({
        id: q.id, eventId: i + 1, prompt: q.prompt, reason: q.reason ?? '',
        options: q.choices, state: 'open', answer: null,
      })),
    }, () => {})
    surface.value = current
    props.questions.forEach((q, i) => {
      current.questions.get(q.id)?.listen(event => {
        const index = Number(event.context.argument)
        if (props.disabled || current !== surface.value || event.name !== 'choose' ||
            event.sourceComponentId !== 'question_' + (i + 1) + '_choice_' + index) return
        const choice = q.choices[index]
        if (choice) emit('pick', q.id, choice.label)
      })
    })
  } catch {
    surface.value = undefined
  }
}, { immediate: true })
onScopeDispose(() => surface.value?.dispose())
function select(q: SkillQuestion, index: number) {
  if (props.disabled) return
  const control = surface.value?.questions.get(q.id)?.choices[index]
  if (control) control.activate()
  else if (q.choices[index]) emit('pick', q.id, q.choices[index].label)
}
</script>

<template>
  <div class="skill-options" :data-skill-options="surface ? 'a2ui' : 'fixed'">
    <p v-if="!surface" class="text-xs text-muted-foreground">已切换到固定选项，仍可按原题答复。</p>
    <section v-for="q in questions" :id="'skill-' + cardId + '-' + q.id" :key="q.id" tabindex="-1" class="mt-3 space-y-1.5 rounded-lg focus-visible:ring-2 focus-visible:ring-ring">
      <h4 class="text-sm font-medium"><span class="mr-2 text-xs font-semibold text-primary">{{ q.id }}</span>{{ q.prompt }}</h4>
      <div class="flex flex-wrap gap-1.5" role="group" :aria-label="q.prompt">
        <Button v-for="(opt,i) in q.choices" :key="opt.label" type="button" size="sm" variant="outline"
          class="h-auto max-w-full whitespace-normal text-left" :disabled="disabled" :aria-pressed="values[q.id] === opt.label"
          :class="values[q.id] === opt.label && 'border-primary bg-primary/10 text-primary'" @click="select(q,i)">
          <Check v-if="values[q.id] === opt.label" class="size-3" />{{ opt.label }}
          <span v-if="opt.label === q.recommend" class="text-[11px] text-primary">推荐</span>
        </Button>
      </div>
      <small v-if="q.reason" class="block text-muted-foreground">{{ q.reason }}</small>
      <details v-if="q.choices.some(o => o.impact)" class="text-xs text-muted-foreground">
        <summary class="cursor-pointer">比较选项影响</summary>
        <p v-for="o in q.choices" :key="o.label" class="mt-1">{{ o.label }}　{{ o.impact || '尚未提供影响说明' }}</p>
      </details>
      <slot :question="q" />
    </section>
  </div>
</template>

<style scoped>
.skill-options section { padding-block: .25rem; }
.skill-options section + section { border-top: 1px solid var(--border); padding-top: .85rem; }
.skill-options [aria-pressed="true"] {
  border-color: var(--primary);
  color: var(--primary);
  background: color-mix(in srgb, var(--primary) 9%, var(--background));
}
.skill-options small { font-size: .8rem; line-height: 1.55; }
@media (prefers-reduced-motion: no-preference) {
  .skill-options section { animation: reveal .16s ease-out; }
  @keyframes reveal { from { opacity: .45; transform: translateY(3px); } }
}
</style>
