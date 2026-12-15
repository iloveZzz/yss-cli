import { chineseText, comparing, contrastReason, fold, missingScope, type MissingCondition } from '../../../../kernel/runtime/memory-chinese.js'

export type EvidenceStatus = 'supported'|'missing'|'conflict'|'insufficient'
export type Assessment = {
  status:EvidenceStatus
  fragments?:string[]
  reason?:string
  missing?:MissingCondition
  exception?:boolean
}
const role = /(?:[\p{Script=Han}]{0,2}(?:主管|经理|助理|总监|专员|管理员|员工|人员)|采购员|坐席|客户|经办人|车主)/u
const stage = /续签|首次跟进|再次跟进|回收|归档|响应|处理|解决|结案|保留|保存|到账|审批|审核|通过|寄出|送达|回访|签收|通知|延长|重试|作废|关闭|删除|清除|发货|付款|提醒|更新|提交|完成|过期/g
const timeQuestion = /多久|几(?:个)?(?:天|小时|月|分钟|工作日|自然日)|时限|多长时间/
const exception = /例外|除外|除.{1,15}以外|但(?:仅|不|若|须|是|该|在)?|不适用|另有|除非|仅限|禁止|不得/
const dimension = /(?:谁|几点|上限|最多|限额|限量|多少|几个|多大|费用|价格|几天|多久|时长|谁|哪里|几点|几次|几份|几条|何时)/
const relation = /(?:提交|创建|发起|申请|负责|审批|复核|审核|通知|提醒|保管|建的|的报销)/
const qualification = /(?:已|未|非|无|有|不|前|后|版|角色|员工|用户|会员|环境|主管|经理|操作|正在|当前|工作日|自然日|客户|访客|导入|导出)/

function actorMismatch(q:string, text:string) {
  if(!/谁|哪个部门|谁来/.test(q) || !relation.test(text)) return false
  const owner=q.match(/([\p{Script=Han}]{1,5}(?:主管|经理|助理|专员|员工|人员|总监|员))(?:的|提交|创建|建的|发起)/u)?.[1]
  if(!owner) return false
  const noun=owner.replace(/^(?:请问|由|对|给)/,'')
  const action=text.match(/(?:提交|创建|发起|的报销)/)
  return !!action && !text.slice(Math.max(0,action.index!-noun.length),action.index).endsWith(noun)
}

function scopeMismatch(q:string, text:string) {
  if (/丢失|遗失|遗落/.test(q) && /借出|归还/.test(text) && !/丢失|遗失|遗落/.test(text)) return '处理阶段不同'
  if (/延长|延期|续期/.test(q) && !/延长|延期|续期/.test(text)) return '缺少延期依据'
  if (/其他(?:门店|部门|工程)|跨店/.test(q) && /本店|本部门|本工程/.test(text) && !/其他|跨/.test(text)) return '业务范围不同'
  if (/谁|哪位|哪个部门/.test(q) && /审核|审批|批准|授权/.test(q) &&
      !/审核|审批|批准|授权|同意|核准|复核|签批/.test(text)) return '缺少对应职责的依据'
  if (/用几次|使用次数|使用上限/.test(q) && !/使用|可用|可刷|可扫|可操作|可访问/.test(text)) return '次数对应其他操作'
  if (/导出|导入|上传|下载/.test(q) && /几条|多少条|几份|多少份|上限|几次|多少次/.test(q) &&
      !/导出|导入|上传|下载|传输/.test(text)) return '操作对应的限额不明确'
  if (/上限|限额|容量/.test(q) && !/期限|时长|时间|多久|几天|小时|分钟/.test(q) &&
      /提前|保留|天内/.test(text) && !/上限|限额|最多|不得超过|不超过|限制|限量/.test(text)) return '时间要求不能证明数量上限'
  if (/温度|湿度|水温/.test(q)) {
    const place=q.split(/(?:温度|湿度|水温)/)[0].replace(/[的应为是要有]/g,'')
    if(place.length>=3 && !Array.from(chineseText(place).tokens).some(t=>t.isWordLike && t.word.length>=2 && text.includes(t.word))) return '测量对象不同'
  }
  if (/(?:成功|完成|通过)(?:需要|要|需)?多久/.test(q) && /(?:通过|完成|成功)后/.test(text) && !/后多久/.test(q)) return '时间对应其他业务阶段'
  if (/费(?:用)?(?:是多少|多少钱|多少|几元)/.test(q) && /免费(?:存|保|停|试|用|提供).{0,6}(?:天|小时|月|分钟)/.test(text) && !/收费|超出|元/.test(text)) return '仅说明免费时段，缺少收费依据'
  const result=contrastReason(q,text)
  if(result) return result
  if(actorMismatch(q,text)) return '提交人与办理人不符'
  if (timeQuestion.test(q)) {
    const goal=q.match(/多久(?:能|可以|才|可|会)?(通过|批准|到账|完成|送达|发货|解决|结案)/)?.[1]
    if(goal && new RegExp(goal+'后').test(text)) return '时长起算点与所问阶段不同'
    // An event before a deadline establishes the start, not the requested outcome.
    const asks=q.match(stage)??[]
    const last=asks.at(-1)
    if (last && /后|前/.test(text) && text.includes(last) &&
        new RegExp(last+'(?:完成|通过|结束)?[前后]').test(text) &&
        !new RegExp(last+'(?:完成|通过|结束)?[前后]').test(q) &&
        !/提前|到期|过期/.test(q) &&
        (text.match(stage)??[]).some(t=>t!==last)) return '时间对应其他业务阶段'
    if (/(?:期|周期)(?:是|有)?几天/.test(q) && /(?:期|周期)结束后/.test(text)) return '时间对应其他业务阶段'
    if (/导出|导入|下载|上传/.test(q) && !/保留|保存|有效|过期/.test(q) &&
        /保留|保存|有效期/.test(text)) return '时长对应其他操作'
    if (/延长|寄出|结案|到账|回访|解决|关闭|重试|再次跟进/.test(last??'') &&
        last && !text.includes(last) && (text.match(stage)??[]).length) return '缺少所问阶段的时长'
    const recipient=q.match(/(?:提醒|通知)([^，。？? ]{1,5})(?=$|[，。？? ])/ )?.[1]
    if (recipient && role.test(recipient) && !text.includes(recipient)) return '通知对象不同'
  }
}

function conflict(reason:string):Assessment {
  return {status:'conflict',reason}
}
function unsure(reason:string):Assessment {
  return {status:'insufficient',reason}
}

// Position-aware projection of an authorised original. Offsets are never taken
// from the normalized string, which may have a different UTF-16 length.
export function inspectEvidence(query:string,original:string,prompt:string,answer:string):Assessment {
  const body=original.replace(/^\[[^\]\n]*\]\s*/,'')
  const source=fold(body)
  const q=fold(query)
  const local=fold(prompt).replace(/[。？?！!].*$/,'').trim()
  const extra=fold(answer)
  const context=[q,local,extra].join(' ')
  const originalScope=local && qualification.test(local) ? local : ''
  const compare=comparing(q)||comparing(local)
  if(!compare && /(?:会员.*非会员|非会员.*会员)/.test(extra)) return unsure('适用身份仍不明确')
  const whole:Assessment={status:'supported',fragments:[body]}
  if (extra && /不确定|不知道|不清楚|尚未确认|不明|未知/.test(extra)) return unsure('补充后仍缺少适用条件')
  if (!body.trim()) return unsure('缺少原文')
  const direct=source.replace(/[。！？!?.]+$/,'')===q
  const asked=direct?'':q
  const parts=Array.from(body.matchAll(/[^。；！？;\n]+[。；！？;]?/gu),m=>m[0].trim()).filter(Boolean)
  const clauses=parts.flatMap(p=>{
    const list=p.split(/(?<=[，,])/)
    // Preserve dependent clauses and their shared subject.
    return list.length>1 && list.slice(1).some(t=>/版|会员|环境|员工|人员|(?:仓|区|部门)|上传|下载|导入|导出|咨询|成功|失败|仅|例外|禁止|由.{1,6}负责/.test(t))
      ? list : [p]
  })
  const tokens=chineseText(q).tokens.filter(t=>t.isWordLike&&t.word.length>=2)
  const affinity=(s:string)=>tokens.reduce((n,t)=>n+(s.includes(t.word)?t.word.length:0),0)
  const fields=new Set<MissingCondition>()
  const matches:{text:string;score:number;exception:boolean}[]=[]
  let refusal:string|undefined
  let unresolved=false
  for (const part of clauses) {
    const normalized=fold(part)
    const isException=exception.test(part)
    const problem=(!direct && scopeMismatch(q,normalized)) ||
      (originalScope && scopeMismatch(originalScope,normalized)) ||
      (extra && scopeMismatch(extra,normalized))
    if (problem) {
      refusal=problem
      continue
    }
    if (!direct && !compare) {
      const field=missingScope(context,normalized)
      if (field) {fields.add(field);continue}
    }
    if (clauses.length>1 && /^(?:但|除非|例外|另有|此外|其余|前者|后者)/.test(part) &&
        /其[余他]|该|上述|此类|前者|后者/.test(part)) unresolved=true
    matches.push({text:part,score:affinity(normalized),exception:isException})
  }
  if (unresolved) return unsure('例外条件指代不明确')
  // A restriction with no independently stated object must travel with
  // its parent clause. A separated prohibition may stand on its own.
  const specificBan=matches.filter(m=>m.exception && /禁止|不得|不能|不允许/.test(m.text) &&
    /(?:版|会员|环境|用户|员工|管理员)/.test(m.text) && m.score>0 &&
    /(?:禁止|不得|不能|不允许).{2,}[^，。；,.]$/.test(m.text.replace(/[。；，.!！?？]+$/,'')))
  if(!compare && !direct && specificBan.length===1 && !/其[余他]|该|上述|此类|前者|后者/.test(specificBan[0].text))
    return {status:'supported',fragments:[specificBan[0].text],exception:true}
  if (fields.size && (!matches.length || clauses.some(t=>exception.test(t)))) {
    const missing=fields.size===1?[...fields][0]:'适用条件'
    return {status:'missing',missing,reason:'缺少'+missing+'条件'}
  }
  if (!matches.length) return conflict(refusal??'适用条件不同')
  if (clauses.length<=1) return whole
  const selected=matches.filter(m=>m.exception)
  if (selected.length && !compare && !direct) {
    if(refusal||fields.size) return unsure('无法完整确定例外的适用范围')
    return {...whole,exception:true}
  }
  if(!direct && !compare && !selected.length && dimension.test(q) && matches.length>1) {
    const best=Math.max(...matches.map(m=>m.score))
    const specific=matches.filter(m=>m.score===best)
    if(best>0 && specific.length===1 && /咨询|上传|下载|导入|导出|版|会员|环境/.test(specific[0].text)
      && !/^(?:其|该|另|但|除|否则|此|上述|前者|后者)/.test(specific[0].text))
      return {status:'supported',fragments:[specific[0].text]}
  }
  if (refusal||fields.size) {
    const fitting=matches.filter(m=>m.score>0 && !/^(?:其|该|另|但|除|否则|此|上述|前者|后者)/.test(m.text))
    if (!fitting.length || fitting.some(m=>/^(?:上述|前者|后者|其余|对此|同上|分别)/.test(m.text))) return unsure('缺少可独立使用的完整分句')
    return {status:'supported',fragments:fitting.map(m=>m.text)}
  }
  if (!direct&&!compare && dimension.test(asked) && matches.length>1 &&
      matches.every(m=>m.score>0 && /版|会员|环境/.test(m.text))) return unsure('条件归属不明确')
  return whole
}
