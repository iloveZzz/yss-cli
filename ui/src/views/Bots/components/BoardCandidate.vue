<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import { candidatePrompt, type BoardChannel, type Work } from '@/services/acceptance-board'
import { getProjectVerifiers, type StoredVerifierSpec } from '@/services/workbench-autonomy'

const props = defineProps<{ task: Work; channel?: BoardChannel; team: string; clause: string; disabled: boolean }>()
const emit = defineEmits<{ draft: [ids: string[], text: string] }>()
const member = ref('')
const files = ref('')
const verifier = ref('')
const checks = ref<StoredVerifierSpec[]>([])
const note = ref('')
const touched = ref(false)
const project = computed(() => props.channel?.members.find(m => m.id === props.task.executor)?.project)
const peers = computed(() => props.channel?.members.filter(m => m.available && m.id !== props.task.executor && m.project === project.value) ?? [])
const available = computed(() => project.value && props.channel?.coordinator === props.task.executor)
watch([() => props.task.id, () => props.task.revision, () => props.clause, project, available], async (_, __, cleanup) => {
  checks.value = []
  member.value = verifier.value = files.value = note.value = ''
  touched.value = false
  if (!props.clause || !available.value || !project.value) return
  const ctrl = new AbortController()
  cleanup(() => ctrl.abort())
  note.value = '正在读取工程检查项…'
  try {
    const { items } = await getProjectVerifiers(project.value, ctrl.signal)
    if (ctrl.signal.aborted) return
    checks.value = items.filter(v => v.enabled)
    if (checks.value.length === 1) verifier.value = checks.value[0].id
    note.value = checks.value.length ? '' : '请先在工程设置中启用受管检查。'
  } catch {
    if (!ctrl.signal.aborted) note.value = '暂时无法读取工程检查项，请重新选择验收条件。'
  }
}, { immediate: true })
const prompt = computed(() => {
  const spec = checks.value.find(v => v.id === verifier.value)
  if (!spec || !peers.value.some(m => m.id === member.value)) return ''
  return candidatePrompt(props.team, props.task, props.clause, {
    member: member.value, verifier: spec.id, config: spec.configDigest,
    files: files.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
  })
})
</script>

<template>
  <section v-if="clause" class="candidate-form">
    <b>任务级授权 · 仅修改隔离候选</b>
    <small v-if="!available">请将任务关联到本频道协调人，再选择同工程执行助手。</small>
    <small v-else-if="!peers.length">当前工程没有可用的执行助手。</small>
    <small v-else-if="note" role="status">{{ note }}</small>
    <template v-else>
      <SingleSelect v-model="member" aria-label="隔离执行助手" placeholder="选择执行助手"
        :options="peers.map(m => ({ value: m.id, label: m.name }))" />
      <SingleSelect v-model="verifier" aria-label="受管检查" placeholder="选择受管检查"
        :options="checks.map(v => ({ value: v.id, label: v.name }))" />
      <label>允许修改的文件
        <Textarea v-model="files" rows="2" placeholder="每行一个相对路径，例如 src/query.ts" @blur="touched = true" />
      </label>
      <small v-if="touched && member && verifier && !prompt" role="alert">请填写 1 至 20 个不重复的相对文件路径，不支持通配符和上级目录。</small>
      <small>发送前附加 yss-spec-autopilot，并确认候选授权。检查失败时按剩余次数返修。写回工程需另行审批。</small>
      <Button variant="outline" :disabled="disabled || !prompt" @click="emit('draft', [task.executor, member], prompt)">准备隔离研发草稿</Button>
    </template>
  </section>
</template>

<style scoped>
.candidate-form { display: grid; gap: .5rem; padding: .5rem 0; max-width: 26rem; }
.candidate-form small { color: var(--brand-color-text-secondary); line-height: 1.5; }
.candidate-form label { display: grid; gap: .25rem; }
</style>
