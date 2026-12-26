<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import { ApiError, errorMessage } from '@/services/workbench'
import { readBoard, type Work, type BoardSnapshot } from '@/services/acceptance-board'
import { botCatalogCommand, createBotObject, getBotCatalog, verifyBotCreation, type BotCatalog } from '@/services/workbench-bots'

const props = defineProps<{ task: Work; board: BoardSnapshot; team: string }>()
const emit = defineEmits<{ changed: [id: string] }>()
const key = 'yss.board.creation.' + props.board.identity + '.' + props.task.id
const pending = ref(sessionStorage.getItem(key) ?? '')
const catalog = shallowRef<BotCatalog>()
const working = ref(false)
const note = ref('')
const id = ref('')
const adding = ref(false)
const name = ref('')
const project = ref('')
const duty = props.task.responsibility
const channel = computed(() => catalog.value?.catalog.channels.find((c) => c.id === props.task.channel && !c.archived))
const assistants = computed(() => catalog.value?.catalog.assistants.filter((a) => !a.archived) ?? [])
const selected = computed(() => assistants.value.find((a) => a.id === id.value))
const projects = computed(
  () =>
    catalog.value?.projects.filter((p) =>
      (props.team ? props.board.channels.find((c) => c.id === props.task.channel)?.projects : props.task.projects)?.includes(p.id),
    ) ?? [],
)
const projectReady = computed(() => projects.value.some((p) => p.id === project.value))
const existing = computed(() => assistants.value.filter((a) => !channel.value?.settings.memberIds.includes(a.id)))
async function load() {
  catalog.value = await getBotCatalog()
  if (!channel.value) throw Error('频道不可用')
  if (!projectReady.value) project.value = projects.value.length === 1 ? projects.value[0].id : ''
}
async function operate(step: () => Promise<void>) {
  if (working.value) return
  working.value = true
  note.value = ''
  try {
    await step()
  } catch (e) {
    note.value = errorMessage(e)
  } finally {
    working.value = false
  }
}
async function current() {
  const board = await readBoard(props.team)
  const t = board.tasks.find((t) => t.id === props.task.id)
  if (
    board.identity !== props.board.identity ||
    !t ||
    t.revision !== props.task.revision ||
    t.blocked ||
    ![t.owner, t.creator].includes(board.actor) ||
    !board.members.some((m) => m.id === board.actor && m.roles.includes('manage'))
  )
    throw Error('任务或权限已变化，请重新核对。')
}
function clearReceipt() {
  sessionStorage.removeItem(key)
  pending.value = ''
}
async function verify() {
  const result = await verifyBotCreation(pending.value)
  if (result.state !== 'saved') {
    clearReceipt()
    note.value = result.state === 'deleted' ? '助手已删除' : '原创建请求未保存'
    return
  }
  await load()
  const owner = catalog.value!.conversations.find((c) => c.id === result.selectedId)?.ownerId
  if (!owner || !assistants.value.some((a) => a.id === owner)) throw Error('已创建，暂时无法核对助手身份。')
  id.value = owner
  note.value = '已创建 ' + selected.value?.settings.name
  if (channel.value!.settings.memberIds.includes(owner)) {
    clearReceipt()
    emit('changed', owner)
  }
}
async function create() {
  if (pending.value) return
  await current()
  await load()
  const value = name.value.trim()
  if (!value || catalog.value!.catalog.assistants.some((a) => a.settings.name.trim().normalize() === value.normalize()))
    throw Error('助手名称为空或已有同名成员，请改名。')
  const request = crypto.randomUUID()
  sessionStorage.setItem(key, request)
  pending.value = request
  try {
    await createBotObject(request, {
      action: 'saveAssistant',
      version: catalog.value!.catalog.version,
      settings: {
        name: value,
        title: duty,
        profile: 'custom',
        runtime: { host: 'dsh', model: null },
        instruction: '职责为' + duty + '。按本轮明确授权核对范围、来源及未完成项。未经允许不写回工程，不代替业务验收。',
      },
    })
  } catch (e) {
    if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408) clearReceipt()
    throw e
  }
  await verify()
}
async function join() {
  const participant = selected.value
  if (!participant || !channel.value || !projectReady.value) return
  await current()
  const c = channel.value!
  if (!c.settings.memberIds.includes(participant.id)) {
    const settings = {
      ...c.settings,
      memberIds: [...c.settings.memberIds, participant.id],
      memberDuties: { ...c.settings.memberDuties, [participant.id]: duty },
      memberProjects: { ...c.settings.memberProjects, [participant.id]: project.value },
    }
    await botCatalogCommand({ action: 'saveChannel', id: c.id, version: catalog.value!.catalog.version, settings })
  }
  await load()
  if (!channel.value!.settings.memberIds.includes(participant.id)) throw Error('加入频道结果待核实')
  clearReceipt()
  emit('changed', participant.id)
  note.value = '已加入频道，尚未关联本任务。'
}
</script>
<template>
  <details @toggle="!catalog && ($event.target as HTMLDetailsElement).open && operate(pending ? verify : load)">
    <summary>{{ pending ? '核对助手创建结果' : '添加频道助手' }}</summary>
    <fieldset :disabled="working" class="acb-box">
      <small v-if="working || note" role="status">{{ working ? '正在核对助手和频道…' : note }}</small>
      <Button v-if="pending" variant="outline" @click="operate(verify)">核对创建回执</Button>
      <template v-if="catalog && channel">
        <template v-if="!pending">
          <div v-if="existing.length" class="intake-purpose" role="group" aria-label="添加助手方式">
            <button :aria-pressed="!adding" @click="adding = false">选择已有助手</button>
            <button :aria-pressed="adding" @click="adding = true; id = ''">新建助手</button>
          </div>
          <SingleSelect
            v-if="!adding && existing.length"
            v-model="id"
            placeholder="选择已有助手"
            aria-label="其他可复用助手"
            :options="[
              ...existing.map((a) => ({
                value: a.id,
                label: a.settings.name + ' · ' + a.settings.title + ' · ' + a.settings.runtime.host,
              })),
            ]"
          />
          <template v-if="adding || !existing.length">
            <Input v-model="name" aria-label="新助手名称" placeholder="新助手名称" />
            <small>DSH · {{ duty }} · 不自动加入频道或授权</small>
            <Button variant="outline" :disabled="!name.trim()" @click="operate(create)">确认新建助手</Button>
          </template>
        </template>
        <template v-if="selected && !channel.settings.memberIds.includes(id)">
          <b :title="id">{{ selected.settings.name }} · {{ duty }}</b>
          <small v-if="!projects.length" role="status">当前频道没有匹配的参与工程</small>
          <SingleSelect v-else v-model="project" aria-label="成员工程" placeholder="选择参与工程" :options="projects.map((p) => ({ value: p.id, label: p.name }))" />
          <small>加入「{{ channel.settings.name }}」后可按频道权限参与所选工程。</small>
          <Button variant="outline" :disabled="!projectReady" @click="operate(join)">确认加入频道</Button>
        </template>
      </template>
      <Button variant="ghost" @click="operate(load)">重新读取成员</Button>
    </fieldset>
  </details>
</template>
