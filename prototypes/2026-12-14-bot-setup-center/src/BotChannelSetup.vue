<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { Check, ChevronRight, Route, ShieldCheck, Star, Users } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import Pick from './Pick.vue'
import Icon from './components/WorkbenchRailIcon.vue'
import { channels, findTemplate, lead, memberProject, projects, unbound, uniqueName, type Bot, type Setup, type Member } from './catalog'

const props = defineProps<{ bots:Bot[]; channelNames:string[]; runtime:string; blocked:boolean; missing:boolean; readOnly:boolean }>()
const project = defineModel<string>('project', { required:true })
const channelId = defineModel<string>('channelId', { required:true })
const emit = defineEmits<{ coordinator:[]; submit:[action:'apply'|'proposal'|'draft', setup:Setup] }>()
const modes = ['新建专职','复用已有','成员兼任']
const forms = reactive(Object.fromEntries(channels.map(t => [t.id, {
  name:t.name, mode:modes[0], reply:t.defaultMemberScenarioId!, dual:t.defaultMemberScenarioId!, dedicated:'',
  reuse:true, starter:'', assignments:Object.fromEntries(t.members!.map(({scenarioId}) =>
    [scenarioId, props.bots.find(b => b.role === scenarioId)?.id ?? 'new'])),
  scopes:{} as Record<string,string>,
}])))
const form = computed(() => forms[channelId.value])
const channel = computed(() => findTemplate(channelId.value))
const channelName = computed(() => uniqueName(form.value.name.trim(), props.channelNames))
const coordinator = computed(() => form.value.mode === modes[2] ? form.value.dual : lead)
const inherited = '自动匹配'
const members = computed<Member[]>(() => channel.value.members!
  .filter(m => m.scenarioId !== lead || coordinator.value === lead)
  .map(({scenarioId:role}) => {
    const f = form.value
    const assistantId = role === lead ? (f.mode === modes[1] ? f.dedicated : 'new') : f.reuse ? f.assignments[role] : 'new'
    const bot = props.bots.find(b => b.id === assistantId && b.role === role)
    const override = f.scopes[role] === inherited ? undefined : f.scopes[role]
    return {
      role, reuse:assistantId !== 'new', id:bot?.id ?? '',
      name:bot?.name ?? (assistantId === 'new' ? uniqueName(findTemplate(role).name,props.bots.map(b => b.name)) : '待选择'),
      override, project:role === lead ? unbound : memberProject(project.value, bot, override),
    }
  }))
const people = computed(() => members.value.filter(m => m.role !== lead).map(m => ({value:m.role, label:m.name})))
const issue = computed(() => {
  if (!form.value.name.trim()) return '请输入频道名称。'
  if (members.value.some(m => m.reuse && !m.id)) return '请选择一位可复用的协调员。'
  if (props.missing && members.value.some(m => m.role === 'frontend-engineer' && !m.reuse)) return '前端助手的推荐技能不可用。'
  return ''
})
const newCount = computed(() => members.value.filter(m => !m.reuse).length)
function candidates(role:string) {
  return props.bots.filter(b => b.role === role).map(b => ({value:b.id, label:role === lead ? b.name : '复用 · ' + b.name}))
}
function submit(action:'apply'|'proposal'|'draft') {
  if (props.readOnly || issue.value || (props.blocked && action !== 'draft')) return
  emit('submit', action, {
    template:channel.value.id, name:channelName.value, project:project.value, members:members.value,
    reply:form.value.reply, coordinator:coordinator.value, starter:form.value.starter, runtime:props.runtime,
  })
}
const roster = ref<HTMLElement>()
function select(id:string) {
  channelId.value = id
  if (roster.value && roster.value.offsetTop > (roster.value.previousElementSibling as HTMLElement).offsetTop + 20) {
    roster.value.scrollIntoView({ block:'start' })
  }
}
</script>
<template>
  <main class="page">
    <div class="channel-setup">
      <aside class="presets">
        <h2>频道模板</h2>
        <Button v-for="t in channels" :key="t.id" class="sample" variant="outline" :aria-pressed="channelId === t.id" @click="select(t.id)">
          <Icon :name="t.icon" />
          <span><strong>{{ t.name }}</strong><small>{{ t.members!.length - (forms[t.id].mode === modes[2] ? 1 : 0) }} 人 · {{ forms[t.id].mode === modes[2] ? '成员兼任' : '含协调员' }}</small></span><ChevronRight />
        </Button>
        <div class="row spread sample-head"><h3>起步案例</h3><small>可选</small></div>
        <Button :disabled="readOnly" v-for="ex in channel.examples" :key="ex.title" class="sample" variant="outline" :aria-pressed="form.starter === ex.title"
          @click="form.starter = form.starter === ex.title ? '' : ex.title">
          <span><strong>{{ ex.title }}</strong><small>{{ ex.expectedOutcome }}</small></span>
          <Check v-if="form.starter === ex.title" />
        </Button>
        <small class="note">{{ form.starter ? '将带入首条草稿，再次点击可取消。' : '案例只填入草稿，不会自动发送。' }}</small>
        <Button class="standalone" variant="ghost" @click="emit('coordinator')"><Route />单独创建协调员<ChevronRight /></Button>
      </aside>
      <section class="roster" ref="roster">
        <div class="row">
          <Icon :name="channel.icon"/>
          <div><h2>{{ channel.name }}</h2><p>{{ channel.title }}</p></div>
        </div>
        <div class="pair">
          <div class="field"><Label for="channel-name">频道名称</Label><Input :disabled="readOnly" id="channel-name" v-model="form.name" maxlength="128" />
            <small v-if="channelName !== form.name.trim()" class="warning" role="status">同名频道已存在，将创建「{{ channelName }}」。</small>
          </div>
          <div class="field"><Label>主工程</Label><Pick :disabled="readOnly" label="主工程" v-model="project" :options="projects" /></div>
        </div>
        <div class="roles">
          <div class="choice">
            <div><b class="row"><Star class="star" />默认答复助手</b><small>回答未点名的日常问题</small></div>
            <Pick :disabled="readOnly" label="默认答复助手" v-model="form.reply" :options="people" />
          </div>
          <div class="choice">
            <div><b class="row"><Route />频道协调员</b><small>安排分工、跟进依赖与汇报</small></div>
            <div class="field">
              <div class="modes" role="group" aria-label="协调员模式">
                <Button :disabled="readOnly" v-for="mode in modes" :key="mode" variant="ghost" :aria-pressed="form.mode === mode" @click="form.mode = mode">{{ mode }}</Button>
              </div>
              <Pick :disabled="readOnly" v-if="form.mode === modes[1]" v-model="form.dedicated" label="复用协调员" placeholder="选择可协调的助手" :options="candidates(lead)"/>
              <Pick :disabled="readOnly" v-if="form.mode === modes[2]" v-model="form.dual" label="兼任协调员" :options="people"/>
            </div>
          </div>
        </div>
        <div class="row spread wrap"><h3 class="row"><Users />成员编排（{{ members.length }}）</h3>
          <Label class="row"><Checkbox :disabled="readOnly" v-model="form.reuse"/>复用已有专业助手</Label>
        </div>
        <ul class="seats">
          <li v-for="m in members" :key="m.role">
            <div class="row">
              <Icon :name="findTemplate(m.role).icon" />
              <div>
                <div class="row wrap"><strong>{{ m.name }}</strong><span class="tag" v-if="m.role === form.reply">默认答复</span>
                  <span class="tag" v-if="m.role === coordinator">{{ m.role === lead ? '专职协调' : '兼任协调' }}</span>
                </div>
                <small>{{ findTemplate(m.role).title }}</small>
              </div>
            </div>
            <Pick :disabled="readOnly" v-if="m.role !== lead && form.reuse && candidates(m.role).length" :label="findTemplate(m.role).name + '来源'"
              v-model="form.assignments[m.role]" :options="[...candidates(m.role), {value:'new', label:'新建助手'}]"/>
            <span v-else>{{ m.reuse ? '复用' : '新建' }}</span>
            <span class="row read-only" v-if="m.role === lead"><ShieldCheck />只读协调</span>
            <span v-else-if="project === unbound" class="scope-note">仅本次材料<small v-if="m.override">已保留指定工程，绑定后核对</small></span>
            <Pick :disabled="readOnly" v-else :label="findTemplate(m.role).name + '负责工程'" :model-value="form.scopes[m.role] ?? inherited"
              @update:model-value="v => form.scopes[m.role] = v"
              :options="[{value:inherited, label:form.scopes[m.role] && form.scopes[m.role] !== inherited ? inherited : m.project === unbound ? '仅本次材料' : m.project + ' · 默认'}, ...projects.slice(1)]" />
          </li>
        </ul>
        <small>{{ project === unbound ? '绑定主工程前仅使用本次材料，不继承成员工程。' : '成员工程仅对本频道生效。' }}{{ coordinator === lead ? '专职协调员只读，不代替独立验收。' : '兼任者的专业任务需单独授权，不能自行批准。' }}</small>
        <footer class="row spread wrap">
          <span v-if="issue" class="warning" role="alert">{{ issue }}</span>
          <span v-else>新建 {{ newCount }} 位 · 复用 {{ members.length - newCount }} 位{{ form.starter ? ' · 含首条草稿' : '' }}</span>
          <div class="row actions">
            <Button variant="ghost" :disabled="readOnly || !!issue" @click="submit('draft')">填入定制</Button>
            <Button variant="outline" :disabled="blocked || !!issue" @click="submit('proposal')">生成提案</Button>
            <Button :disabled="blocked || !!issue" @click="submit('apply')">创建频道</Button>
          </div>
        </footer>
      </section>
    </div>
  </main>
</template>
