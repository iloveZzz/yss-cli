<script setup lang="ts">
import { computed, h, ref, watch } from 'vue'
import { createLibrary, defineComponent as component } from '@openuidev/vue-lang'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import OpenUiSceneHost from '@/components/openui/OpenUiSceneHost.vue'
import { applicable, type SkillInteraction, type SkillValues } from '@yss/protocol/bot-skill-interaction'
const props = defineProps<{ pack: SkillInteraction; values: SkillValues; pending: boolean }>()
const emit = defineEmits<{ locate: [id: string] }>()
const filters = { impact: '哪些条款受到影响？', acceptance: '如何验收？', pending: '还有什么没定？' }
const focus = ref<keyof typeof filters>('impact')
const subject = ref('')
const questions = computed(() => applicable(props.pack, props.values))
const selected = computed(() => questions.value.filter(q => props.values[q.id]?.trim()).length)
watch(questions, visible => { if (!visible.some(q => q.id === subject.value)) subject.value = '' })
const fallback = ref(false)
const fixed = ref(false)
const findings = computed(() => {
  const scope = new Set<string>()
  const target = questions.value.find(q => q.id === subject.value)
  if (target) {
    scope.add(target.id)
    for (const q of questions.value) if (q.when && scope.has(q.when.id)) scope.add(q.id)
    if (target.when) scope.add(target.when.id)
  }
  const rows = questions.value.flatMap(q => {
    if (target && !scope.has(q.id)) return []
    const value = props.values[q.id]
    if (focus.value === 'pending' && value) return []
    const option = q.choices.find(o => o.label === value)
    const note = focus.value === 'acceptance'
      ? option?.acceptance || (value ? '尚缺验收示例，需在成稿时补齐。' : '选定规则后核对验收。')
      : value ? [option?.previous && '原条款　' + option.previous, option?.rule, option?.impact]
        .filter(Boolean).join('\n') || '自填取舍，需复核关联条款。' : q.reason || '等待答复'
    const premise = q.when ? '前提　' + q.when.id + ' 选择「' + q.when.equals + '」' : ''
    return [{ id: q.id, title: q.prompt, value: value || '待答', ref: option?.clause, note: [premise,note].filter(Boolean).join('\n') }]
  })
  return target ? rows.sort((a,b) => Number(b.id === target.id) - Number(a.id === target.id)) : rows
})
// The model never supplies OpenUI programs. Only render locally bound, visible row indexes.
const library = createLibrary({
  root: 'Analysis',
  components: [
    component({ name: 'Analysis', description: '按本轮关注点排列的依据', props: z.object({ rows: z.array(z.unknown()) }),
      component: p => h('div', { 'data-skill-analysis': 'openui' }, (p.props.rows as unknown[]).map(it => p.renderNode(it))) }),
    component({ name: 'Finding', description: '定位原题', props: z.object({ index: z.number().int().nonnegative() }),
      component: p => {
        const item = findings.value[p.props.index]
        if (!item) return null
        return h('section', { class: 'border-b py-(--openui-gap) space-y-1 last:border-0' }, [
          h('button', { type: 'button', class: 'text-primary underline underline-offset-4 text-xs', onClick: () => emit('locate', item.id) },
            item.id + (item.ref ? ' → ' + item.ref : ' · 定位原题')),
          h('h4', { class: 'font-medium' }, item.title), h('p', item.value),
          h('p', { class: 'whitespace-pre-wrap text-muted-foreground text-xs leading-relaxed' }, item.note),
        ])
      } }),
  ],
})
const program = computed(() => ['root = Analysis([' + findings.value.map((_,i) => 'item' + i).join(', ') + '])',
  ...findings.value.map((_,i) => 'item' + i + ' = Finding(' + i + ')')].join('\n'))
</script>
<template>
  <div class="skill-analysis space-y-2">
    <div class="flex flex-wrap items-center justify-between gap-1">
      <span class="text-xs text-muted-foreground">{{ pending ? '当前试选 · 尚未提交' : '依据此版答复' }}</span>
      <Button size="sm" variant="ghost" @click="fixed = !fixed; fallback = false">{{ fixed || fallback ? '恢复动态分析' : '固定清单' }}</Button>
    </div>
    <div class="flex items-center gap-2 text-xs">
      <span>已选 {{ selected }} / {{ questions.length }}</span>
      <progress :value="selected" :max="Math.max(1,questions.length)" aria-label="当前选择进度" class="h-1.5 flex-1" />
    </div>
    <select v-model="subject" aria-label="关注问题" class="w-full rounded-md border bg-background p-2 text-sm">
      <option value="">全部问题</option>
      <option v-for="q in questions" :key="q.id" :value="q.id">{{ q.id }} · {{ q.prompt }}</option>
    </select>
    <select v-model="focus" aria-label="关注内容" class="w-full rounded-md border bg-background p-2 text-sm">
      <option v-for="(name,key) in filters" :key="key" :value="key">{{ name }}</option>
    </select>
    <p v-if="fallback" role="status" class="text-xs">动态分析暂不可用，已保留原题和试选。</p>
    <p v-if="!findings.length" class="py-3 text-sm">本组没有缺项，答复状态以原题回执为准。</p>
    <OpenUiSceneHost v-else-if="!fallback && !fixed" :key="program" :library="library" :program="program"
      :streaming="false" action-name="none" @failure="fallback = true" />
    <template v-else>
      <section v-for="row in findings" :key="row.id" class="space-y-1 border-b py-3">
        <button type="button" class="text-primary underline" @click="emit('locate',row.id)">{{ row.id }} {{ row.ref }}</button>
        <h4>{{ row.title }}</h4>
        <p>{{ row.value }}</p>
        <p class="whitespace-pre-wrap text-muted-foreground">{{ row.note }}</p>
      </section>
    </template>
  </div>
</template>

<style scoped>
.skill-analysis {
  --yss-color-primary-control: var(--workbench-action);
  --yss-colors-border: var(--workbench-border);
  --text-xs: 12px;
  color: var(--workbench-text);
}
.skill-analysis progress {
  min-width: 0;
  border-radius: 4px;
  overflow: hidden;
  accent-color: var(--workbench-action);
}
.skill-analysis progress::-webkit-progress-bar { background: var(--workbench-border); }
.skill-analysis progress::-webkit-progress-value { background: var(--workbench-action); }
</style>
