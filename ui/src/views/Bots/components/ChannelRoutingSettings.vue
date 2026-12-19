<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { assistantLabel, type Assistant, type ChannelSettings } from '@/services/workbench-bots'
import { channelDestination, matchingExamples, memberRole, routingExamples, routingRevision, routingTemplates, type RouteExamples } from '@yss/protocol/contracts/bot-professional-routing.js'
import type { ChannelCapability } from '@yss/protocol/contracts/bot-channel-capabilities.js'
import { findSetupScenarioPreset } from '@yss/protocol/contracts/bot-setup-scenarios.js'

const props = defineProps<{ assistants: Assistant[]; capabilities?: ChannelCapability[]; saved?: ChannelSettings }>()
const fields = defineModel<ChannelSettings>({ required: true })
const sample = shallowRef('')
const members = computed(() => props.assistants.filter(m => !m.archived && fields.value.memberIds.includes(m.id)))
function rolesFor(channel: ChannelSettings) {
  return Object.fromEntries(props.assistants.filter(bot => !bot.archived && channel.memberIds.includes(bot.id))
    .map(({ id, settings }) => [id, channel.coordinationOnlyIds?.includes(id) ? 'coordinator'
      : memberRole(channel.routing?.enabled, settings.profile, channel.memberDuties[id], settings.name, settings.title)]))
}
const roles = computed(() => rolesFor(fields.value))
const policy = computed(() => fields.value.routing ?? { enabled: false, examples: {} })
const hostId = (settings: ChannelSettings) => settings.addCoordinator ? '' : settings.coordinatorId ?? settings.defaultAssistantId
const host = computed(() => hostId(fields.value))
const compare = shallowRef('')
const template = computed(() => findSetupScenarioPreset(compare.value || policy.value.template || ''))
const byMember = computed(() => new Map(props.capabilities?.map(cap => [cap.assistantId, cap])))
function project(settings: ChannelSettings, id: string) {
  return settings.unassignedMemberIds?.includes(id) ? 'unassigned' : settings.memberProjects?.[id] ?? settings.memberProjectDefault
}
// The server's capability projection only covers saved assignments.
const changedProjects = computed(() => new Set(fields.value.memberIds.filter(id =>
  props.saved && project(props.saved, id) !== project(fields.value, id))))
const capability = (id: string) => Object.hasOwn(roles.value, id) && !changedProjects.value.has(id) ? byMember.value.get(id) : undefined
const receiverTag = (id: string) => capability(id)?.blocked ? undefined : capability(id)?.deliveryTag
const selector = computed(() => capability(host.value))
const label = (id?: string) => {
  const member = props.assistants.find(m => m.id === id && !m.archived)
  return member ? assistantLabel(member, props.assistants) : '岗位空缺'
}
const specialists = computed(() => members.value.filter(m => roles.value[m.id] !== 'coordinator'))
const exampleKeys = ['include', 'exclude'] as const
const exampleNames = { include: '适用', exclude: '排除' }
const chosen = shallowRef('')
const exampleId = computed(() => specialists.value.find(m => m.id === chosen.value)?.id ?? specialists.value[0]?.id)
const localExamples = computed(() => exampleId.value && policy.value.examples[exampleId.value])
const samples = computed(() => localExamples.value || routingExamples(roles.value[exampleId.value ?? ''] ?? ''))
const matchedExamples = computed(() => policy.value.enabled ? specialists.value.flatMap(({ id }) => {
  const matched = matchingExamples(sample.value, policy.value.examples[id])
  const hits = exampleKeys.filter(key => matched[key].length).map(key =>
    exampleNames[key] + '「' + matched[key].join('」「') + '」')
  return hits.length ? [{ id, text: label(id) + ' ' + hits.join('、') + (hits.length > 1 ? '（排除优先）' : '') }] : []
}) : [])
function preview(settings: ChannelSettings, lookup: (id: string) => ChannelCapability | undefined) {
  const target = channelDestination(sample.value, [], rolesFor(settings), false, lookup,
    { routing: settings.routing, hostId: hostId(settings), defaultId: settings.defaultAssistantId })
  const host = hostId(settings)
  const pendingHost = target.mode === 'coordinate' && settings.addCoordinator
  const ids = target.independent ?? target.candidates ?? (target.mode === 'clarify' || pendingHost ? [] :
    [target.id ?? (target.mode === 'coordinate' ? host : settings.defaultAssistantId)])
  const clarify = target.mode === 'clarify'
  const candidate = ids.map(id => settings.memberIds.includes(id) ? label(id) : '岗位空缺').join('、')
  const destination = pendingHost ? '保存时新建协调员' : (clarify && candidate ? '候选 · ' : '') + candidate
  const tag = lookup(host)?.selectorTag
  const scope = settings.routing
  const reason = target.pending && (!tag || (scope?.selectorGrant ? tag !== scope.selectorGrant : scope?.textGrants !== undefined))
    ? '在原消息中补充或核对判断服务' : target.reason
  const warning = target.warning || (!clarify && (ids.map(id => lookup(id)?.blocked).find(Boolean)
    || (ids.some(id => !lookup(id)) ? '接收范围待核对' : '')))
  return { ids, description: [reason, destination, warning].filter(Boolean).join(' · '), attention: clarify || !!warning }
}
const result = computed(() => preview(fields.value, capability))
const prior = computed(() => props.saved && preview(props.saved, id => byMember.value.get(id)))
const adjusted = computed(() => {
  const relevant = (s: ChannelSettings) => [s.routing, s.memberIds, s.memberDuties, s.defaultAssistantId, hostId(s), s.addCoordinator]
  return props.saved && (changedProjects.value.size || JSON.stringify(relevant(props.saved)) !== JSON.stringify(relevant(fields.value)))
})
const sameResult = computed(() => prior.value && JSON.stringify(prior.value) === JSON.stringify(result.value))
function setEnabled(enabled: boolean) {
  fields.value = { ...fields.value, routing: { ...policy.value, enabled } }
}
const editing = shallowRef('')
function toggleEdit(id: string) {
  editing.value = editing.value === id ? '' : id
  if (editing.value) chosen.value = id
}
const pending = shallowRef<Record<string, string>>({})
function exampleIssue(id: string, key: keyof RouteExamples) {
  const items = policy.value.examples[id]?.[key] ?? []
  if (items.length > 24) return '每组最多 24 条示例，请删减后保存。'
  if (items.some(item => item.length > 120)) return '每条示例最多 120 个字符，请缩短后保存。'
  return ''
}
function examples(id: string, key: keyof RouteExamples) {
  return pending.value[id + key] ?? policy.value.examples[id]?.[key]?.join('\n') ?? ''
}
function edit(id: string, key: keyof RouteExamples, value: string) {
  pending.value = { ...pending.value, [id + key]: value }
  const rule = policy.value.examples[id] ?? { include: [], exclude: [] }
  const updated = { ...rule, [key]: [...new Set(value.split('\n').map(t => t.trim()).filter(Boolean))] }
  fields.value = { ...fields.value, routing: { ...policy.value, examples: { ...policy.value.examples, [id]: updated } } }
}
function setService(enabled: boolean) {
  // An explicit opt-out must not look like a channel with no policy yet.
  const grants = policy.value.textGrants
  fields.value = { ...fields.value, routing: { ...policy.value, selectorGrant: enabled ? selector.value?.selectorTag : undefined,
    textGrants: enabled ? grants : grants ?? {} } }
}
function restoreSingleMatch() {
  fields.value = { ...fields.value, routing: { ...policy.value, textGrants: undefined } }
}
function setReceiver(id: string, enabled: boolean) {
  const grants = { ...policy.value.textGrants }
  const tag = receiverTag(id)
  if (!enabled || !tag) delete grants[id]
  else grants[id] = tag
  fields.value = { ...fields.value, routing: { ...policy.value, textGrants: grants } }
}
function ruleOf(channel: ChannelSettings, id: string) {
  return { duty: channel.memberDuties[id] ?? '', ...channel.routing?.examples[id] }
}
const changes = computed(() => (template.value?.members ?? []).map(seat => {
  const preset = findSetupScenarioPreset(seat.scenarioId)
  const role = seat.scenarioId === 'channel-coordinator' ? 'coordinator' : preset?.cliProfile ?? ''
  const ids = Object.keys(roles.value).filter(id => roles.value[id] === role)
  const id = ids.length === 1 ? ids[0] : undefined
  const original = props.saved ?? fields.value
  const baseline = id && original.routing?.baseline?.[id]
  const saved = id && props.saved?.memberIds.includes(id) && ruleOf(props.saved, id)
  const local = id && ruleOf(fields.value, id)
  const proposed = { duty: seat.duty, ...routingExamples(role) }
  const cases = template.value?.examples.filter(example => example.recipientRoles?.includes(seat.scenarioId)).map(example => example.title)
  const rows = [
    { title: '原模板', value: baseline },
    { title: '已保存', value: saved },
    { title: '草稿', value: JSON.stringify(saved) !== JSON.stringify(local) && local },
    { title: '拟采用', value: proposed },
  ]
  return { id, name: preset?.name, role, rows, proposed, cases, different: !!id && JSON.stringify(local) !== JSON.stringify(proposed) }
}).filter(row => row.different))
function prefer(id: string, enabled: boolean) {
  const preferred = { ...policy.value.preferred }
  const role = roles.value[id]!
  if (enabled) preferred[role] = id
  else delete preferred[role]
  fields.value = { ...fields.value, routing: { ...policy.value, preferred } }
}
function adopt(id: string, proposed: RouteExamples & { duty: string }) {
  if (!fields.value.memberIds.includes(id)) return
  const { duty, ...examples } = proposed
  const otherEdits = { ...pending.value }
  for (const key of exampleKeys) delete otherEdits[id + key]
  pending.value = otherEdits
  chosen.value = id
  fields.value = { ...fields.value, memberDuties: { ...fields.value.memberDuties, [id]: duty },
    routing: { ...policy.value, revision: routingRevision, examples: { ...policy.value.examples, [id]: examples },
      baseline: { ...policy.value.baseline, [id]: proposed } } }
}
function reset() {
  pending.value = {}
  editing.value = ''
  compare.value = ''
  fields.value = { ...fields.value, routing: props.saved?.routing,
    memberDuties: { ...props.saved?.memberDuties } }
}
</script>

<template>
  <section class="grid min-w-0 gap-2 text-xs">
    <div v-if="saved && (!saved.routing?.enabled || saved.routing.legacy)" class="grid gap-2 rounded-md bg-muted p-3">
      <p>自动分配会根据职责选择成员。原有方式由默认助手答复，多选时由主持组织。切换只影响后续请求。</p>
      <Button size="sm" type="button" variant="outline" @click="setEnabled(!policy.enabled)">
        {{ policy.enabled ? '预览恢复原有方式' : '预览启用自动分配' }}
      </Button>
      <p v-if="policy.enabled !== !!saved.routing?.enabled" role="status">保存后{{ policy.enabled ? '启用自动分配' : '恢复原有方式' }}，已有事项与历史消息不变。</p>
    </div>
      <div class="grid min-w-0 grid-cols-1 gap-2 pt-2">
        <p class="text-muted-foreground">试填新问题或点选示例，仅在本地判断，不调用模型、不发送消息。</p>
        <div v-if="exampleId" class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-1">
          <span class="self-center text-muted-foreground">示例成员</span>
          <Select :model-value="exampleId" @update:model-value="value => { if (value) chosen = String(value) }">
            <SelectTrigger aria-label="示例成员" class="w-full min-w-0"><SelectValue class="min-w-0 truncate" /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="bot in specialists" :key="bot.id" :value="bot.id">{{ label(bot.id) }}</SelectItem>
            </SelectContent>
          </Select>
          <template v-for="key in exampleKeys" :key="key">
            <template v-if="samples[key].length">
              <span class="pt-1 text-muted-foreground">{{ exampleNames[key] }}</span>
              <div class="flex max-h-24 flex-wrap gap-1 overflow-y-auto p-0.5">
                <Button v-for="item in samples[key]" :key="item" type="button" size="xs"
                  :variant="sample === item ? 'secondary' : 'outline'" class="max-w-full"
                  :aria-label="'试分配' + exampleNames[key] + '示例 · ' + item" :title="item"
                  @click="sample = item"><span class="truncate">{{ item }}</span></Button>
              </div>
            </template>
          </template>
          <p v-if="!samples.include.length && !samples.exclude.length" class="col-span-2 text-muted-foreground">该成员暂无示例，可直接输入问题。</p>
          <p v-else-if="!policy.enabled || !localExamples" class="col-span-2 text-muted-foreground">以上示例仅供试填，未作为本频道的分配规则。</p>
        </div>
        <div class="flex items-center gap-1">
          <Input v-model="sample" aria-label="试分配问题" placeholder="输入一个例子，仅在本地试分配" maxlength="1000" @keydown.enter.prevent />
          <Button v-if="sample" type="button" variant="ghost" aria-label="清空试分配问题" @click="sample = ''">清空</Button>
        </div>
        <div v-if="sample.trim()" role="status" aria-atomic="true" class="grid gap-1 rounded-md bg-muted p-2 [overflow-wrap:anywhere]">
          <span v-if="prior && adjusted && !sameResult" class="text-muted-foreground">已保存 · {{ prior.description }}</span>
          <strong :class="{ 'text-amber-800 dark:text-amber-300': result.attention }">
            {{ adjusted || !saved ? '草稿预览' : '当前预览' }} · {{ result.description }}
          </strong>
          <span v-if="adjusted && sameResult" class="text-muted-foreground">本题分配与已保存设置一致。</span>
          <span v-for="match in matchedExamples" :key="match.id" class="text-muted-foreground">{{ match.text }}</span>
          <span v-if="changedProjects.size">工程分配尚未保存，变更成员的能力和接收范围需重新核对。</span>
        </div>
        <template v-if="policy.enabled">
          <label v-if="selector?.selectorTag" class="flex items-start gap-2">
            <Checkbox class="mt-0.5" :model-value="policy.selectorGrant === selector.selectorTag" @update:model-value="value => setService(value === true)" />
            <span>为频道记住判断服务 {{ selector.service }}。仅提供必要文字、职责和示例，不含图片。</span>
          </label>
          <div v-else class="text-muted-foreground">
            当前协调员尚无可核实的隔离判断服务。难判时可在消息中补充。
            <Button v-if="policy.selectorGrant" type="button" variant="link" @click="setService(false)">撤销原判断服务授权</Button>
          </div>
          <p v-if="selector?.selectorTag && !policy.selectorGrant && !policy.textGrants" class="text-muted-foreground">
            普通文字提问会在发送时匹配一次，只有一位合适的助手时直接交给它只读答复。
            <Button type="button" variant="link" size="xs" @click="setService(false)">改为手动选择</Button>
          </p>
          <p v-else-if="selector?.selectorTag && !policy.selectorGrant && policy.textGrants" class="text-muted-foreground">
            需要判断时由你手动选择助手。
            <Button v-if="!Object.keys(policy.textGrants).length" type="button" variant="link" size="xs" @click="restoreSingleMatch">恢复单次自动匹配</Button>
          </p>
          <p>按成员编辑正反例，每行一项。指定文字直达范围后，仅勾选的成员可以自动接手。</p>
          <div v-for="bot in specialists" :key="bot.id" class="grid min-w-0 grid-cols-1 gap-2 border-t pt-2">
            <Button type="button" variant="ghost" size="sm" class="min-w-0 justify-between px-0" :aria-expanded="editing === bot.id"
              @click="toggleEdit(bot.id)"><span class="truncate">{{ label(bot.id) }}</span><span class="text-muted-foreground">编辑示例</span></Button>
            <div v-if="editing === bot.id" class="grid gap-2">
              <label class="grid gap-1">本频道职责
                <Textarea v-model="fields.memberDuties[bot.id]" rows="2" maxlength="2048" />
              </label>
              <label v-if="roles[bot.id] !== 'custom' && specialists.filter(m => roles[m.id] === roles[bot.id]).length > 1" class="flex items-center gap-2">
                <Checkbox :model-value="policy.preferred?.[roles[bot.id]!] === bot.id" @update:model-value="value => prefer(bot.id, value === true)" />
                同岗成员条件相同时优先选择
              </label>
              <label v-for="key in exampleKeys" :key="key" class="grid gap-1">
                {{ exampleNames[key] }}示例
                <Textarea rows="2" :model-value="examples(bot.id, key)" maxlength="2904"
                  :aria-invalid="!!exampleIssue(bot.id, key)"
                  @update:model-value="value => edit(bot.id, key, String(value))" />
                <span v-if="exampleIssue(bot.id, key)" class="text-destructive">{{ exampleIssue(bot.id, key) }}</span>
              </label>
              <label v-if="receiverTag(bot.id)" class="flex items-start gap-2">
                <Checkbox :model-value="policy.textGrants?.[bot.id] === receiverTag(bot.id)" @update:model-value="value => setReceiver(bot.id, value === true)" />
                <span>允许文字直达 · {{ capability(bot.id)?.service }} · {{ capability(bot.id)?.projectName || '仅材料' }}</span>
              </label>
              <div v-else class="text-muted-foreground">
                {{ capability(bot.id)?.blocked || '当前接收范围尚未核实' }}，暂不能开启文字直达。
                <Button v-if="policy.textGrants?.[bot.id]" type="button" variant="link" @click="setReceiver(bot.id, false)">撤销原文字直达授权</Button>
              </div>
            </div>
          </div>
        </template>
        <div v-if="!policy.template" class="flex flex-wrap gap-1 border-t pt-2" role="group" aria-label="选择对照模板">
          <Button v-for="key in routingTemplates" :key="key" type="button" size="sm" :variant="compare === key ? 'secondary' : 'outline'"
            :aria-pressed="compare === key" @click="compare = compare === key ? '' : key">{{ findSetupScenarioPreset(key)?.name }}</Button>
        </div>
        <p v-if="template && !changes.length" class="text-muted-foreground">没有可采用的模板差异。</p>
        <details v-if="template && changes.length" class="border-t pt-2">
          <summary class="cursor-pointer">对照模板 · {{ template.name }} · v{{ routingRevision }}</summary>
          <p class="mt-2">一般答复 · {{ label(fields.defaultAssistantId) }}　主持 · {{ fields.addCoordinator ? '保存时新建协调员' : label(host) }}</p>
          <p>仅对照职责与示例。一般答复、主持、成员权限和起步案例保持本频道设置。</p>
          <div v-for="change in changes" :key="change.role" class="grid gap-1 border-b py-2 [overflow-wrap:anywhere]">
            <strong>{{ change.name }} · {{ change.id ? label(change.id) : '岗位空缺或多人匹配，请核对成员' }}</strong>
            <p v-if="change.cases?.length" class="text-muted-foreground">涉及案例 · {{ change.cases.join('、') }}</p>
            <template v-if="change.id">
              <template v-for="row in change.rows" :key="row.title">
                <p v-if="row.value">
                  <strong>{{ row.title }}</strong> · {{ row.value.duty || '未填写职责' }}
                  <span v-if="row.value.include?.length"> · 适用 {{ row.value.include.join('、') }}</span>
                  <span v-if="row.value.exclude?.length"> · 排除 {{ row.value.exclude.join('、') }}</span>
                </p>
              </template>
              <Button type="button" size="sm" variant="outline" @click="adopt(change.id, change.proposed)">采用此项到草稿</Button>
            </template>
          </div>
        </details>
        <p class="text-muted-foreground">只在保存后影响本频道的新请求，已有事项保留原主持。</p>
        <Button v-if="saved" type="button" size="sm" variant="ghost" @click="reset">撤销分配与职责调整</Button>
      </div>
  </section>
</template>
