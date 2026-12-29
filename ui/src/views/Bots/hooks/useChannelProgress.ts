import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { plainChannelDraft } from '@yss/protocol/contracts/bot-channel-info'
import { clauseId, normalizeClauseId } from '@yss/protocol/spec-reader'
import type { ProgressRequest, ProgressScope } from '@yss/protocol/board-progress'
import { readBoard, readProgress, submitProgress, progressReceipt } from '@/services/acceptance-board'
import { readSpec } from '@/services/spec-reader'
import { dshReadOnlyView, dshWorkbenchView, errorMessage, expired } from '@/services/workbench'
import { controlRequest, editionControl } from '@/features/acceptance-board'
import type { useBots } from './useBots'

// Only an explicit, standalone imperative. Incidental AC mentions, replies,
// uploads, questions and ordinary chat must retain their usual semantics.
export function channelProgressCommand(text:string) {
  const match = /^(?:请(?:帮我)?|帮我)?(暂停|继续|自动推进|推进并验收|研发并验收|推进|仅验收|只验收|验收)[ \t]*(?:[《「]([^》」\n]{1,160})[》」][ \t]*)?(本版(?:未完成项|验收)?|AV-AC\d+|(?:FR|AC)(?:-[A-Z0-9]+)+)?[。！!]?$/i.exec(text.trim())
  if (!match || (!match[2] && !match[3])) return
  const [,verb,reference]=match
  const id=normalizeClauseId(match[3] ?? '本版')
  if (!id.startsWith('本版') && !clauseId.test(id)) return
  const scope:ProgressScope = id.startsWith('本版') ? {kind:'all'} :
    id.startsWith('FR-') ? {kind:'requirement', requirement:id} : {kind:'selected', clauses:[id]}
  const control=verb==='暂停' ? 'pause' as const : verb==='继续' ? 'resume' as const : undefined
  if (control && scope.kind!=='all') return
  return {scope,reference:reference?.trim(),control,verificationOnly:verb!=='研发并验收'}
}
type Candidate = {identity:string; id:string; version:string; title:string; project:string; name:string}
export function useChannelProgress(state: ReturnType<typeof useBots>, local:()=>boolean) {
  const { channelOwner, channelRoster, editor, view, selected, draftKey } = state
  const note = shallowRef('')
  const pending = shallowRef(false)
  const specId = shallowRef('')
  const project = shallowRef('')
  const choices = shallowRef<Candidate[]>([])
  let chosen:Candidate|undefined
  let request: AbortController | undefined
  function reset() {
    request?.abort()
    request = chosen = undefined
    pending.value = false
    choices.value=[]
    note.value = specId.value = project.value = ''
  }
  watch([draftKey, expired,()=>channelOwner.value?.id], reset, {flush:'sync'})
  watch(()=>editor.value?.text,()=>{if(choices.value.length){choices.value=[];note.value=''}},{flush:'sync'})
  onScopeDispose(reset)
  const command = computed(() => {
    const draft = editor.value, channel = channelOwner.value, topic = view.value?.conversation
    if (!channel || !draft || !topic || !local() || dshReadOnlyView.value || dshWorkbenchView.value ||
        expired.value || topic.archived || channel.archived || topic.id !== selected.value ||
        topic.id !== channel.currentId || topic.ownerId !== channel.id || !topic.checkout ||
        topic.contextMode === 'temporary' || topic.grant || channelRoster.summaryOnly ||
        !channelRoster.canManage || !channelRoster.canCoordinate || state.channelProject.value ||
        draftKey.value !== topic.id || !plainChannelDraft(draft) || draft.prepared || draft.previewOnly ||
        state.active.value || state.inputPending.value || state.sharedAnswers.value.length) return
    const action = channelProgressCommand(draft.text)
    return action && { ...action, channel:channel.id, conversation:topic.id, project:topic.checkout.projectId }
  })
  const label = computed(() => command.value?.control==='pause' ? '暂停本版' : command.value?.control ? '继续本版验收' :
    command.value?.verificationOnly ? '自动验收' : '研发并验收')
  async function dispatch(stillCurrent:()=>boolean, pick?:Candidate) {
    const target = command.value
    if (!target || pending.value || !stillCurrent() || (pick && !choices.value.includes(pick))) return
    const ctrl = request = new AbortController()
    let posted = false
    const current = () => {
      if (ctrl.signal.aborted) return false
      const unchanged = stillCurrent() && JSON.stringify(command.value) === JSON.stringify(target)
      if (!unchanged && !posted) note.value = '频道或草稿已变化，未派发。'
      return unchanged
    }
    pending.value = true
    choices.value=[]
    note.value = specId.value = project.value = ''
    try {
      const board = await readBoard('', ctrl.signal)
      if (!current()) return
      const channel = board.channels.find(c => c.id === target.channel && c.conversation === target.conversation)
      if (board.actor !== 'local' || !channel || channel.sync || !board.members.some(m => m.id === board.actor && m.roles.includes('manage'))) {
        note.value = '当前频道未启用本机自主推进，未派发。'
        return
      }
      const {identity}=board
      const {scope,verificationOnly,reference,control}=target
      const source=pick ?? (!reference ? chosen : undefined)
      const allowed=board.specs.filter(s=>s.project===target.project || channel.projects.includes(s.project))
      const candidates=allowed.filter(s=>
        (!reference || s.id===reference || s.title.trim()===reference) &&
        (!source || (identity===source.identity && s.id===source.id && s.project===source.project)))
      const primary = candidates.filter(s=>s.title.trim().endsWith('主规格'))
      const specs=reference || source || !primary.length ? candidates : primary
      if (!specs.length) {
        chosen=undefined
        note.value = '找不到可用的目标规格，未派发。'
        return
      }
      if (specs.length>1) {
        const options=await Promise.all(specs.map(async s=>{
          const doc=await readSpec(s.id,false,ctrl.signal)
          if (!doc.version || doc.specId!==s.id || doc.projectId!==s.project) return []
          return [{...s,identity,version:doc.version,name:board.projects.find(p=>p.id===s.project)?.name || s.project}]
        }))
        if (!current()) return
        choices.value=options.flat()
        note.value = choices.value.length ? '选择本次规格' : '未找到可核实的生效版本。'
        return
      }
      const entry=specs[0], spec=entry.id
      const doc = await readSpec(spec, false, ctrl.signal)
      if (!current()) return
      const id = scope.requirement ?? scope.clauses?.[0]
      const refs = scope.kind === 'requirement' ? doc.frs : doc.acs
      if (doc.specId !== spec || doc.projectId !== entry.project || !doc.version || (source && source.version!==doc.version) ||
          (id && (refs.filter(c => c.id === id).length !== 1 || doc.issues?.some(i => i.clauseId === id)))) {
        chosen=undefined
        note.value = '版本或条款已变化，未派发。'
        return
      }
      specId.value=spec
      project.value=entry.project
      const version=doc.version
      const progress = await readProgress(spec, version, ctrl.signal)
      if (!current()) return
      let body:ProgressRequest
      if (control) {
        const intent=editionControl(progress.runs)
        const requestBody=intent?.action===control && intent.runs.every(r=>r.config?.reviewChannel===channel.id &&
          (control==='pause' || (r.config.verificationOnly && !r.currentTarget))) && controlRequest(control,intent.runs)
        if (!requestBody) {
          note.value=intent?.runs.some(r=>r.currentTarget) ? '工程已更新，请选择「按当前 Home 验收」。' :
            '当前频道没有可直接'+(control==='pause'?'暂停':'继续验收')+'的整版委托。'
          return
        }
        body={identity,spec,version,...requestBody}
      } else body={action:'auto',identity,spec,version,channel:channel.id,scope,verificationOnly,revision:progress.preparation?.revision}
      posted = true
      const result = await submitProgress(body)
      if (ctrl.signal.aborted) return
      const description = control==='pause' ? '已停止新派发' : progressReceipt(result,true)
      note.value = [doc.title, description, result.notice].filter(Boolean).join(' · ')
      if (current()) {
        chosen={...entry,identity,version,name:entry.project}
        if (result.accepted?.length || control==='pause') state.changeDraft('')
      }
    } catch (error) {
      if (!ctrl.signal.aborted) note.value = errorMessage(error) + (posted ? ' 请核对执行记录，避免重复发起。' : ' 未派发。')
    } finally {
      if (request === ctrl) pending.value = false
    }
  }
  return { command, pending, label, note, specId, project, choices, dispatch }
}
