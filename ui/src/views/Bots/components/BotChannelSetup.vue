<script setup lang="ts">
import { useCreationProjects, type CreationProjects } from '../hooks/useCreationProjects'
import CreationProjectStatus from './CreationProjectStatus.vue'
import type { PreparationConfig, ProjectPreparation } from '@/services/workbench-bots'
import { rndScenario } from './preparation-project'
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { PlusCircle, ArrowLeft, Check, ChevronDown, ChevronRight, CircleAlert, Route, ShieldCheck, SlidersHorizontal, Star, Users } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import SingleSelect from '@/components/SingleSelect.vue'
import WorkbenchRailIcon from '@/components/WorkbenchRailIcon.vue'
import { channelFolderName, coordinatorScenarioId } from '@yss/protocol/contracts/bot-setup-scenarios.js'
import type { SetupScenarioCatalogItem, SetupScenarioCatalogView, instantiateSetupScenario } from '@/services/workbench-bots'
import { errorMessage } from '@/services/workbench'
import { previewChannelSkills, type ChannelSkillsPreview, botPermissionLabels, type BotPermission, type BotRuntime } from '@/services/workbench-bots'
import BotRuntimeFields from './BotRuntimeFields.vue'
import { botRuntimeLabel } from './bot-runtime-label'
import BotAvatar from './BotAvatar.vue'

export type ChannelSetupInput = Pick<Parameters<typeof instantiateSetupScenario>[1],
  'unassignedRoles' | 'skillPreviewDigest' | 'prototypePreview' | 'customName' | 'starterCaseId' | 'coordinatorRole' | 'defaultRole' | 'memberOverrides' | 'memberProjects' | 'reuseExistingMembers' | 'memberRuntimes' | 'memberPermissions' | 'channelAccess' | 'riskAcknowledged' | 'expectedChannel'>

const props = defineProps<{
  defaultRuntime?: BotRuntime | null
  scenario: SetupScenarioCatalogItem
  templates: SetupScenarioCatalogItem[]
  catalog: SetupScenarioCatalogView
  projectId: string
  preparation?: ProjectPreparation
  canPrepare: boolean
  disabled: boolean
  busy: boolean
  error: string
}>()
const emit = defineEmits<{
  back: []
  coordinator: []
  select: [id: string]
  project: [id: string]
  prepare: [config: PreparationConfig]
  reassign: []
  instantiate: [config: ChannelSetupInput, check: CreationProjects]
}>()

const modes = ['新建专职', '复用已有', '成员兼任'] as const
const mode = ref<typeof modes[number]>(props.scenario.id === rndScenario ? '成员兼任' : '新建专职')
const presetsExpanded = ref(false)
const showAssignments = ref(props.scenario.id !== rndScenario)
const nameInput = ref('')
const suggestedChannelName = computed(() => props.preparation?.input.name
  ? props.preparation.input.name + ' · 研发协作' : props.scenario.suggestedName)
const channelName = computed(() => nameInput.value.trim() || suggestedChannelName.value)
const folderName = computed(() => channelFolderName(channelName.value, props.catalog.folderNames ?? []))
const starterCaseId = ref('')
const dedicatedId = ref('')
const overrides = ref<Record<string, string>>({})
const projects = ref<Record<string, string>>({})
const seats = computed(() => props.scenario.reusePlan?.members ?? [])
const unassignedValue = '__unassigned__'
const rnd = computed(() => props.scenario.id === rndScenario)
// A restored preparation can still carry a dedicated seat. Keep it until the user opts out.
const availableModes = computed(() => !rnd.value || mode.value === '新建专职'
  ? modes : modes.filter(option => option !== '新建专职'))
function setProject(role: string, value: string) {
  if ((projects.value[role] ?? '') === value) return
  projects.value[role] = value
  emit('reassign')
}
const defaultRole = seats.value.find(m => m.defaultMember)?.roleScenarioId ?? ''
if (rnd.value) {
  for (const seat of seats.value) {
    if (seat.roleScenarioId === coordinatorScenarioId) continue
    if (seat.selectedAssistantId) overrides.value[seat.roleScenarioId] = seat.selectedAssistantId
    else if (seat.matchedAssistants.length > 1) overrides.value[seat.roleScenarioId] = ''
  }
}
const effectiveAnswer = ref(defaultRole)
const dualRole = ref(seats.value.find(seat => seat.roleScenarioId !== coordinatorScenarioId &&
  seat.matchedAssistants.find(a => a.id === overrides.value[seat.roleScenarioId])?.canCoordinate === true)?.roleScenarioId ?? defaultRole)
const hostRole = computed(() => mode.value === '成员兼任' ? dualRole.value : coordinatorScenarioId)
const projectName = (id: string) => props.catalog.projects.find(p => p.id === id)?.name
const projectOptions = computed(() => props.catalog.projects.map(p => ({ label: p.name, value: p.id, description: p.rootPath })))
const starter = computed(() => props.scenario.examples.find(item => item.caseId === starterCaseId.value))

const custom = ref<Record<string, BotRuntime>>({})
const channelAccess = ref<BotPermission>('fullAccess')
const permissions = ref<Record<string, BotPermission>>({})
const permissionOptions = [
  { label: '完全访问', value: 'fullAccess' }, { label: '先询问', value: 'requestEdit' }, { label: '仅工作区', value: 'readOnly' },
]
function runtimeLabel(rt?: BotRuntime | null) {
  return rt ? [botRuntimeLabel(rt), rt.thinkingLevel].filter(Boolean).join(' · ') : '待选择'
}
function runtimeKey(rt?: BotRuntime | null) {
  return JSON.stringify([rt?.host, rt?.model?.provider, rt?.model?.id, rt?.thinkingLevel])
}

// Resolve once for the member row, project check, confirmation, prompt and submission.
const activeMembers = computed(() => seats.value
  .filter(m => mode.value !== '成员兼任' || m.roleScenarioId !== coordinatorScenarioId)
  .map(m => {
    const role = m.roleScenarioId
    const dedicated = role === coordinatorScenarioId
    const selection = dedicated ? mode.value === '复用已有' ? dedicatedId.value : '__create__'
      : overrides.value[role] ?? '__create__'
    const creating = selection === '__create__'
    const existing = m.matchedAssistants.find(a => a.id === selection)
    const suggested = m.createName ?? props.catalog.scenarios.find(item => item.id === role)?.suggestedName ?? m.roleName
    const name = creating ? suggested : existing?.name ?? '待选择'
    const unassigned = projects.value[role] === unassignedValue
    const projectId = props.projectId && !dedicated && !unassigned ? projects.value[role] : undefined
    const target = unassigned ? '' : projectId || props.projectId
    const scope = props.projectId ? (projectName(props.projectId) ?? '不可用') + ' · 跟随主工程' : '仅本次材料'
    const binding = unassigned ? '工程未分配' : projectId ? (projectName(projectId) ?? '不可用') + ' · 单独指定' : scope
    const runtime = creating ? custom.value[role] ?? props.defaultRuntime : existing?.runtime
    const source = !creating ? '沿用原设置' : custom.value[role] ? '单独设置' : '跟随顶部'
    const runtimeDiffers = !!existing && runtimeKey(runtime) !== runtimeKey(props.defaultRuntime)
    const permission: BotPermission = creating
      ? permissions.value[role] ?? 'fullAccess' : existing?.permission ?? 'readOnly'
    const access = botPermissionLabels[permission]
    return { ...m, selection, projectId, unassigned, existing, dedicated, name, suggested, scope, target, binding, creating,
      runtime, source, runtimeDiffers, permission, access }
  }))
type Member = typeof activeMembers.value[number]
const professional = computed(() => activeMembers.value.filter(m => !m.dedicated))
const memberOptions = computed(() => professional.value.map(m => ({
  value: m.roleScenarioId, label: m.name === '待选择' ? m.roleName : m.name, description: m.duty,
})))
const coordinatorOptions = computed(() => memberOptions.value.map(option => ({
  ...option, disabled: professional.value.some(m => m.roleScenarioId === option.value && m.unassigned),
})))
function bindingOptions(member: Member) {
  return [
    { label: member.scope, value: '' },
    ...(rnd.value && ['backend', 'frontend'].includes(member.cliProfile)
      ? [{ label: '工程未分配', value: unassignedValue }] : []),
    ...projectOptions.value.map(p => ({ ...p, label: p.label + ' · 单独指定' })),
  ]
}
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
const confirmed = ref(false)
const created = computed(() => activeMembers.value.filter(m => m.creating))
const fullCount = computed(() => activeMembers.value.filter(m => m.permission === 'fullAccess').length)
const differentCount = computed(() => activeMembers.value.filter(m => m.runtimeDiffers ||
  m.creating && runtimeKey(m.runtime) !== runtimeKey(props.defaultRuntime)).length)
function createFollowing(m: Member) {
  if (m.dedicated) mode.value = '新建专职'
  else overrides.value[m.roleScenarioId] = '__create__'
  delete custom.value[m.roleScenarioId]
}
async function toggleRuntime(m: Member, event: MouseEvent) {
  const seat = (event.currentTarget as HTMLElement).closest('.seat')
  const id = m.roleScenarioId
  if (custom.value[id]) delete custom.value[id]
  else {
    const first = channelRuntimes.value[0]
    if (props.defaultRuntime) custom.value[id] = { ...props.defaultRuntime }
    else if (first) custom.value[id] = { host: first.host, model: null }
  }
  await nextTick()
  const selector = custom.value[id] ? '.seat-runtime [role="combobox"]' : '.seat-access .accent'
  seat?.querySelector<HTMLElement>(selector)?.focus()
}
function seatProblem(m: Member) {
  if (!m.selection) {
    if (m.dedicated && !candidates(m).some(a => !a.disabled)) return '没有可复用的协调员，请选择成员兼任。'
    return '请为「' + m.roleName + '」选择一位助手。'
  }
  if (m.selection !== '__create__' && !m.existing) return '成员不可用，请重新选择。'
  if (m.unassigned && m.roleScenarioId === hostRole.value) return '未分配工程的成员不能兼任协调员，请更换协调员。'
  const rt = m.runtime
  const support = channelRuntimes.value.find(s => s.host === rt?.host)
  if (!rt || !support) return '请选择支持频道协作的运行时。'
  if (m.roleScenarioId === hostRole.value && (!support.coordinate || !support.delegate)) return '该运行时不支持协调。'
  if (support.requiresExplicitModel && !rt.model) return '请先选择服务商和模型。'
  if (m.roleScenarioId === hostRole.value && m.existing?.canCoordinate === false) return '请启用主动委派或更换成员。'
  if (!m.dedicated && m.existing?.canReceive === false) return '该成员已关闭接收委派。'
  if (m.projectId && !projectName(m.projectId)) return '工程不可用，请重新指定。'
  return ''
}
const skillPreview = shallowRef<ChannelSkillsPreview>()
const previewError = ref('')
const refreshSkills = ref(0)
const prototypePreview = ref(false)
watch(() => props.preparation, prepared => {
  if (!prepared || !rnd.value) return
  const draft = prepared.proposal
  if (draft) {
    const host = draft.coordinatorRole ?? (draft.memberOverrides?.[coordinatorScenarioId] ? coordinatorScenarioId : defaultRole)
    const dedicated = draft.memberOverrides?.[coordinatorScenarioId]
    mode.value = host !== coordinatorScenarioId ? '成员兼任' : dedicated && dedicated !== '__create__' ? '复用已有' : '新建专职'
    dedicatedId.value = mode.value === '复用已有' ? dedicated! : ''
    dualRole.value = mode.value === '成员兼任' ? host : defaultRole
    effectiveAnswer.value = draft.defaultRole ?? defaultRole
    nameInput.value = draft.customName ?? ''
    starterCaseId.value = draft.starterCaseId ?? ''
    overrides.value = { ...draft.memberOverrides }
    custom.value = structuredClone(draft.memberRuntimes ?? {})
    channelAccess.value = draft.channelAccess ?? 'fullAccess'
    permissions.value = { ...draft.memberPermissions }
    prototypePreview.value = confirmed.value = false
  }
  const map = new Map(prepared.entries.map(entry => [entry.role, entry.projectId]))
  projects.value = Object.fromEntries(seats.value
    .filter(m => ['backend', 'frontend'].includes(m.cliProfile))
    .map(m => [m.roleScenarioId, map.get(m.cliProfile) || unassignedValue]))
}, { immediate: true })
const previewRoles = computed(() => professional.value.filter(m => !m.unassigned &&
  ['spec', 'frontend', 'test'].includes(m.existing?.profile ?? m.cliProfile)).map(m => m.name))
const targets = computed(() => ({
  projectId: props.projectId || null, coordinatorRole: hostRole.value,
  memberOverrides: Object.fromEntries(activeMembers.value.map(m => [m.roleScenarioId, m.selection])),
  unassignedRoles: activeMembers.value.filter(m => m.unassigned).map(m => m.roleScenarioId),
  memberProjects: Object.fromEntries(activeMembers.value.filter(m => m.projectId).map(m => [m.roleScenarioId, m.projectId!])),
}))
watch([() => JSON.stringify(targets.value), () => props.catalog, refreshSkills], (_, __, cleanup) => {
  skillPreview.value = undefined
  previewError.value = ''
  prototypePreview.value = false
  confirmed.value = false
  if (coordinator.value?.unassigned || !activeMembers.value.every(m => !!m.selection)) return
  const request = new AbortController()
  cleanup(() => request.abort())
  void previewChannelSkills(props.scenario.id, targets.value, request.signal).then(result => {
    if (!request.signal.aborted) skillPreview.value = result
  }).catch(cause => {
    if (!request.signal.aborted) previewError.value = errorMessage(cause)
  })
}, { immediate: true })
const skillsByRole = computed(() => new Map(skillPreview.value?.seats.map(seat => {
  const manual = seat.items.filter(item => item.id && item.manualOnly).length
  const missing = seat.items.filter(item => !item.id).length
  const auto = seat.items.length - missing - manual
  return [seat.role, {
    summary: [auto + ' 自动', manual + ' 手动', missing ? missing + ' 待指定' : ''].filter(Boolean).join(' · '),
    detail: seat.items.map(item => [item.id ?? item.name + ' · 待指定',
      item.fingerprint?.slice(0,10), item.manualOnly ? '仅手动' : ''].filter(Boolean).join(' · ')).join('\n'),
  }]
})))
const elevated = computed(() => channelAccess.value !== 'readOnly' || created.value.some(m => m.permission !== 'readOnly'))
const channelRevision = () => JSON.stringify([
  props.scenario.id, props.projectId, channelName.value, folderName.value, starterCaseId.value, effectiveAnswer.value,
  channelAccess.value, hostRole.value, mode.value, runtimeKey(props.defaultRuntime), props.preparation?.id,
  activeMembers.value.map(m => [m.roleScenarioId, m.selection, m.projectId, m.unassigned, m.name, m.permission, runtimeKey(m.runtime),
    m.source, m.existing?.version, m.existing?.optionsRevision]),
])
const projectCheck = useCreationProjects(() => [
  { id: props.projectId, label: '主工程' },
  ...activeMembers.value.map(m => ({ id: m.target, label: m.name })),
], channelRevision, { confirmGit: true })
watch(() => props.preparation?.id, id => {
  if (id) projectCheck.recheck()
})
watch(channelRevision, () => { confirmed.value = false }, { flush: 'sync' })
const checkingSkills = '正在核对成员技能来源…'
const problem = computed(() => {
  if (!answer.value || !coordinator.value) return '请重新指定默认答复与协调员。'
  if (props.projectId && !projectName(props.projectId)) return '主工程不可用，请重新选择。'
  const used = new Set<string>()
  for (const m of activeMembers.value) {
    const issue = seatProblem(m)
    if (issue) return m.roleName + '：' + issue
    if (m.selection !== '__create__') {
      if (!m.existing || used.has(m.selection)) return '「' + m.roleName + '」已失效或重复，请重新选择。'
      if (m.roleScenarioId === hostRole.value && m.existing.canCoordinate === false) return '该成员没有分工权限，请更换协调员。'
      used.add(m.selection)
    }
  }
  if (previewError.value) return previewError.value
  if (!skillPreview.value) return checkingSkills
  if (starterCaseId.value && !starter.value) return '案例已变化，请重新选择。'
  return ''
})

const roster = shallowRef<HTMLElement>()
const mainDirectory = computed(() => projectCheck.rows.find(row => row.projectId === props.projectId)?.directory)
const emptyMain = computed(() => mainDirectory.value === 'empty' || mainDirectory.value === 'metadata')
const offerProject = computed(() => props.canPrepare && !props.preparation && (!props.projectId || emptyMain.value))
const needsReview = computed(() => elevated.value && !confirmed.value)
const canSubmit = computed(() => !props.busy && !props.disabled && !problem.value && !projectCheck.blocked && !needsReview.value)
const step = computed(() => {
  if (offerProject.value || projectCheck.blocked) return 1
  return canSubmit.value && !!props.projectId ? 3 : 2
})
const guidance = computed(() => {
  if (offerProject.value && emptyMain.value)
    return '主工程是空目录。先点「新建研发项目」，预览并确认准备。直接创建频道不会生成项目文件。'
  if (offerProject.value)
    return '从零开始请点「新建研发项目」，已有工程可直接选择。仅用本次材料可跳过工程配置。'
  if (projectCheck.loading) return '正在检查工程目录和 Git 状态…'
  if (projectCheck.blocked) return '请在成员列表下方核对工程状态，按提示处理后再创建频道。'
  if (step.value === 3) return '工程和权限已就绪。点击下方「' + projectCheck.label('创建并打开') + '」进入频道。'
  return (props.preparation ? '工程已准备。' : '') + '核对成员分工和权限后点击「创建并打开」。'
})
function locate(selector: string, fallback?: string) {
  const target = roster.value?.querySelector<HTMLElement>(selector)
    ?? (fallback ? roster.value?.querySelector<HTMLElement>(fallback) : null)
  target?.scrollIntoView({ block: 'center', inline: 'nearest' })
  target?.focus({ preventScroll: true })
}
function review() {
  if (projectCheck.blocked) locate('.project-check [role=checkbox][aria-checked=false]', '.project-check')
  else if (needsReview.value) locate('.access-review [role=checkbox]')
  else locate('footer button:enabled', 'footer')
}

function creationDraft(): PreparationConfig {
  return {
    customName: nameInput.value.trim() || (props.preparation ? suggestedChannelName.value : undefined),
    starterCaseId: starterCaseId.value || undefined,
    coordinatorRole: hostRole.value, defaultRole: effectiveAnswer.value,
    memberOverrides: targets.value.memberOverrides,
    memberRuntimes: Object.fromEntries(created.value.filter(m => custom.value[m.roleScenarioId])
      .map(m => [m.roleScenarioId, custom.value[m.roleScenarioId]!])),
    channelAccess: channelAccess.value,
    memberPermissions: Object.fromEntries(created.value.map(m => [m.roleScenarioId, m.permission])),
  }
}
function submit() {
  if (!canSubmit.value) return
  emit('instantiate', {
    skillPreviewDigest: skillPreview.value?.digest, prototypePreview: prototypePreview.value,
    ...creationDraft(),
    expectedChannel: {
      name: channelName.value, folderName: folderName.value,
      members: Object.fromEntries(activeMembers.value.map(m => [m.roleScenarioId, {
        name: m.name, version: m.existing?.version, optionsRevision: m.existing?.optionsRevision,
      }])),
    },
    riskAcknowledged: elevated.value && confirmed.value,
    reuseExistingMembers: false,
    memberProjects: targets.value.memberProjects,
    unassignedRoles: targets.value.unassignedRoles.length ? targets.value.unassignedRoles : undefined,
  }, projectCheck)
}
</script>

<template>
  <div class="channel-setup">
    <aside class="channel-presets" :class="{ expanded: presetsExpanded }">
      <div class="line between wrap">
        <button type="button" class="line back" :disabled="busy" @click="emit('back')"><ArrowLeft /> 返回模板库</button>
        <button type="button" class="line preset-toggle accent" :aria-expanded="presetsExpanded" @click="presetsExpanded = !presetsExpanded">
          频道与案例<ChevronDown :class="{ 'rotate-180': presetsExpanded }" />
        </button>
      </div>
      <h3>协作频道</h3>
      <button v-for="item in templates" :key="item.id" type="button" class="preset" :disabled="busy"
        :aria-pressed="scenario.id === item.id" @click="emit('select', item.id)">
        <WorkbenchRailIcon :name="item.icon" class="size-9 shrink-0" />
        <span class="line wrap" :title="item.title">
          <strong>{{ item.name }}</strong>
          <small v-if="item.reusePlan" class="member-count">
            <Users :size="12" aria-hidden="true" />{{ scenario.id === item.id ? activeMembers.length : item.reusePlan.members.filter(m => item.id !== rndScenario || m.roleScenarioId !== coordinatorScenarioId).length }} 人
          </small>
        </span>
        <ChevronRight />
      </button>
      <div class="line between section-title"><h3>起步案例</h3><small>{{ starter ? '再次点击取消' : '可选' }}</small></div>
      <button v-for="item in scenario.examples" :key="item.caseId ?? item.title" type="button" class="preset sample"
        :aria-pressed="!!item.caseId && starterCaseId === item.caseId" :disabled="busy || !item.caseId"
        @click="starterCaseId = starterCaseId === item.caseId ? '' : item.caseId!">
        <span><strong>{{ item.title }}</strong><small>{{ item.expectedOutcome }}</small></span>
        <Check v-if="starterCaseId === item.caseId" />
      </button>
      <p v-if="starter" class="recipients" aria-live="polite">草稿收件人 · {{ recipients }}</p>
      <small v-else>带入草稿，不自动发送。</small>
      <button v-if="!rnd && showAssignments" type="button" class="line standalone" :disabled="busy" @click="emit('coordinator')">
        <Route /> 单独创建频道协调员 <ChevronRight />
      </button>
    </aside>

    <section ref="roster" class="roster" aria-label="频道编排">
      <div class="line">
        <WorkbenchRailIcon :name="scenario.icon" class="size-9 shrink-0" />
        <div class="min-w-0 grow">
          <div class="line between wrap">
            <h2 :title="scenario.purpose">{{ scenario.name }}</h2>
            <nav v-if="rnd && canPrepare" class="line steps" aria-label="研发协作频道创建指引">
              <button type="button" :aria-current="step === 1 ? 'step' : undefined" :disabled="busy"
                @click="offerProject ? emit('prepare', creationDraft()) : locate('.primary-picker [role=combobox]')">
                <span>1</span>准备工程
              </button>
              <ChevronRight aria-hidden="true" />
              <button type="button" :aria-current="step === 2 ? 'step' : undefined" :disabled="busy"
                @click="locate('.members [role=combobox]')"><span>2</span>核对成员与权限</button>
              <ChevronRight aria-hidden="true" />
              <button type="button" :aria-current="step === 3 ? 'step' : undefined" :disabled="busy" title="定位创建按钮或待确认项"
                @click="review"><span>3</span>创建并打开</button>
            </nav>
          </div>
          <small v-if="rnd && canPrepare" class="guide-copy" aria-live="polite">{{ guidance }}</small>
          <small v-else class="channel-purpose">{{ scenario.purpose }}</small>
        </div>
      </div>
      <div class="fields">
        <label>频道名称<Input v-model="nameInput" size="sm" maxlength="128" :placeholder="suggestedChannelName" /></label>
        <div>主工程
          <div class="primary-picker">
            <SingleSelect aria-label="频道主工程" :disabled="busy" :model-value="projectId" size="sm"
              content-class="channel-seat-menu" :title="projectName(projectId)"
              :options="[{ label: '暂不绑定工程', value: '' }, ...projectOptions]" @update:model-value="emit('project', $event)" />
            <Button v-if="rnd && canPrepare" type="button" variant="outline" size="sm" class="accent" :class="{ recommended: offerProject }"
              :disabled="busy" @click="emit('prepare', creationDraft())">
              <PlusCircle />新建研发项目
            </Button>
          </div>
        </div>
      </div>
      <small class="line folder-summary"><Users />新建独立文件夹 · {{ folderName }}（频道及新助手）</small>
      <button v-if="rnd" type="button" class="line accent" :aria-expanded="showAssignments"
        aria-controls="channel-template-assignments" @click="showAssignments = !showAssignments">
        {{ showAssignments ? '收起分工' : '调整答复与协调分工' }}<ChevronDown :class="{ 'rotate-180': showAssignments }" />
      </button>
      <div v-show="showAssignments" id="channel-template-assignments" class="roles">
        <div class="role">
          <div><strong class="line"><Star class="text-amber-500" />默认答复助手</strong><small>负责一般交流</small></div>
          <SingleSelect v-model="effectiveAnswer" content-class="channel-seat-menu" :title="answer?.name" aria-label="默认答复助手" :options="memberOptions" size="sm" />
        </div>
        <div class="role">
          <div><strong class="line"><Route class="accent" />频道协调员</strong><small>接收协作请求，按技能调用频道成员并汇总答复</small></div>
          <div class="grid min-w-0 gap-2">
            <div class="modes" role="group" aria-label="协调员模式">
              <button v-for="option in availableModes" :key="option" type="button" :aria-pressed="mode === option" @click="mode = option">{{ option }}</button>
            </div>
            <SingleSelect v-if="mode === '复用已有' && coordinator" v-model="dedicatedId" content-class="channel-seat-menu" :title="coordinator.name" aria-label="复用协调员"
              placeholder="选择可协调的助手" :options="candidates(coordinator)" size="sm" />
            <SingleSelect v-if="mode === '成员兼任'" v-model="dualRole" content-class="channel-seat-menu" :title="coordinator?.name" aria-label="指定兼任成员" :options="coordinatorOptions" size="sm" />
          </div>
        </div>
      </div>
      <div class="line between wrap">
        <h3 class="line"><Users />成员编排 ({{ activeMembers.length }})</h3>
        <small>{{ rnd ? '优先复用符合职责的成员' : '默认新建，可逐人复用' }} · 保留原助手设置</small>
      </div>
      <ul class="members">
        <li class="seat heading" aria-hidden="true">
          <span>成员与运行工具</span><span>成员来源</span><span>负责工程</span><span>访问权限</span>
        </li>
        <li v-for="m in activeMembers" :key="m.roleScenarioId" class="seat">
          <div class="line">
            <BotAvatar :avatar="m.existing?.avatar" :identity="m.existing?.id ?? m.roleScenarioId" :size="30" />
            <div class="min-w-0">
              <div class="line wrap"><strong>{{ m.name }}</strong>
                <span v-if="m.roleScenarioId === effectiveAnswer" class="mark reply"><Star :size="11" aria-hidden="true" />默认答复</span>
                <span v-if="m.roleScenarioId === hostRole" class="mark"><Route :size="11" aria-hidden="true" />{{ m.dedicated ? '专职协调' : '兼任协调' }}</span>
              </div>
              <small class="duty" :title="m.duty">{{ m.duty }}</small>
              <details v-if="skillsByRole.has(m.roleScenarioId) && !m.dedicated" class="text-xs">
                <summary class="skill-summary cursor-pointer">
                  {{ m.unassigned ? '随包技能' : m.creating ? '技能预览' : '原组合' }} · {{ skillsByRole.get(m.roleScenarioId)?.summary }}
                </summary>
                <p class="max-h-36 overflow-auto whitespace-pre-wrap break-all text-muted-foreground">{{ skillsByRole.get(m.roleScenarioId)?.detail || '空组合' }}</p>
              </details>
              <span v-else-if="!m.dedicated" class="skill-summary text-xs">
                {{ problem === checkingSkills ? '正在核对技能…' : '暂无技能预览' }}
              </span>
              <small class="runtime-label" :title="runtimeLabel(m.runtime) + ' · ' + m.source">
                <span class="truncate">{{ runtimeLabel(m.runtime) }}</span><span>{{ m.source }}</span>
              </small>
            </div>
          </div>
          <div class="source">
            <SingleSelect v-if="!m.dedicated && (m.matchedAssistants.length || !m.creating)"
              :model-value="m.selection" :disabled="busy" :aria-label="m.roleName + '成员来源'" placeholder="选择或新建"
              :title="m.existing ? ['复用', m.name, m.existing.title, m.existing.id.slice(0, 8)].join(' · ') : '新建 · ' + m.name" content-class="channel-seat-menu"
              :options="[{ value: '__create__', label: '新建 · ' + m.suggested }, ...candidates(m).map(a => ({ ...a, label: '复用 · ' + a.label }))]"
              @update:model-value="overrides[m.roleScenarioId] = $event" />
            <span v-else>{{ m.creating ? '新建' : m.existing ? '复用' : '待选择' }}</span>
          </div>
          <div class="binding">
            <SingleSelect v-if="!m.dedicated && projectId" :model-value="projects[m.roleScenarioId]" :disabled="busy"
              :aria-label="m.roleName + '负责工程'" :title="m.binding" content-class="channel-seat-menu"
              :options="bindingOptions(m)" @update:model-value="setProject(m.roleScenarioId, $event)" />
            <span v-else>{{ m.binding }}</span>
          </div>
          <div class="seat-access">
            <SingleSelect v-if="m.creating" :aria-label="m.roleName + '单聊默认权限'"
              :model-value="m.permission" :disabled="busy" :options="permissionOptions"
              @update:model-value="permissions[m.roleScenarioId] = $event as BotPermission" />
            <small v-else class="line"><ShieldCheck aria-hidden="true" />{{ m.access }}</small>
            <Button v-if="m.selection === '__create__' && !custom[m.roleScenarioId]" type="button" size="icon-sm" variant="ghost" class="accent shrink-0"
              :disabled="busy" title="单独设置运行时" :aria-label="m.roleName + '单独设置运行时'" @click="toggleRuntime(m, $event)">
              <SlidersHorizontal :size="14" aria-hidden="true" />
            </Button>
          </div>
          <div v-if="m.selection === '__create__' && custom[m.roleScenarioId]" class="seat-runtime">
            <BotRuntimeFields
              :model-value="custom[m.roleScenarioId]!" @update:model-value="custom[m.roleScenarioId] = $event"
              :availability="runtimeChoices" inline :disabled="busy" :host-label="m.roleName + '运行时'" :model-label="m.roleName + '模型'" />
            <button type="button" class="accent" :disabled="busy" :aria-label="m.roleName + '恢复跟随'" @click="toggleRuntime(m, $event)">恢复跟随</button>
          </div>
          <div v-else-if="m.existing" class="reuse-note line wrap">
            <span v-if="m.runtimeDiffers">与顶部 {{ runtimeLabel(defaultRuntime) }} 不同</span>
            <span v-else>复用原助手，单聊设置不变</span>
            <button v-if="!rnd || !m.dedicated" type="button" class="accent" :disabled="busy" @click="createFollowing(m)">改为新建并跟随</button>
          </div>
          <small v-if="seatProblem(m) || error.startsWith(m.name + '：')" class="seat-error">{{ seatProblem(m) || error }}</small>
        </li>
      </ul>
      <CreationProjectStatus tabindex="-1" :check="projectCheck" :busy="busy" />
      <label v-if="projectId && previewRoles.length" class="line confirmation">
        <Checkbox v-model="prototypePreview" class="batch-checkbox" :disabled="busy || !skillPreview" />
        <span>允许预览绑定工程内的本地静态原型（{{ previewRoles.join('、') }}，仅本频道，直接创建时授权）</span>
      </label>
      <div class="line">频道默认权限
        <SingleSelect v-model="channelAccess" aria-label="频道默认权限" :disabled="busy" :options="permissionOptions" />
      </div>
      <label v-if="elevated" class="line confirmation access-review">
        <Checkbox v-model="confirmed" class="batch-checkbox" :disabled="busy" />
        <span>我已核对成员、工程、运行工具和权限。完全访问可在有效工作区直接写入。</span>
      </label>
      <small>{{ projectId ? '新助手单聊绑定各自负责的工程。频道话题跟随频道权限。未分配成员仅使用本次材料。' : '未绑定工程时只用本次材料，预选的技能在频道中暂不加载。' }}
        {{ mode === '成员兼任' ? '兼任者不能自行批准。' : '接手成员的单聊权限不影响频道。' }}</small>
      <footer tabindex="-1">
        <small v-if="problem === checkingSkills" role="status">{{ checkingSkills }}</small>
        <p v-else-if="problem || error" role="alert" class="line text-destructive"><CircleAlert />{{ problem || error }}</p>
        <small v-else aria-live="polite">新建 {{ newCount }} · 复用 {{ activeMembers.length - newCount }} · 完全访问 {{ fullCount }} · 工具或模型不同 {{ differentCount }}{{ starter ? ' · 带入草稿，不自动发送' : '' }}</small>
        <div class="line wrap justify-end">
          <Button v-if="previewError" type="button" size="sm" variant="outline" :disabled="busy"
            @click="refreshSkills++">重试核对</Button>
          <button v-else-if="!projectCheck.loading && (projectCheck.blocked || needsReview)" type="button" class="line accent"
            :disabled="busy" @click="review">{{ projectCheck.blocked ? '去核对工程' : '去确认成员权限' }}<ChevronRight /></button>
          <Button type="button" size="sm" :disabled="!canSubmit" @click="submit()">{{ projectCheck.label(busy ? '创建中…' : '创建并打开') }}<ChevronRight /></Button>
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
.roster > *, .channel-presets > * { flex-shrink: 0; }
@container setup-area (width >= 780px) and (height >= 460px) {
  .channel-setup { grid-template-rows: minmax(0, 1fr); }
  .channel-presets, .roster {
    overflow: auto;
    scrollbar-gutter: stable;
    scroll-padding-block: 12px 68px;
  }
  .roster footer { bottom: 0; }
}
.line { display: flex; align-items: center; gap: 7px; min-width: 0; }
.preset-toggle { display: none; }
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
.preset { display: flex; align-items: center; gap: 10px; padding: 11px; text-align: left; }
.member-count, .mark { display: inline-flex; align-items: center; gap: 4px; }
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
.fields { grid-template-columns: minmax(0, .9fr) minmax(0, 1.3fr); }
.primary-picker { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
.primary-picker .recommended {
  background: color-mix(in srgb, var(--setup-accent) 7%, var(--setup-surface-card));
  border-color: color-mix(in srgb, var(--setup-accent) 40%, var(--setup-border));
}
.primary-picker .recommended:hover { background: color-mix(in srgb, var(--setup-accent) 13%, var(--setup-surface-card)); }
.steps { gap: 2px; color: var(--setup-ink-muted); font-size: 11px; flex-wrap: wrap; }
.steps button {
  display: inline-flex; align-items: center; gap: 5px; min-height: 24px; border-radius: 6px;
  padding: 2px 5px; font-weight: 500;
}
.steps button span {
  display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%;
  font-size: 10px; font-weight: 600; background: var(--muted);
}
.steps button:hover, .steps [aria-current] { color: var(--setup-accent); background: color-mix(in srgb, var(--setup-accent) 7%, transparent); }
.steps [aria-current] span { color: var(--workbench-on-action); background: var(--setup-accent); }
.steps > svg { opacity: .6; }
@container (max-width: 555px) {
  .guide-copy, .channel-purpose { min-height: 3.1em; }
}
.fields > * { min-width: 0; display: grid; gap: 5px; grid-template-columns: minmax(0, 1fr); font-weight: 500; }
.role { align-items: center; grid-template-columns: minmax(165px, 1fr) minmax(230px, 52%); padding: 11px 14px; }
.role small { margin: 2px 0 0 22px; }
.role + .role, .seat + .seat { border-top: 1px solid var(--setup-border-soft); }
.modes { display: flex; background: var(--muted); border-radius: 7px; padding: 3px; }
.modes button { flex: 1; min-height: 26px; color: var(--setup-ink-muted); border-radius: 5px; }
.modes button[aria-pressed=true] { color: var(--setup-ink); background: var(--setup-surface-card); box-shadow: 0 1px 3px #0002; }
.members { padding: 0 12px; margin: -4px 0 0; list-style: none; }
.seat {
  align-items: center;
  padding: 10px 0;
  grid-template-columns: minmax(0, 1fr) minmax(116px, 16%) minmax(196px, 23%) minmax(132px, 16%);
  gap: 8px 10px;
}
.mark { padding: 1px 6px; border-radius: 4px; background: color-mix(in srgb, var(--setup-accent) 10%, transparent); color: var(--setup-accent); font-size: 10px; }
.reply { color: #865109; background: #fff4d8; }
.seat-access { display: flex; align-items: center; justify-content: space-between; min-width: 0; gap: 5px; }
.seat-runtime {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 6px;
  background: var(--setup-surface-canvas);
  border-radius: 6px;
  font-size: 11px;
}
.heading { color: var(--setup-ink-muted); padding: 7px 0; font-size: 11px; }
.folder-summary { margin-top: -4px; }
.duty { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.skill-summary { margin: 2px 0; line-height: 13px; color: var(--setup-ink-muted); font-variant-numeric: tabular-nums; }
span.skill-summary { display: block; }
.runtime-label { display: flex; align-items: center; gap: 7px; color: var(--setup-ink); }
.runtime-label > span:last-child { flex: none; color: var(--setup-ink-muted); }
.reuse-note { grid-column: 1 / -1; margin-left: 37px; font-size: 11px; color: var(--setup-ink-muted); }
.confirmation { font-size: 12px; }
.seat-error { grid-column: 1 / -1; color: var(--destructive); }
.source, .binding { font-size: 11px; min-width: 0; color: var(--setup-ink-muted); }
.binding > span { overflow-wrap: anywhere; }
.roster :deep([role=combobox]) { width: 100%; min-width: 0; max-width: 100%; }
footer {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 9px;
  position: sticky; bottom: -12px; z-index: 2; margin: auto -18px 0;
  padding: 12px 18px; border-top: 1px solid var(--setup-border); background: var(--setup-surface-card);
}
footer > div { margin-left: auto; }
/* Reka portals the menu outside the roster. Do not change other SingleSelect instances. */
:global(.single-select-content.channel-seat-menu) {
  width: clamp(320px, var(--reka-select-trigger-width), 480px);
  min-width: 0;
  max-width: min(calc(100vw - 16px), var(--reka-select-content-available-width, 100vw));
}
:global(.channel-seat-menu [data-slot='select-item'] > span:has(.single-select-option)) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  flex: 1;
  min-width: 0;
}
:global(.channel-seat-menu .single-select-description) {
  font-size: 11px;
  color: var(--brand-color-text-secondary);
  overflow-wrap: anywhere;
}
@container (width < 770px) {
  .heading { display: none; }
  .heading + .seat { border-top: 0; }
  .reuse-note { margin-left: 0; }

  .seat { grid-template-columns: repeat(2, minmax(0, 1fr)) 130px; gap: 6px; }
  .seat > .line { grid-column: 1 / -1; }
  .duty { white-space: normal; }
}
@container (max-width: 580px) {
  .fields { grid-template-columns: minmax(0, 1fr); gap: 8px; }
}
@container (max-width: 470px) {
  .role { grid-template-columns: minmax(0, 1fr); gap: 7px; }
  .seat { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .seat-access { grid-column: 1 / -1; }
  .seat-runtime { grid-template-columns: minmax(0, 1fr); }
}
@container (780px <= width < 900px) {
  .channel-setup { grid-template-columns: minmax(252px, 32%) minmax(0, 1fr); }
  .channel-presets { padding: 12px; }
  .preset { padding: 9px; gap: 6px; }
  .channel-setup .rail-icon { --workbench-rail-icon-size: 26px; }
}
@container (width < 780px) {
  .channel-setup { grid-template-columns: minmax(0, 1fr); }
  .channel-presets { padding: 8px 14px; border: 0; border-bottom: 1px solid var(--setup-border); }
  .preset-toggle { display: flex; }
  .channel-presets:not(.expanded) > :not(:first-child) { display: none; }
  .back, .preset-toggle { min-height: 36px; }
}
</style>
