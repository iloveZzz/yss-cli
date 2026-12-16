<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowLeft, Check, ChevronRight, CircleAlert, Route, ShieldCheck, Star, Users } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import SingleSelect from '@/components/SingleSelect.vue'
import WorkbenchRailIcon from '@/components/WorkbenchRailIcon.vue'
import { coordinatorScenarioId } from '@yss/protocol/contracts/bot-setup-scenarios.js'
import type { SetupScenarioCatalogItem, SetupScenarioCatalogView, instantiateSetupScenario } from '@/services/workbench-bots'
import type { BotRuntime } from '@/services/workbench-bots'
import BotRuntimeFields from './BotRuntimeFields.vue'
import { botRuntimeLabel } from './bot-runtime-label'
import BotAvatar from './BotAvatar.vue'

export type ChannelSetupInput = Pick<Parameters<typeof instantiateSetupScenario>[1],
  'customName' | 'starterCaseId' | 'coordinatorRole' | 'defaultRole' | 'memberOverrides' | 'memberProjects' | 'reuseExistingMembers' | 'memberRuntimes' | 'memberPermissions' | 'riskAcknowledged'>

const props = defineProps<{
  defaultRuntime?: BotRuntime | null
  scenario: SetupScenarioCatalogItem
  templates: SetupScenarioCatalogItem[]
  catalog: SetupScenarioCatalogView
  projectId: string
  disabled: boolean
  busy: boolean
  error: string
}>()
const emit = defineEmits<{
  back: []
  coordinator: []
  select: [id: string]
  project: [id: string]
  instantiate: [mode: 'apply_now' | 'create_proposal', config: ChannelSetupInput]
  customize: [text: string]
}>()

const modes = ['新建专职', '复用已有', '成员兼任'] as const
const mode = ref<typeof modes[number]>('新建专职')
const nameInput = ref('')
const reuse = ref(true)
const starterCaseId = ref('')
const dedicatedId = ref('')
const overrides = ref<Record<string, string>>({})
const projects = ref<Record<string, string>>({})
const seats = computed(() => props.scenario.reusePlan?.members ?? [])
const defaultRole = seats.value.find(m => m.defaultMember)?.roleScenarioId ?? ''
const effectiveAnswer = ref(defaultRole)
const dualRole = ref(defaultRole)
const hostRole = computed(() => mode.value === '成员兼任' ? dualRole.value : coordinatorScenarioId)
const projectName = (id: string) => props.catalog.projects.find(p => p.id === id)?.name
const projectOptions = computed(() => props.catalog.projects.map(p => ({ label: p.name, value: p.id })))
const starter = computed(() => props.scenario.examples.find(item => item.caseId === starterCaseId.value))

// Capture identities on first display so a catalog refresh cannot silently swap an assignee.
for (const seat of seats.value) {
  overrides.value[seat.roleScenarioId] = seat.selectedAssistantId ?? (seat.status === 'reuse_ambiguous' ? '' : '__create__')
}

const activeMembers = computed(() => seats.value
  .filter(m => mode.value !== '成员兼任' || m.roleScenarioId !== coordinatorScenarioId)
  .map(m => {
    const dedicated = m.roleScenarioId === coordinatorScenarioId
    const selection = dedicated ? mode.value === '复用已有' ? dedicatedId.value : '__create__'
      : reuse.value ? overrides.value[m.roleScenarioId] ?? '' : '__create__'
    const existing = m.matchedAssistants.find(a => a.id === selection)
    const suggested = m.createName ?? props.catalog.scenarios.find(item => item.id === m.roleScenarioId)?.suggestedName ?? m.roleName
    const name = selection === '__create__' ? suggested : existing?.name ?? '待选择'
    const projectId = projects.value[m.roleScenarioId]
    const inherited = existing?.boundProjectId
    const inheritedName = inherited ? projectName(inherited) : undefined
    const scope = inherited === null || (inherited && !inheritedName) ? '助手工程不可用'
      : inheritedName ? inheritedName + ' · 助手默认' : props.projectId ? (projectName(props.projectId) ?? '不可用') + ' · 主工程' : '仅本次材料'
    return { ...m, selection, projectId, existing, dedicated, name, suggested, scope }
  }))
type Member = typeof activeMembers.value[number]
const professional = computed(() => activeMembers.value.filter(m => !m.dedicated))
const memberOptions = computed(() => professional.value.map(m => ({
  value: m.roleScenarioId, label: m.name === '待选择' ? m.roleName : m.name, description: m.duty,
})))
const coordinator = computed(() => activeMembers.value.find(m => m.roleScenarioId === hostRole.value))
const answer = computed(() => professional.value.find(m => m.roleScenarioId === effectiveAnswer.value))
const newCount = computed(() => activeMembers.value.filter(m => m.selection === '__create__').length)
const recipients = computed(() => starter.value?.recipientRoles?.map(id =>
  activeMembers.value.find(m => m.roleScenarioId === id)?.name ?? '待选择').join('、'))

function candidates(member: Member) {
  return member.matchedAssistants.map(a => ({
    label: a.name, description: [a.title || a.profile, a.id.slice(0, 8)].join(' · '), value: a.id,
    disabled: activeMembers.value.some(m => m.roleScenarioId !== member.roleScenarioId && m.selection === a.id),
  }))
}

const channelRuntimes = computed(() => props.catalog.channelRuntimes?.filter(rt => rt.receiveDelegation) ?? [])
const runtimeChoices = computed(() => Object.fromEntries(channelRuntimes.value.map(rt => [rt.host, { available: null }])))
const custom = ref<Record<string, BotRuntime>>({})
const permissions = ref<Record<string, string>>({})
const confirmed = ref(false)
const created = computed(() => activeMembers.value.filter(m => m.selection === '__create__'))
function runtimeFor(m: Member) {
  return m.selection === '__create__' ? custom.value[m.roleScenarioId] ?? props.defaultRuntime : m.existing?.runtime
}
function toggleRuntime(m: Member) {
  const id = m.roleScenarioId
  if (custom.value[id]) delete custom.value[id]
  else {
    const first = channelRuntimes.value[0]
    if (props.defaultRuntime) custom.value[id] = { ...props.defaultRuntime }
    else if (first) custom.value[id] = { host: first.host, model: null }
  }
}
function mayRequest(m: Member) {
  return !m.dedicated && m.cliProfile !== 'review' && props.scenario.id !== 'channel-review-qa'
}
function seatProblem(m: Member) {
  if (m.selection !== '__create__' && !m.existing) return '成员不可用，请重新选择。'
  const rt = runtimeFor(m)
  const support = channelRuntimes.value.find(s => s.host === rt?.host)
  if (!rt || !support) return '请选择支持频道协作的运行时。'
  if (m.roleScenarioId === hostRole.value && (!support.coordinate || !support.delegate)) return '该运行时不支持协调。'
  if (support.requiresExplicitModel && !rt.model) return '请先选择服务商和模型。'
  if (m.roleScenarioId === hostRole.value && m.existing?.canCoordinate === false) return '请启用主动委派或更换成员。'
  if (!m.dedicated && m.existing?.canReceive === false) return '该成员已关闭接收委派。'
  if (m.projectId && !projectName(m.projectId)) return '工程不可用，请重新指定。'
  return ''
}
const elevated = computed(() => created.value.filter(m => mayRequest(m) && permissions.value[m.roleScenarioId] === 'requestEdit'))
watch(() => JSON.stringify([activeMembers.value, custom.value, permissions.value, props.defaultRuntime, props.projectId, hostRole.value]), () => { confirmed.value = false })
const problem = computed(() => {
  if (!answer.value || !coordinator.value) return '请重新指定默认答复与协调员。'
  if (props.projectId && !projectName(props.projectId)) return '主工程不可用，请重新选择。'
  const used = new Set<string>()
  for (const m of activeMembers.value) {
    if (seatProblem(m)) return m.roleName + '：' + seatProblem(m)
    if (m.selection !== '__create__') {
      if (!m.selection && m.dedicated && !candidates(m).some(a => !a.disabled)) return '没有可复用的协调员，请新建专职或选择成员兼任。'
      if (!m.selection) return '请为「' + m.roleName + '」选择一位助手。'
      if (!m.existing || used.has(m.selection)) return '「' + m.roleName + '」已失效或重复，请重新选择。'
      if (m.roleScenarioId === hostRole.value && m.existing.canCoordinate === false) return '该成员没有分工权限，请更换协调员。'
      used.add(m.selection)
    }
    if ((m.projectId && !projectName(m.projectId)) || (props.projectId && !m.dedicated && !m.projectId && m.existing?.boundProjectId === null)) {
      return '「' + m.roleName + '」工程不可用，请重新指定。'
    }
  }
  if (starterCaseId.value && !starter.value) return '案例已变化，请重新选择。'
  return ''
})

function submit(action: 'apply_now' | 'create_proposal') {
  if (problem.value || props.disabled || props.busy) return
  if (action === 'apply_now' && elevated.value.length && !confirmed.value) return
  emit('instantiate', action, {
    memberRuntimes: Object.fromEntries(created.value.filter(m => custom.value[m.roleScenarioId]).map(m => [m.roleScenarioId, custom.value[m.roleScenarioId]!])),
    memberPermissions: Object.fromEntries(elevated.value.map(m => [m.roleScenarioId, 'requestEdit' as const])),
    riskAcknowledged: !!elevated.value.length && confirmed.value,
    customName: nameInput.value.trim() || undefined,
    starterCaseId: starterCaseId.value || undefined,
    coordinatorRole: hostRole.value, defaultRole: effectiveAnswer.value,
    reuseExistingMembers: reuse.value,
    memberOverrides: Object.fromEntries(activeMembers.value.map(m => [m.roleScenarioId, m.selection])),
    memberProjects: Object.fromEntries(activeMembers.value.filter(m => m.projectId).map(m => [m.roleScenarioId, m.projectId!])),
  })
}

function customize() {
  const scenario = props.scenario
  const name = nameInput.value.trim()
  const mainProject = projectName(props.projectId)
  // 频道的预设提示词描述默认配置。定制草稿和提案必须使用同一份实际分工。
  const members = activeMembers.value
  const folder = scenario.reusePlan?.folderName
  const parts = [
    `请按「${scenario.name}」模板搭建「${name || scenario.suggestedName}」${folder ? `，归入「${folder}」文件夹` : ''}。`,
    scenario.purpose || scenario.description,
    mainProject ? `主工程「${mainProject}」。` : '暂不绑定主工程。',
    `共 ${members.length} 位成员，新建助手仅只读，复用助手保留原有全局设置。请先生成提案供我确认。`,
  ]
  for (const member of members) {
    const existing = member.matchedAssistants.find(a => a.id === member.selection)
    const action = member.selection === '__create__' ? '新建'
      : existing ? `复用「${existing.name}」(ID ${existing.id})` : '有多个候选或成员已变化，请先让我选择'
    const roles = []
    if (member.roleScenarioId === effectiveAnswer.value) roles.push('默认答复')
    if (member.roleScenarioId === hostRole.value) {
      roles.push(hostRole.value === coordinatorScenarioId ? '专职只读协调员' : '兼任新事项协调员')
    }
    if (member.projectId) roles.push(`频道工程「${projectName(member.projectId) ?? member.projectId}」`)
    parts.push(`- ${member.roleName}（${[action, ...roles].join('，')}）${member.duty}`)
  }
  parts.push(scenario.instruction)
  emit('customize', parts.join('\n'))
}

</script>

<template>
  <div class="channel-setup">
    <aside class="channel-presets">
      <button type="button" class="line back" :disabled="busy" @click="emit('back')"><ArrowLeft /> 返回场景库</button>
      <h3>协作频道</h3>
      <button v-for="item in templates" :key="item.id" type="button" class="preset" :disabled="busy"
        :aria-pressed="scenario.id === item.id" @click="emit('select', item.id)">
        <WorkbenchRailIcon :name="item.icon" class="size-9 shrink-0" />
        <span><strong>{{ item.name }}</strong><small>{{ item.title }}</small></span>
        <ChevronRight />
      </button>
      <div class="line between section-title"><h3>起步案例</h3><small>可选 · 再次点击取消</small></div>
      <button v-for="item in scenario.examples" :key="item.caseId ?? item.title" type="button" class="preset sample"
        :aria-pressed="!!item.caseId && starterCaseId === item.caseId" :disabled="busy || !item.caseId"
        @click="starterCaseId = starterCaseId === item.caseId ? '' : item.caseId!">
        <span><strong>{{ item.title }}</strong><small>{{ item.expectedOutcome }}</small></span>
        <Check v-if="starterCaseId === item.caseId" />
      </button>
      <p v-if="starter" class="recipients" aria-live="polite">草稿收件人 · {{ recipients }}</p>
      <small v-else>选中后带入首条草稿，发送前仍可修改。</small>
      <button type="button" class="line standalone" :disabled="busy" @click="emit('coordinator')">
        <Route /> 单独创建频道协调员 <ChevronRight />
      </button>
    </aside>

    <section class="roster" aria-label="频道编排">
      <div class="line between wrap">
        <div class="line"><WorkbenchRailIcon :name="scenario.icon" class="size-9" />
          <div><h2>{{ scenario.name }}</h2><small>{{ scenario.reusePlan?.folderName }} · {{ scenario.purpose }}</small></div>
        </div>
      </div>
      <div class="fields">
        <label>频道名称<Input v-model="nameInput" size="sm" maxlength="128" :placeholder="scenario.suggestedName" /></label>
        <div>主工程<SingleSelect aria-label="频道主工程" :model-value="projectId" size="sm"
          :options="[{ label: '暂不绑定工程', value: '' }, ...projectOptions]" @update:model-value="emit('project', $event)" /></div>
      </div>
      <div class="roles">
        <div class="role">
          <div><strong class="line"><Star class="text-amber-500" />默认答复助手</strong><small>回答未点名的日常问题</small></div>
          <SingleSelect v-model="effectiveAnswer" aria-label="默认答复助手" :options="memberOptions" size="sm" />
        </div>
        <div class="role">
          <div><strong class="line"><Route class="accent" />频道协调员</strong><small>主持新事项，安排分工并跟进结果</small></div>
          <div class="grid min-w-0 gap-2">
            <div class="modes" role="group" aria-label="协调员模式">
              <button v-for="option in modes" :key="option" type="button" :aria-pressed="mode === option" @click="mode = option">{{ option }}</button>
            </div>
            <SingleSelect v-if="mode === '复用已有' && coordinator" v-model="dedicatedId" aria-label="复用协调员"
              placeholder="选择可协调的助手" :options="candidates(coordinator)" size="sm" />
            <SingleSelect v-if="mode === '成员兼任'" v-model="dualRole" aria-label="指定兼任成员" :options="memberOptions" size="sm" />
          </div>
        </div>
      </div>
      <div class="line between wrap">
        <h3 class="line"><Users />成员编排 ({{ activeMembers.length }})</h3>
        <label class="line cursor-pointer"><Checkbox v-model="reuse" />复用已有专业助手</label>
      </div>
      <ul class="members">
        <li v-for="m in activeMembers" :key="m.roleScenarioId" class="seat">
          <div class="line">
            <BotAvatar :avatar="m.existing?.avatar" :identity="m.existing?.id ?? m.roleScenarioId" :size="30" />
            <div class="min-w-0">
              <div class="line wrap"><strong>{{ m.name }}</strong>
                <span v-if="m.roleScenarioId === effectiveAnswer" class="mark reply">默认答复</span>
                <span v-if="m.roleScenarioId === hostRole" class="mark">{{ m.dedicated ? '专职协调' : '兼任协调' }}</span>
              </div>
              <small>{{ m.duty }}</small>
            </div>
          </div>
          <div class="source">
            <SingleSelect v-if="!m.dedicated && reuse && (m.matchedAssistants.length || m.selection !== '__create__')"
              v-model="overrides[m.roleScenarioId]" :aria-label="m.roleName + '成员来源'" placeholder="选择或新建"
              :options="[...candidates(m).map(a => ({ ...a, label: '复用 · ' + a.label })), { value: '__create__', label: '新建 · ' + m.suggested }]" />
            <span v-else>{{ m.selection === '__create__' ? '新建' : m.existing ? '复用' : '待选择' }}</span>
          </div>
          <div class="binding">
            <span v-if="m.dedicated" class="line"><ShieldCheck />只读协调</span>
            <SingleSelect v-else-if="projectOptions.length || m.projectId" v-model="projects[m.roleScenarioId]"
              :aria-label="m.roleName + '负责工程'" :options="[{ label: m.scope, value: '' }, ...projectOptions.map(p => ({ ...p, label: p.label + ' · 频道指定' }))]" />
            <span v-else>{{ m.scope }}</span>
          </div>
          <div class="seat-runtime">
            <button v-if="m.selection === '__create__'" type="button" :disabled="busy" class="accent"
              :aria-label="m.roleName + (custom[m.roleScenarioId] ? '恢复跟随' : '单独设置运行时')" @click="toggleRuntime(m)">
              {{ custom[m.roleScenarioId] ? '恢复跟随' : '单独设置' }}
            </button>
            <BotRuntimeFields v-if="m.selection === '__create__' && custom[m.roleScenarioId]"
              :model-value="custom[m.roleScenarioId]!" @update:model-value="custom[m.roleScenarioId] = $event"
              :availability="runtimeChoices" inline :disabled="busy" :host-label="m.roleName + '运行时'" :model-label="m.roleName + '模型'" />
            <small v-else class="truncate" :title="runtimeFor(m) ? botRuntimeLabel(runtimeFor(m)!) : ''">
              {{ m.existing ? '原设置' : '跟随顶部' }} · {{ runtimeFor(m) ? botRuntimeLabel(runtimeFor(m)!) : '待选择' }}
            </small>
            <SingleSelect v-if="m.selection === '__create__' && mayRequest(m)" :aria-label="m.roleName + '权限上限'"
              :model-value="permissions[m.roleScenarioId] || 'readOnly'" :disabled="busy"
              @update:model-value="permissions[m.roleScenarioId] = $event"
              :options="[{ label: '只读', value: 'readOnly' }, { label: '先询问', value: 'requestEdit' }]" />
            <small v-else>{{ !mayRequest(m) ? '本频道只读' : m.existing?.permission === 'fullAccess' ? '完全访问' : m.existing?.permission === 'requestEdit' ? '先询问' : '只读' }}</small>
          </div>
          <small v-if="seatProblem(m) || error.startsWith(m.name + '：')" class="seat-error">{{ seatProblem(m) || error }}</small>
        </li>
      </ul>
      <label v-if="elevated.length" class="line text-xs">
        <Checkbox v-model="confirmed" :disabled="busy" />我已核对 {{ elevated.map(m => m.name).join('、') }} 可申请编辑。实际写入仍需事项授权与本轮审批。
      </label>
      <small>{{ projectId ? '指定工程只对本频道生效，读写范围需另行核对。' : '未绑定前仅使用本次材料，可在原话题首次绑定。' }}
        {{ mode === '成员兼任' ? '兼任者的专业工作单独授权，不能自行批准。' : '专职协调员不执行写入或代替验收。' }}</small>
      <footer>
        <p v-if="problem || error" role="alert" class="line text-destructive"><CircleAlert />{{ problem || error }}</p>
        <small v-else aria-live="polite">新建 {{ newCount }} · 复用 {{ activeMembers.length - newCount }} · 答复 {{ answer?.name }} · 协调 {{ coordinator?.name }}{{ starter ? ' · 带入草稿，不自动发送' : '' }}</small>
        <div class="line wrap justify-end">
          <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="customize">填入定制</Button>
          <Button type="button" size="sm" variant="outline" :disabled="disabled || !!problem" @click="submit('create_proposal')">生成提案卡</Button>
          <Button type="button" size="sm" :disabled="(!!elevated.length && !confirmed) || disabled || !!problem" @click="submit('apply_now')">创建并打开<ChevronRight /></Button>
        </div>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.channel-setup {
  display: grid;
  grid-template-columns: minmax(285px, 34%) minmax(0, 1fr);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  color: var(--setup-ink);
}
.channel-presets, .roster { min-width: 0; display: flex; flex-direction: column; gap: 12px; padding: 18px; }
.channel-presets { background: var(--setup-surface-canvas); border-right: 1px solid var(--setup-border); gap: 9px; }
.roster { container-type: inline-size; padding-bottom: 0; }
.line { display: flex; align-items: center; gap: 7px; min-width: 0; }
.between { justify-content: space-between; }
.wrap { flex-wrap: wrap; }
.line > svg, .preset > svg { width: 15px; height: 15px; flex: none; }
h2, h3, strong { font-weight: 600; margin: 0; }
h2 { font-size: 16px; }
h3 { font-size: 13px; }
small { display: block; color: var(--setup-ink-muted); font-size: 11px; line-height: 1.55; }
.back, .standalone { color: var(--setup-ink-muted); align-self: flex-start; padding: 3px 0; }
.standalone { border-top: 1px solid var(--setup-border); width: 100%; padding-top: 12px; margin-top: 8px; }
button:not(:disabled) { cursor: pointer; }
.accent, .back:hover, .standalone:hover, .recipients, .preset[aria-pressed=true] > svg { color: var(--setup-accent); }
.preset, .roles, .members {
  border: 1px solid var(--setup-border);
  border-radius: 10px;
  background: var(--setup-surface-card);
}
.preset { display: flex; align-items: center; gap: 10px; padding: 12px; text-align: left; }
.preset > span:not(.rail-icon) { flex: 1; }
.channel-setup .rail-icon { --workbench-rail-icon-size: 34px; }
.channel-setup { --setup-accent: var(--desk-action, #365fd5); }
.preset strong { font-size: 13px; }
.preset small { margin-top: 3px; }
.preset:hover { border-color: var(--setup-border-strong); }
.preset[aria-pressed=true] {
  border-color: var(--setup-accent);
  background: color-mix(in srgb, var(--setup-accent) 6%, var(--setup-surface-card));
  box-shadow: inset 0 0 0 .5px var(--setup-accent);
}
.section-title { margin-top: 10px; }
.sample { padding: 10px 12px; }
.sample strong { font-size: 12px; }
.fields, .role, .seat { display: grid; gap: 12px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.fields > * { min-width: 0; display: grid; gap: 5px; grid-template-columns: minmax(0, 1fr); font-weight: 500; }
.role { align-items: center; grid-template-columns: minmax(165px, 1fr) minmax(230px, 52%); padding: 11px 14px; }
.role small { margin: 2px 0 0 22px; }
.role + .role, .seat + .seat { border-top: 1px solid var(--setup-border-soft); }
.modes { display: flex; background: var(--muted); border-radius: 7px; padding: 3px; }
.modes button { flex: 1; min-height: 26px; color: var(--setup-ink-muted); border-radius: 5px; }
.modes button[aria-pressed=true] { color: var(--setup-ink); background: var(--setup-surface-card); font-weight: 600; box-shadow: 0 1px 3px #0002; }
.members { padding: 0 12px; margin: -4px 0 0; list-style: none; }
.seat { align-items: center; padding: 10px 0; grid-template-columns: minmax(0, 1fr) minmax(102px, 22%) minmax(115px, 24%); }
.mark { padding: 1px 6px; border-radius: 4px; background: color-mix(in srgb, var(--setup-accent) 10%, transparent); color: var(--setup-accent); font-size: 10px; }
.reply { color: var(--setup-ink); background: var(--muted); }
.seat-runtime { grid-column: 1 / -1; display: grid; grid-template-columns: auto minmax(0,1fr) minmax(92px, 24%); align-items: center; gap: 8px; font-size: 11px; }
.seat-runtime > small:first-child { grid-column: span 2; }
.seat-error { grid-column: 1 / -1; color: var(--destructive); }
.source, .binding { font-size: 11px; min-width: 0; color: var(--setup-ink-muted); }
.roster :deep([role=combobox]) { width: 100%; min-width: 0; max-width: 100%; }
footer {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 9px;
  position: sticky; bottom: -12px; z-index: 2; margin: auto -18px 0;
  padding: 12px 18px; border-top: 1px solid var(--setup-border); background: var(--setup-surface-card);
}
footer > div { margin-left: auto; }
@container (max-width: 610px) {
  .seat { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
  .seat > .line { grid-column: 1 / -1; }
}
@container (max-width: 470px) {
  .fields, .role { grid-template-columns: minmax(0, 1fr); gap: 7px; }
}
@container (width < 860px) {
  .channel-setup { grid-template-columns: minmax(0, 1fr); }
  .channel-presets { border: 0; border-bottom: 1px solid var(--setup-border); }
}
</style>
