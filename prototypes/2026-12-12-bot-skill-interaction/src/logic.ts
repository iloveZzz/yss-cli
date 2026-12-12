export const scenes:Record<string,string> = {
  solo:'单聊 · 显式选技能',channel:'频道 · 自动匹配', fail:'送达失败与重试', stale:'旧版答复只读',
  text:'纯文字答复',fallback:'分析降级',project:'关联工程 · 先询问',mobile:'手机 · 兼容查看',
}
export const ages: Record<string,string>={birth:'按出生日期计算', manual:'手填年龄',both:'两者都保存'}
export const places:Record<string,string>={areas:'省市区和详细地址',line:'单行自由文本'}
export const contacts:Record<string,string>={dynamic:'随登录方式变化',mobile:'仅手机号必填',all:'手机号与邮箱均必填'}
export const needs:Record<string,string>={yes:'必填',no:'选填'}
export const priorities:Record<string,string>={birth:'以出生日期为准',manual:'以手填年龄为准'}
export const recommended={age:'birth',priority:'',place:'areas',contact:'dynamic',need:'yes',extra:'',note:''}
export type Answer=typeof recommended
export const empty=():Answer=>({age:'',priority:'',place:'',contact:'',need:'',extra:'',note:''})
export const field=(a:Answer)=>a.age==='manual'?'手填年龄':'出生日期'
export const complete=(a:Answer)=>!!(a.age && a.place && a.contact && a.need && (a.age!=='both'||(a.priority&&a.extra)))
export function summary(a:Answer) {
  return [
    ['Q4',ages[a.age]||'待答',a.age==='both'?(priorities[a.priority]||'优先级待答'):''],
    ['Q5',places[a.place]||'待答'],
    ['Q6',contacts[a.contact]||'登录信息待答',a.age?field(a)+(needs[a.need]||'待答'):'',a.age==='both'?'手填年龄'+(needs[a.extra]||'待答'):''],
  ].map(row=>row.filter(Boolean).join(' · '))
}
export function clauses(a:Answer) {
  const manual=a.age==='manual', both=a.age==='both'
  const rule=!a.age?'录入方式待选择。':manual?'由本人填写年龄，系统不按生日更新。':both?'可同时填写年龄与出生日期，'+(priorities[a.priority]||'冲突时的取值待决定')+'。':'按出生日期计算周岁，年龄只读。'
  const edit=(!a.age?'年龄录入规则待定':manual?'本人可改年龄':both?'本人可改出生日期和年龄':'本人可改出生日期，不能直接修改年龄')+'。'+(a.place==='areas'?'地址按省、市、区和详细地址分别维护。':a.place?'本人可整行编辑地址。':'地址结构待定。')
  const ac=!a.age?'选择年龄来源后，可对照生日当天的预期结果。':manual?'本人填入 25 岁，生日当天仍为 25 岁，可改成 26 岁。':both?
    (a.priority?'按生日算得 25 岁，手填 26 岁时显示 '+(a.priority==='birth'?'25':'26')+' 岁。':'两者不一致时应显示哪个值？'):'生日当天由 25 岁变为 26 岁，无手填年龄入口。'
  const validation=(a.contact==='dynamic'?'作为登录方式的联系方式必填':contacts[a.contact]||'登录信息待答')+'。'+(a.age?field(a)+(needs[a.need]||'的必填性待定')+'。':'')+(both?'手填年龄'+(needs[a.extra]||'的必填性待定')+'。':'')
  return {rule,edit,ac,validation}
}
export type Insight={key:string,title:string,source:string,body:string,tone?:string}
export function insights(a:Answer,resolved:boolean,focus:string):Insight[]{
  const c=clauses(a)
  const all:Insight[]=[
    {key:'conflict',title:resolved?'冲突已在候选稿中修订':'原稿存在矛盾',source:'R2 · R4 · 验收',tone:resolved?'ok':'warn',body:resolved?'年龄录入、本人可改字段与验收示例已按同一次答复对齐。':'R2 写明年龄只读，R4 和验收却允许本人直接编辑年龄。'},
    {key:'age',title:'年龄录入',source:'Q4 → R2',body:c.rule},
    {key:'edit',title:'可编辑范围',source:'Q4、Q5 → R4',body:c.edit},
    {key:'required',title:'首次保存',source:'Q6 → R5',body:c.validation},
    {key:'test',title:'验证这个选择',source:'Q4 → AC-年龄',body:c.ac},
  ]
  if(a.age==='both'&&!a.priority) all.splice(1,0,{key:'more',title:'新问题',source:'Q4.1',body:'手填年龄和计算结果不同，需要选定显示依据。',tone:'warn'})
  if(focus==='pending'){
    const todo:Insight[]=[]
    if(!a.age)todo.push({key:'age',title:'年龄来源',source:'Q4',body:'选择计算、手填或同时保存。'})
    if(a.age==='both'&&!a.priority)todo.push(all.find(i=>i.key==='more')!)
    if(!a.place)todo.push({key:'edit',title:'地址结构',source:'Q5',body:'选定分开录入或单行地址。'})
    const missing=[!a.contact?'登录信息':'',a.age&&!a.need?field(a):'',a.age==='both'&&!a.extra?'手填年龄':''].filter(Boolean)
    if(missing.length)todo.push({key:'required',title:'首次保存',source:'Q6',body:'还需决定'+missing.join('、')+'的必填规则。'})
    return todo.length?todo:[{key:'done',title:'本组没有缺项',source:'Q4～Q6',body:'是否已生效以话题中的答复回执为准。',tone:'ok'}]
  }
  const order=focus==='test'?['test','required','edit']:focus==='age'?['age','more','required','conflict','test']:all.map(r=>r.key)
  return order.flatMap(k=>all.filter(r=>r.key===k))
}
