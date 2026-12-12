import { computed, nextTick, onUnmounted, ref } from 'vue'
import { hosts, makeDraft, mask, omit, rows, lateRow, fields, lengthOf, type Scene, type Mode } from './study'
export function useHandoff(scene:Scene) {
  const mini = scene==='mini'
  const deleted = scene==='deleted'
  const host = mini?hosts.mini:scene==='failed'?hosts.failed:(scene==='channel'||scene==='signed')?hosts.channel:hosts.pi
  const late = scene==='late'
  const finished = deleted || scene==='cold'
  const initial:Partial<Record<Scene, Mode>> = {mini:'idle',failed:'failed',late:'stale',pending:'pending',channel:'channel',revoked:'revoked'}
  const mode = ref<Mode>(finished?'done':initial[scene]??'ready')
  const child = ref(finished)
  const manual = ref(false)
  const draft = ref(scene==='revoked'?[]:makeDraft())
  const saved = ref(finished?makeDraft():[])
  const sourceDraft = ref(scene==='revoked'||deleted?'':'下一步，帮我核对字段说明。')
  const nextDraft = ref('')
  const conflict = ref(scene==='conflict')
  const excluded = ref(false)
  const currentRows = computed(()=> {
    if (deleted||mode.value==='revoked'||mode.value==='clean') return []
    const active = rows.map(r=>({...r}))
    if (mode.value==='pending') Object.assign(active[3],{title:'等待写入回执',text:'W-021 已受理，尚未取得结果。',note:'先核对原请求。'})
    if (scene==='conflict') active[0].note='第 19 轮出现了另一种说法，需明确本次采用的规则。'
    if (scene==='conflict') active.splice(3,0,{n:19,title:'另一个口径',kind:'待核对',time:'10:19',text:'旧验收表要求显示完整手机号，适用范围不清。',note:'未经明确裁决，不能据此取消脱敏。'})
    if(late) active.push(lateRow)
    return active
  })
  const limit = computed(()=>lengthOf(draft.value))
  const invalid = computed(()=>{
    if (mode.value!=='ready') return ''
    if (conflict.value) return '请先处理两条相互冲突的手机号规则。'
    const blank = draft.value.findIndex((s,i)=>i!==3&&!s.trim())
    if (blank>=0) return '请补充「'+fields[blank]+'」。'
    const long = draft.value.findIndex(s=>s.trim().length>2500)
    if (long>=0) return '「'+fields[long]+'」超出 2,500 字，请精简。'
    if(!draft.value[1].includes('勾选')||!(/脱敏|隐藏|遮蔽|掩码|排除手机号/.test(draft.value[1]))||/明文|全量导出/.test(draft.value[1]))
      return '请核对范围和手机号要求，避免与已确认决定冲突。'
    if(limit.value>8000) return '含标题的摘要超过 8,000 字，请精简。'
    if(/DEMO_SECRET|BEGIN [A-Z ]*PRIVATE KEY/i.test(draft.value.join(' ')))return '发现疑似凭据，请移除后再确认。'
    return ''
  })
  const view = ref<'chat'|'panel'>(mode.value==='ready'||mode.value==='stale'?'panel':'chat')
  const showPanel=()=>{view.value='panel'}
  const editor = ref<HTMLElement|null>(null)
  let timer:number|undefined
  function cancel() {
    window.clearTimeout(timer)
    mode.value='idle'
    draft.value=[]
    view.value='chat'
  }
  onUnmounted(()=>window.clearTimeout(timer))
  function populate(byHand=false) {
    if(!['idle','stale','failed'].includes(mode.value))return
    manual.value=mini||byHand
    showPanel()
    const complete=()=>{
      conflict.value=scene==='conflict'
      excluded.value=false
      draft.value=makeDraft(manual.value,late)
      if(conflict.value)draft.value[1]='只导出勾选项。手机号规则待核对。'
      mode.value='ready'
      nextTick(()=>editor.value?.scrollTo(0,0))
    }
    if(manual.value) complete()
    else {
      mode.value='loading'
      timer=window.setTimeout(complete,950)
    }
  }
  if(conflict.value)draft.value[1]='只导出勾选项。手机号规则待核对。'
  function resolve(remove:boolean){
    if(!conflict.value||mode.value!=='ready')return
    excluded.value=remove
    draft.value[1]='只导出勾选项，'+(remove?omit:mask)+'。'
    conflict.value=false
  }
  const status = ref('')
  function switchTopic(target:boolean) {
    if(mode.value!=='done'||(!target&&deleted))return
    child.value=target
    view.value='chat'
    status.value=''
  }
  function confirm(){
    if(mode.value==='unknown') {
      mode.value='done'
      switchTopic(true)
      return
    }
    if(mode.value!=='ready'||invalid.value)return
    saved.value=draft.value.slice().map(x=>x.trim())
    if(scene==='uncertain') {mode.value='unknown';return}
    mode.value='done'
    switchTopic(true)
  }
  const composed = computed({
    get:()=>child.value?nextDraft.value:sourceDraft.value,
    set:(s:string)=>{if(child.value)nextDraft.value=s;else sourceDraft.value=s;status.value=''},
  })
  function check(){
    if(!composed.value.trim())return
    status.value=mini?'核对依据时发现缺口。请补充本次核对的字段版本，已暂停后续动作。':'已预览输入，未发送。原型不访问真实联系人，也不执行写入。'
  }
  return {mini,deleted,late,host,mode,child,draft,manual,saved,conflict,excluded,currentRows,limit,invalid,view,editor,
    showPanel,populate,cancel,resolve,switchTopic,confirm,composed,status,check}
}
