import { computed, reactive, ref, toRef, watch } from 'vue'
import { examples, findTemplate, guessTemplate, initialSetup, needsFrontend, resolveDraft, starterText, unbound, uniqueName, type Bot, type Setup } from './catalog'

export type Tab = 'assistants' | 'channels' | 'chat'
export type Proposal = {
  id: number
  setup: Setup
  status: 'pending' | 'applied' | 'dismissed' | 'stale'
  revision: number
  risk: boolean
  conflict?: string
  result?: number
}
type Entity = { id:number; setup:Setup; draft:string; sent:string[] }
type Round = { text:string; answer:string; source?:Setup }
type Session = {
  draft:string; rounds:Round[]; proposals:Proposal[]
  run:'idle' | 'running' | 'waiting'; source?:Setup
}
type Studio = {
  current:Session; past:Session[]; entities:Entity[]; bots:Bot[]
  revision:number; counter:number; host:string; model:string
  previewOnly:boolean; missingSkill:boolean
}
const storageKey = 'yss:setup-center:preview-v1'
function fresh(): Session { return { draft:'', rounds:[], proposals:[], run:'idle' } }
function restore(): Studio {
  try {
    const data = sessionStorage.getItem(storageKey)
    if (data) return { previewOnly:false, missingSkill:false, ...JSON.parse(data) }
  } catch { /* A file URL can have storage disabled. */ }
  return { current:fresh(), past:[], entities:[], bots:examples.slice(), revision:1, counter:0, host:'Pi', model:'当前默认模型',
    previewOnly:false, missingSkill:false }
}
const copy = <T>(data:T): T => JSON.parse(JSON.stringify(data))
export const actionable = (p: Proposal) => p.status === 'pending' || p.status === 'stale'
export function useStudio() {
  const state = reactive(restore())
  const project = ref(unbound)
  const previewOnly = toRef(state,'previewOnly')
  const missingSkill = toRef(state,'missingSkill')
  const offline = computed(() => state.model === '模型不可用')
  const runtime = computed(() => state.host + ' · ' + state.model)
  const session = computed(() => state.current)
  const draft = computed(() => resolveDraft(state.current.draft, state.current.source, state.bots))
  const pending = computed(() => session.value.proposals.filter(actionable))
  const running = computed(() => session.value.run !== 'idle')
  const blocked = computed(() => previewOnly.value || offline.value || running.value)
  const entry = (): Tab => running.value || pending.value.length ? 'chat' : 'assistants'
  const tab = ref<Tab>(entry())
  const viewing = ref<Entity>()
  const storageIssue = ref(false)
  watch(state, () => {
    try { sessionStorage.setItem(storageKey, JSON.stringify(state)) } catch { storageIssue.value = true }
  }, { deep:true })
  const channelNames = computed(() => state.entities.filter(e => e.setup.members.length).map(e => e.setup.name))
  function prepare(setup:Setup) {
    const plan = copy(setup)
    const names = state.bots.map(b => b.name)
    const used = plan.members.length ? channelNames.value : names
    plan.name = uniqueName(plan.name, used)
    for (const m of plan.members) {
      if (plan.project === unbound) m.project = unbound
      if (!m.reuse) {
        m.name = uniqueName(m.name, names)
        names.push(m.name)
      }
    }
    return plan
  }
  function conflict(plan:Setup) {
    const next = prepare(plan)
    const taken = plan.name !== next.name ? plan.name :
      plan.members.find((m,i) => m.name !== next.members[i].name)?.name
    return taken ? '「' + taken + '」已被占用。请微调并重新核对名称。' : ''
  }
  function checkNames(p:Proposal) {
    if (p.status !== 'pending') return
    const reason = conflict(p.setup)
    if (reason) { p.status = 'stale'; p.conflict = reason }
  }
  function revise(p:Proposal, name:string, nextProject:string) {
    if (previewOnly.value || !actionable(p) || !name.trim()) return
    const next = prepare({ ...p.setup, name:name.trim(), project:nextProject })
    if (name.trim() !== next.name) return
    p.setup = next
    p.revision = state.revision
    p.status = 'pending'
    p.conflict = undefined
  }
  function propose(setup:Setup, risk = false) {
    const id = ++state.counter
    state.current.proposals.unshift({ id, setup:prepare(setup), status:'pending', revision:state.revision, risk })
    return id
  }
  function openEntity(id?:number) {
    viewing.value = state.entities.find(item => item.id === id)
  }
  function apply(setup:Setup, proposal?:Proposal, acknowledged = false) {
    if (viewing.value || previewOnly.value || (!proposal && blocked.value) || (missingSkill.value && needsFrontend(setup))) return
    if (proposal) checkNames(proposal)
    if (proposal && (proposal.status !== 'pending' || state.revision !== proposal.revision || (proposal.risk && !acknowledged))) return
    const plan = proposal ? copy(proposal.setup) : prepare(setup)
    const id = ++state.counter
    for (const m of plan.members) {
      if (m.reuse) continue
      m.id = id + '-' + m.role
      state.bots.push({ id:m.id, name:m.name, role:m.role, project:unbound })
    }
    if (!plan.members.length) state.bots.push({ id:String(id), name:plan.name, role:plan.template, project:plan.project })
    state.entities.unshift({ id, setup:plan, draft:starterText(plan), sent:[] })
    if (proposal) {
      proposal.status = 'applied'
      proposal.result = id
      proposal.setup = plan
    } else {
      state.current.proposals.unshift({ id, setup:plan, status:'applied', revision:state.revision, risk:false, result:id })
    }
    pending.value.forEach(checkNames)
    openEntity(id)
  }
  function invalidate() {
    if (previewOnly.value) return
    state.revision++
    for (const p of pending.value) p.status = 'stale'
  }
  function dismiss(p:Proposal) {
    if (!previewOnly.value && actionable(p)) p.status = 'dismissed'
  }
  function reset(clear:boolean) {
    if (running.value || previewOnly.value) return
    for (const p of pending.value) p.status = 'dismissed'
    if (clear) state.past = []
    else if (session.value.rounds.length || session.value.proposals.length || session.value.draft) state.past.unshift(session.value)
    state.current = fresh()
  }

  // Local demonstration only. No host, repository or chat requests.
  let timer: ReturnType<typeof setTimeout>
  function stop() {
    clearTimeout(timer)
    const last = state.current.rounds.at(-1)
    if (last && running.value) last.answer = '已停止本轮搭建。'
    state.current.run = 'idle'
  }
  function finish(selection?:string) {
    const s = state.current
    const round = s.rounds.at(-1)
    if (!round || s.run !== 'running') return
    if (previewOnly.value || offline.value) { stop(); return }
    const templateId = selection ?? round.source?.template
    const template = templateId ? findTemplate(templateId) : guessTemplate(round.text)
    if (!template) {
      s.run = 'waiting'
      round.answer = '请指定要创建的助手或协作频道。'
      return
    }
    const setup = round.source ?? initialSetup(template, unbound, runtime.value, state.bots)
    const proposedName = round.text.match(/(?:名称为|取名|名叫|命名为)[「“]?([^」”。，\n]{1,128})/)?.[1]?.trim()
    if (!round.source && proposedName) setup.name = proposedName
    setup.runtime = runtime.value
    propose(setup, /编辑授权|写入权限|授予权限/.test(round.text))
    round.answer = '已生成「' + s.proposals[0].setup.name + '」提案，请在上方核对后确认。'
    s.run = 'idle'
  }
  function send() {
    const s = state.current
    if (blocked.value || draft.value.error || !s.draft.trim()) return
    s.rounds.push({ text:s.draft.trim(), answer:'正在整理配置…', source:draft.value.setup })
    s.source = undefined
    s.draft = ''
    s.run = 'running'
    timer = setTimeout(() => finish(), 850)
  }
  function choose(id: string) {
    if (session.value.run !== 'waiting' || previewOnly.value || offline.value) return
    state.current.run = 'running'
    finish(id)
  }
  pending.value.forEach(checkNames)
  if (session.value.run === 'running') timer = setTimeout(() => finish(), 850)
  return { state, tab, project, channelNames, runtime, previewOnly, missingSkill, offline, running, blocked, pending, session,
    viewing, storageIssue, entry, openEntity, apply, propose, prepare, revise, dismiss, draft, reset, invalidate, send, stop, choose }
}
export type StudioModel = ReturnType<typeof useStudio>
