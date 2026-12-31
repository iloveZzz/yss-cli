<script setup lang="ts">
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { BoardAction, Work } from '@/services/acceptance-board'

const props = defineProps<{
  task: Work
  options: string[]
  recheck?: number
  blocked?: number
  available?: number
  hasDraft: boolean
}>()
const emit = defineEmits<{ submit: [action: BoardAction]; discard: [] }>()
const target = defineModel<string>('target', { required: true })
const reason = defineModel<string>('reason', { required: true })
const labels: Record<string,string> = {
  进行中: '继续处理', 等待中: '等待中', 待确认: '待确认', 成功: '完成任务', 未达成: '未达成', 取消: '取消任务',
}
const final = computed(() => ['成功','未达成','取消'].includes(target.value))
const selected = computed(() => props.options.includes(target.value))
const label = computed(() => !selected.value ? '选择新状态' : final.value ? '确认' + (target.value === '未达成' ? '未达成' : labels[target.value]) :
  '转为' + target.value)
const suggestion = computed(() => {
  if (target.value === '进行中') return props.task.stage === '待开始' ? '开始处理任务' : '继续处理任务'
  if (target.value === '等待中' && props.recheck) return '等待当前版本的 ' + props.recheck + ' 条复验结果'
  if (target.value === '等待中' && props.blocked) return '等待恢复工程文件访问'
  if (target.value === '成功' && !props.task.shared && !props.task.needsAcceptance &&
      (props.task.personal || props.task.responsibility === '本人处理') && !props.task.attempts.length)
    return props.available ? '本人完成任务，转到实测核对' : '本人确认完成任务'
  return ''
})
const prompt = computed(() => {
  if (target.value === '等待中') return '等待原因'
  if (target.value === '成功') return '完成说明'
  if (target.value === '待确认') return '需要确认的内容'
  if (final.value) return '结束原因'
  return '下一步'
})
const note = useTemplateRef('note')
const id = useId()
const attempted = ref(false)
watch(target, () => { attempted.value = false })
const detail = computed(() => reason.value.trim() || suggestion.value)
function submit() {
  const next = target.value
  if (!selected.value || next === props.task.stage) return
  attempted.value = true
  if (!detail.value) {
    void nextTick(() => note.value?.focus())
    return
  }
  if (next === '进行中' || next === '等待中' || next === '待确认')
    emit('submit',{kind:'stage', stage:next, reason:detail.value})
  else if (next === '成功' || next === '取消' || next === '未达成')
    emit('submit',{kind:'stage', stage:'已结束', result:next, reason:detail.value})
}
</script>

<template>
  <div class="stage-editor">
    <fieldset>
      <legend>从「{{ task.stage }}」改为</legend>
      <div class="stage-options">
        <label v-for="stage in options" :key="stage">
          <input v-model="target" type="radio" :name="'stage-'+task.id" :value="stage" />
          <span>{{ stage==='进行中' && task.stage==='待开始' ? '开始处理' : labels[stage] }}</span>
        </label>
      </div>
    </fieldset>
    <p v-if="target === '成功' && task.scope && !task.personal" class="consequence">
      仅结束任务，验收通过数不会自动增加。<template v-if="available">{{ available }} 条实测可在结束后核对。</template><template v-if="recheck">{{ recheck }} 条仍需复验。</template><template v-if="blocked">{{ blocked }} 条暂时无法核实。</template>
    </p>
    <p v-else-if="final" class="consequence">任务将结束，原因会保留在工作记录中。</p>
    <p v-else-if="task.stage==='等待中' && !options.includes('成功')">先恢复处理，完成后再结束任务。</p>
    <p v-else-if="recheck || blocked" class="consequence">
      <template v-if="recheck">{{ recheck }} 条仍需复验。</template><template v-if="blocked">{{ blocked }} 条暂时无法核实。</template>更改任务状态会保留原有实测。
    </p>
    <template v-if="selected || reason">
      <label class="stage-note">
        <span>{{ prompt }} · {{ suggestion ? '选填' : '必填' }}</span>
        <Textarea ref="note" v-model="reason" :required="!suggestion" rows="2" :aria-label="prompt"
          :aria-invalid="attempted && !detail" :aria-describedby="!detail || (suggestion && !reason.trim()) ? id : undefined"
          :placeholder="suggestion || '请填写' + prompt" />
      </label>
      <small v-if="selected && !detail" :id="id" :role="attempted ? 'alert' : undefined">请填写{{ prompt }}。</small>
      <small v-else-if="selected && suggestion && !reason.trim()" :id="id">留空将记录“{{ suggestion }}”。</small>
    </template>
    <div class="stage-buttons">
      <Button v-if="selected" type="button" size="sm" @click="submit">{{ label }}</Button>
      <Button variant="ghost" size="sm" @click="emit('discard')">{{ hasDraft ? '放弃草稿' : '取消' }}</Button>
      <small v-if="hasDraft">说明已暂存，尚未提交。</small>
    </div>
  </div>
</template>

<style scoped>
.stage-editor { display:grid; gap:10px; padding:12px; border:1px solid var(--acb-line); border-radius:9px; font-size:13px; line-height:1.55; }
.stage-editor > fieldset { padding:0; display:block; min-width:0; }
legend { font-weight:500; margin-block-end:6px; }
.stage-options, .stage-buttons { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
.stage-options label { position:relative; cursor:pointer; }
.stage-options label span { display:inline-flex; align-items:center; min-height:32px; border:1px solid var(--acb-line); border-radius:6px; padding:4px 10px; }
.stage-options input { position:absolute; opacity:0; width:100%; height:100%; inset:0; cursor:pointer; }
.stage-options label:hover span, .stage-options input:checked + span {
  color:var(--acb-accent); border-color:var(--acb-accent);
  background:color-mix(in srgb, var(--acb-accent) 7%, var(--acb-paper));
}
.stage-options input:focus-visible + span { outline:2px solid var(--acb-accent); outline-offset:2px; }
.stage-note { display:grid; gap:4px; font-size:12px; color:var(--acb-muted); }
.stage-note :deep(textarea) { min-height:64px; font-size:13px; color:var(--acb-ink); }
[role=alert] { color:var(--destructive); }
.consequence { color:var(--workbench-warning); }
@media (width < 720px), (pointer: coarse) {
  .stage-options label span, .stage-buttons :deep(button) { min-height:44px; }
}
</style>
