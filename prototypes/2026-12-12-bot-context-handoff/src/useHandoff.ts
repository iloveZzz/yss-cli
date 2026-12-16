import { computed, nextTick, onUnmounted, ref } from 'vue'
import { hosts, specDraft, specRows, makeDraft, mask, omit, rows, lateRow, fields, lengthOf, type Scene, type Mode } from './study'
export function useHandoff(scene:Scene) {
  const mini = scene==='mini'
  const deleted = scene==='deleted'
  const spec=scene==='current'
  const host = spec?hosts.current:scene==='running'?hosts.running:scene==='auto'?hosts.auto:mini?hosts.mini:scene==='failed'?hosts.failed:(scene==='channel'||scene==='signed')?hosts.channel:hosts.pi
  const late = scene==='late'
  const finished = deleted || scene==='cold'
  const initial:Partial<Record<Scene, Mode>> = {current:'idle',auto:'idle',running:'idle',mini:'idle',failed:'failed',late:'stale',pending:'pending',channel:'channel',revoked:'revoked'}
  const mode = ref<Mode>(finished?'done':initial[scene]??'ready')
  const child = ref(finished)
  const manual = ref(false)
  const draft = ref(scene==='revoked'?[]:makeDraft())
  const saved = ref(finished?makeDraft():[])
  const sourceDraft = ref(scene==='revoked'||deleted||spec?'':'下一步，帮我核对字段说明。')
  const nextDraft = ref('')
  const conflict = scene==='conflict'
  const phoneRule = ref<'mask'|'omit'>('mask')
  const note = ref('')
  const savedNote = ref('')
  const expanded = ref(false)
  const currentRows = computed(()=> {
    if (deleted||mode.value==='revoked'||mode.value==='clean') return []
    if(spec)return specRows
    const active = rows.map(r=>({...r}))
    if (mode.value==='pending') Object.assign(active[3],{title:'等待写入回执',text:'W-021 已受理，尚未取得结果。',note:'先核对原请求。'})
    if (scene==='conflict') active[0].note='第 19 轮出现了另一种说法，需明确本次采用的规则。'
    if (scene==='conflict') active.splice(3,0,{n:19,title:'另一个口径',kind:'待核对',time:'10:19',text:'旧验收表要求显示完整手机号，适用范围不清。',note:'未经明确裁决，不能据此取消脱敏。'})
    if(late) active.push(lateRow)
    return active
  })
  // The proposed rule is a preview. Only the labelled completion action adopts it.
  const preview=computed(()=>{
    const parts=draft.value.map(value=>value.trim())
    if(conflict && parts.length) parts[1]='只导出勾选项，'+(phoneRule.value==='omit'?omit:mask)+'。'
    return parts
  })
  const actionLabel = computed(()=>!conflict?'完成交接':phoneRule.value==='omit'?'排除并交接':'脱敏并交接')
  const payload=computed(()=>{
    const parts=preview.value.slice()
    if(parts.length && note.value.trim()) parts[4]+='\n交接备注：'+note.value.trim()
    return parts
  })
  const limit = computed(()=>lengthOf(payload.value))
  const issue = computed(()=>{
    if(mode.value!=='ready')return null
    const blank=draft.value.findIndex((s,i)=>i!==3&&!s.trim())
    if(blank>=0)return {field:blank,text:'请补充「'+fields[blank]+'」'}
    const long=payload.value.findIndex(s=>Array.from(s).length>2500)
    if(long===4 && Array.from(preview.value[4]).length<=2500)
      return {field:'note',text:'备注与约束合计超过 2,500 字，请精简'}
    if(long>=0)return {field:long,text:'「'+fields[long]+'」超过 2,500 字'}
    if(spec&&(!preview.value[1].includes('延期')||!preview.value[3].includes('拒绝')))
      return {field:preview.value[1].includes('延期')?3:1,text:'请保留延期决定和提交被拒绝的回执'}
    if(!spec&&(!preview.value[1].includes('勾选')||!(/脱敏|隐藏|遮蔽|掩码|排除手机号/.test(preview.value[1]))||/明文|全量导出/.test(preview.value[1])))
      return {field:1,text:'请核对勾选范围与手机号规则'}
    const sensitive=/DEMO_SECRET|BEGIN [A-Z ]*PRIVATE KEY/i
    const secret=preview.value.findIndex(s=>sensitive.test(s))
    if(secret>=0)return {field:secret,text:'「'+fields[secret]+'」含疑似凭据，请移除'}
    if(sensitive.test(note.value))return {field:'note',text:'备注含疑似凭据，请移除'}
    if(!spec&&/(?:^|[，。；\n])\s*(?:请|需要|改为|必须|允许)?(?:导出完整手机号|显示完整手机号|明文(?:显示|导出)手机号|手机号(?:用|按|显示|导出)?明文|取消脱敏)/.test(note.value))
      return {field:'note',text:'备注与手机号保护规则冲突'}
    if(limit.value>8000)return {field:note.value.trim()&&lengthOf(preview.value)<=8000?'note':null,text:'摘要与备注合计超过 8,000 字，请精简'}
    return null
  })
  const view = ref<'chat'|'panel'>(['idle','done'].includes(mode.value)?'chat':'panel')
  const showPanel=()=>{view.value='panel'}
  const editor = ref<HTMLElement|null>(null)
  let timer:number|undefined
  function cancel() {
    window.clearTimeout(timer)
    mode.value='idle'
    draft.value=[]
    note.value=''
    expanded.value=false
    view.value='chat'
  }
  onUnmounted(()=>window.clearTimeout(timer))
  function populate(byHand=false) {
    if(!['idle','stale','failed'].includes(mode.value))return
    manual.value=mini||byHand
    showPanel()
    const complete=()=>{
      phoneRule.value='mask'
      expanded.value=false
      note.value=''
      draft.value=spec?specDraft(manual.value):makeDraft(manual.value,late)
      mode.value='ready'
      nextTick(()=>editor.value?.scrollTo(0,0))
    }
    if(manual.value) complete()
    else {
      mode.value='loading'
      timer=window.setTimeout(complete,950)
    }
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
    if(mode.value!=='ready'||issue.value)return
    saved.value=preview.value.slice()
    savedNote.value=note.value.trim()
    expanded.value=false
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
    status.value=spec?'已预览输入，未发送。演练不执行任何 Git 操作。':mini?'核对依据时发现缺口。请补充本次核对的字段版本，已暂停后续动作。':'已预览输入，未发送。原型不访问真实联系人，也不执行写入。'
  }
  return {mini,deleted,late,host,mode,child,draft,manual,saved,conflict,phoneRule,currentRows,limit,issue,view,editor,
    showPanel,populate,cancel,expanded,preview,actionLabel,note,savedNote,switchTopic,confirm,composed,status,check}
}
