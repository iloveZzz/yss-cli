import { compact, inert, tidy, type Operation, type UiCheck, type PageProgram } from './generated-program.js'

export type PageSource={file:string;fields:string[][]; buttons:string[]; options:string[]; labels:string[]}
const quote=/「([^「」]*)」|“([^“”]*)”|"([^"]*)"|'([^']*)'/gu
const plain=(s:string)=>s.trim().replace(/^[(（]?(?:点击|单击|按钮|输入框)?[「“"']([^」”"']+)[」”"'](?:按钮|输入框)?[)）]?$/u,'$1').trim()
const caption=(s:string)=>s.replace(/<[^>]*>/g,'').replace(/\{\{[^}]*\}\}/g,'').trim().replace(/[：:]\s*$/,'')
const xmlName=(s:string)=>s.trim().length>0 && s.length<=48 && inert(s)
const attr=(s:string,name:string)=>new RegExp('(?:^|\\s)'+name+'\\s*=\\s*["\\x27]([^"\\x27]+)["\\x27]','i').exec(s)?.[1]

// Discover literal control labels; all locators must resolve uniquely again
// in the rendered component. Never turn text from the Spec into a selector.
export function pageSource(file:string,source:string):PageSource|undefined {
  const vue=file.endsWith('.vue')
  const body=vue ? /<template(?:\s[^>]*)?>([\s\S]*)<\/template>/i.exec(source)?.[1]:source
  if (!body) return
  const html=body.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
  const labels=new Map<string,string>()
  for (const m of html.matchAll(/<label\b([^>]*)>([\s\S]{1,640}?)<\/label>/gi)) {
    const id=attr(m[1],'for')??attr(m[2],'id')
    const text=caption(m[2].split(/<(?:input|select|textarea)\b/i)[0])
    if (id && xmlName(text)) labels.set(id,text)
  }
  const fields:string[][]=[]
  for (const m of html.matchAll(/<(?:input|textarea|select)\b([^>]{0,1024})>/gi)) {
    const attributes=m[1],type=attr(attributes,'type')?.toLowerCase()
    if (type && ['hidden','file','password','submit','button','reset'].includes(type)) continue
    const outer=/<label\b[^>]*>([^<>]{1,64})$/i.exec(html.slice(Math.max(0,m.index-190),m.index))?.[1]
    const list=[labels.get(attr(attributes,'id')??''),outer && caption(outer),...['aria-label','placeholder','name','id'].map(k=>attr(attributes,k))]
    fields.push([...new Set(list.filter((x):x is string=>!!x && xmlName(x)))])
  }
  const names=(tag:string)=>[...html.matchAll(new RegExp('<'+tag+'\\b([^>]*)>([\\s\\S]{1,512}?)<\\/'+tag+'>','gi'))]
    .flatMap(m=>[attr(m[1],'aria-label')??'',caption(m[2])]).filter(xmlName)
  const buttons=names('button')
  if (!fields.length && !buttons.length || fields.length+buttons.length>120) return
  return {file,fields,buttons,options:names('option'),labels:names('h[1-4]')}
}

function splitSteps(text:string) {
  const pieces:string[]=[]
  let prev=0
  for (const m of text.matchAll(/「[^「」]*」|“[^“”]*”|"[^"]*"|'[^']*'|[，,。；;、\n]|然后|随后|再(?=点击|选择|输入|勾选|按下)|并(?=点击|选择|输入|勾选|按下)|后(?=点击|选择|输入|勾选|按下)/gu)) {
    if (/^[「“"']/.test(m[0])) continue
    pieces.push(text.slice(prev,m.index))
    prev=m.index+m[0].length
  }
  pieces.push(text.slice(prev))
  return pieces.map(tidy).filter(Boolean)
}
const equals=(a:string,b:string)=>compact(a)===compact(b)
const firstField=(page:PageSource,label:string)=>{
  const rows=page.fields.filter(list=>label ? list.some(t=>equals(t,label)) : true)
  if (rows.length!==1) return
  return label || rows[0][0] || ''
}
const fieldName=(value:string)=>plain(value.replace(/^(?:在|将|把|向|给)/,'').replace(/(?:输入框|文本框|字段|下拉框|复选框|选项)?(?:中|内|里)?$/u,'').trim())
const quoted=(value:string)=>[...value.matchAll(quote)].map(m=>m[0].slice(1,-1))

function step(raw:string,page:PageSource):Operation|undefined {
  const s=raw.replace(/^(?:用户|员工|本人|操作员)?(?:先|再|接着)?\s*/u,'')
  const click=/^(?:点(?:击)?|单击|按下|点击页面上的)\s*(.+?)\s*(?:按钮)?$/.exec(s)
  if (click) {
    const label=plain(click[1])
    if (/^(?:回车(?:键)?|Enter)$/i.test(label)) return {do:'enter',label:''}
    if (page.buttons.filter(b=>equals(b,label)).length===1) return {do:'click',label}
    return
  }
  const toggle=/^(清空|清除|勾选|取消勾选|取消选中|选中)\s*(.*)$/.exec(s)
  if (toggle) {
    const label=firstField(page,fieldName(toggle[2]))
    if (label!==undefined) return {do:toggle[1].startsWith('清')?'clear':toggle[1].startsWith('取消')?'uncheck':'check',label}
    return
  }
  const edit=/^(.*?)(输入|填写|填入|录入|选择|设置为|改为|修改为|写入)\s*(.+)$/u.exec(s)
  if (!edit) return
  let field=fieldName(edit[1])
  let v=edit[3].trim()
  const named=/^(.+?)\s*(?:为|是|[:：=])\s*(.+)$/.exec(v)
  if (!field && named && !/^[「“"']/.test(v)) {field=fieldName(named[1]);v=named[2]}
  if (!field && !/^[「“"']/.test(v)) {
    const parts=/^(.+?)\s*([「“"'].*|[-+]?\d+(?:\.\d+)?)$/.exec(v)
    if (parts && firstField(page,fieldName(parts[1]))!==undefined) {field=fieldName(parts[1]);v=parts[2]}
  }
  const label=firstField(page,field)
  if (label===undefined) return
  const value=quoted(v).length===1?v.slice(1,-1):plain(v)
  if (!inert(value) || (quoted(v).length ? quoted(v)[0]!==value || quoted(v).length!==1 :
      !/^-?\d+(?:\.\d+)?$/.test(value) && !page.options.includes(value))) return
  return {do:edit[2]==='选择'?'select':'fill',label,value}
}

function assertion(raw:string,page:PageSource):UiCheck|undefined {
  let s=raw.replace(/^(?:页面上?|界面|屏幕|结果区|列表中|系统)?(?:应当|应该|应|会)?\s*/u,'')
  const toggle=/^(.+?)(?:按钮|复选框)?\s*(?:变为|处于|为|保持|已|被)?(可用|可以点击|可点击|不可用|不可点击|禁用|置灰|启用|选中|勾选|未选中|未勾选)(?:状态)?$/.exec(s)
  if (toggle) {
    const label=plain(toggle[1])
    const checked=/选/.test(toggle[2])
    if (checked ? firstField(page,label)===undefined : !page.buttons.some(b=>equals(b,label))) return
    return {read:checked?'checked':'enabled',label,expected:!['不可用','不可点击','禁用','置灰','未选中','未勾选'].includes(toggle[2])}
  }
  const field=/^(.+?)(?:输入框|文本框|字段|下拉框)(?:的值)?\s*(?:显示|为|是|值为|变为|保留|等于|[:：=])\s*(.+)$/.exec(s)
  if (field) {
    const label=firstField(page,fieldName(field[1]))
    const value=field[2]==='空'?'':plain(field[2])
    if (label!==undefined && inert(value)) return {read:'value',label,expected:value}
    return
  }
  const count=/^(?:列表|表格|结果)(?:只|共|仅)?(?:显示|包含|有|剩余|剩下)?\s*(\d{1,3})\s*(行|条)(?:数据|记录|结果)?$/.exec(s)
  if (count) return {read:'count',label:count[2]==='行'?'表格':'列表',expected:Number(count[1])}
  const state=/^(.+?)\s*(?:应)?(可见|不可见|隐藏|消失|出现|不再显示)$/.exec(s)
  const shown=/^(不再显示|未显示|不显示|看不到|不出现|隐藏|显示|出现|看到|提示|展示|可见|包含|能看到)\s*(?:文案|内容|文字|文本|信息)?\s*(?:为|是|[:：])?\s*(.+)$/u.exec(s)
  const label=state?.[1]??shown?.[2]
  if (!label) return
  const text=plain(label)
  if (!text || !inert(text) || !(/^[「“"']/.test(label) ? quoted(label).length===1 && label.slice(1,-1)===text :
      text.length<=40 && !/(?:成功|正常|正确|符合预期|按要求)$|[「」"“”]|并且/.test(text))) return
  const visible=state?['可见','出现'].includes(state[2]):!/^不|^未|^看不|^隐藏/.test(shown![1])
  return {read:shown?.[1]==='包含'?'contains':'visible',label:text,expected:visible}
}

export function bindPage(page:PageSource,pairs:{action:string;result:string}[]):PageProgram|undefined {
  const examples:PageProgram['examples']=[]
  for (const pair of pairs) {
    let anchored=false
    const actions:Operation[]=[],checks:UiCheck[]=[]
    for (const raw of splitSteps(pair.action)) {
      const visit=/^(?:打开|进入)(.+?)(?:页面|页)$/.exec(raw)
      if (visit && page.labels.some(label=>equals(label,plain(visit[1])))) {anchored=true;continue}
      const action=step(raw,page)
      if (!action || !inert(action.label)) return
      if (action.do==='click' || action.label && (raw.includes(action.label) || raw.includes('输入框') && page.fields.length===1))
        anchored=true
      actions.push(action)
    }
    for (const s of splitSteps(pair.result)) {
      const check=assertion(s,page)
      if (!check) return
      checks.push(check)
    }
    if (!anchored || !actions.length || !checks.length || actions.length>16 || checks.length>10) return
    examples.push({actions,checks})
  }
  return {engine:'dom',file:page.file,examples}
}
