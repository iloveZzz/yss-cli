<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CheckCircle2, CircleAlert, ChevronDown } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import Pick from './Pick.vue'
import Icon from './components/WorkbenchRailIcon.vue'
import { findTemplate, projects, unbound, lead, needsFrontend, type Setup } from './catalog'
import { actionable, type Proposal } from './useStudio'

const props = defineProps<{ proposal:Proposal; readOnly:boolean; missingSkill?:boolean; prepare?:(plan:Setup) => Setup }>()
const emit = defineEmits<{
  apply:[p:Proposal, acknowledged:boolean]
  revise:[p:Proposal, name:string, project:string]
  dismiss:[p:Proposal]
  open:[id:number]
}>()
const labels = { pending:'待确认', stale:'已过期', applied:'已应用', dismissed:'已放弃' }
const expanded = ref(false)
const editing = ref(false)
const ack = ref(false)
const name = ref('')
const project = ref(unbound)
const plan = computed(() => props.proposal.setup)
const preview = computed(() => props.prepare?.({ ...plan.value, name: name.value.trim() || plan.value.name }) ?? plan.value)
const taken = computed(() => name.value.trim() !== preview.value.name)
const unavailable = computed(() => props.missingSkill && needsFrontend(plan.value))
const template = computed(() => findTemplate(plan.value.template))
const reused = computed(() => plan.value.members.filter(m => m.reuse).length)
watch(() => props.proposal.status, () => { ack.value = false; editing.value = false })
watch([() => props.readOnly, unavailable], () => { ack.value = false })
function tweak() {
  name.value = props.prepare?.(plan.value).name ?? plan.value.name
  project.value = plan.value.project
  editing.value = true
}
function save() {
  const p = props.proposal
  if (props.readOnly || taken.value || !name.value.trim() || !actionable(p)) return
  emit('revise', p, name.value.trim(), project.value)
  ack.value = editing.value = false
}
</script>
<template>
  <article class="proposal" :data-proposal="proposal.id" tabindex="-1">
    <div class="row">
      <Icon :name="template.icon" />
      <div class="grow">
        <h3>创建{{ template.kind === 'channel' ? '频道' : '助手' }}「{{ plan.name }}」</h3>
        <p><template v-if="plan.members.length">新建 {{ plan.members.length - reused }} 位 · 复用 {{ reused }} 位 · </template>{{ plan.project }} · 默认只读</p>
      </div>
      <span class="tag" :class="proposal.status">{{ labels[proposal.status] }}</span>
    </div>
    <div v-if="proposal.status === 'stale'" class="hint warning" role="alert">{{ proposal.conflict || '原有配置已变化。请微调并重新核对，再确认创建。' }}</div>
    <div v-if="unavailable && actionable(proposal)" class="hint warning" role="alert">前端助手的推荐技能不可用。请在演练设置中恢复技能后再确认。</div>
    <div v-if="proposal.risk && actionable(proposal)" class="hint warning">
      <p class="row"><CircleAlert />请求涉及写入权限，创建助手不会授予编辑权。</p>
      <Label class="row"><Checkbox v-model="ack" :disabled="readOnly"/>我已核对，将另行确认写入范围</Label>
    </div>
    <div v-if="expanded || editing" class="plan-detail">
      <p>{{ plan.runtime }} · {{ template.title }}</p>
      <div v-for="m in (editing ? preview : plan).members" :key="m.role" class="row wrap">
        <strong>{{ m.name }}</strong> {{ m.reuse ? '复用' : '新建' }}
        <span v-if="m.role !== lead">{{ plan.project === unbound || m.project === unbound ? '仅本次材料' : m.project }}</span>
        <span v-if="m.role === plan.reply" class="tag">默认答复</span>
        <span v-if="m.role === plan.coordinator" class="tag">协调员</span>
      </div>
      <p v-if="plan.starter">首条草稿 · {{ plan.starter }}（不会自动发送）</p>
    </div>
    <div class="field" v-if="editing">
      <Label :for="'rename-' + proposal.id">名称</Label>
      <Input :id="'rename-' + proposal.id" v-model="name" maxlength="128" :disabled="readOnly" :aria-invalid="!name.trim() || taken"/>
      <small v-if="!name.trim() || taken" class="warning" role="alert">{{ name.trim() ? '名称已被占用，请更换名称。' : '请输入名称。' }}</small>
      <Pick v-if="!plan.members.length" v-model="project" :disabled="readOnly" label="提案关联工程" :options="projects" />
      <div class="row actions"><Button variant="ghost" @click="editing = false">取消</Button>
        <Button :disabled="readOnly || !name.trim() || taken" @click="save">保存并核对</Button></div>
    </div>
    <div v-else class="row wrap proposal-actions">
      <Button variant="ghost" :aria-expanded="expanded" @click="expanded = !expanded">{{ expanded ? '收起详情' : '查看详情' }}<ChevronDown /></Button>
      <template v-if="actionable(proposal)">
        <Button variant="ghost" :disabled="readOnly" @click="emit('dismiss', proposal)">暂不采用</Button>
        <Button variant="outline" :disabled="readOnly" @click="tweak">微调</Button>
        <Button v-if="proposal.status === 'pending'" :disabled="readOnly || unavailable || (proposal.risk && !ack)" @click="emit('apply', proposal, ack)">确认创建</Button>
      </template>
      <Button v-else-if="proposal.result" variant="outline" @click="emit('open', proposal.result)"><CheckCircle2 />查看结果</Button>
    </div>
  </article>
</template>
