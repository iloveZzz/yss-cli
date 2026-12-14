import type { SearchEntry } from './local-index.js'
import type { MemoryCandidate, MemoryMatch, ResultGroup } from './types.js'

type Ranked = {doc:SearchEntry; score:number}
type Evidence = Ranked & {candidate?:MemoryCandidate; original:boolean}
export type Result = Evidence & {relevance:ResultGroup; matchReasons:string[]; method?:MemoryMatch}

const normalize = (text:string) => text.normalize('NFKC').toLowerCase()
const concepts = (text:string) => text
  .replace(/来宾|来访人员|访客/g,'访客').replace(/职员|雇员|员工/g,'员工')
  .replace(/线上|生产环境/g,'生产').replace(/上线/g,'发布')
  .replace(/付款|付钱|扣款/g,'支付').replace(/重试|重发|再次|重复/g,'重复')
  .replace(/幂等|去重/g,'重复').replace(/口令/g,'密码').replace(/提醒/g,'通知').replace(/报警/g,'告警')
  .replace(/审批|批准|复核/g,'审核').replace(/预订/g,'预约')
  .replace(/租约/g,'租赁合同').replace(/合约/g,'合同').replace(/项目/g,'工程')
  .replace(/wifi|wi-fi/g,'无线网络').replace(/账号/g,'账户').replace(/云盘/g,'网盘')
  .replace(/泳池|泳馆/g,'泳场').replace(/服务请求/g,'工单')
  .replace(/磁盘|存储空间/g,'存储').replace(/怎么|如何|多少|什么|哪种|需要|可以|一个|是否|能否|之前|之后|必须|应该/g,' ')

// A requested attribute needs evidence of that kind. The sign of the answer
// is deliberately unrestricted: an explicit prohibition can answer "may I?".
const numeral = '[0-9零〇一二两三四五六七八九十百千万半双]+'
const measured = (units:string) => new RegExp(numeral+'(?:个)?(?:'+units+')|不限|无限|没有上限|不限制')
// Calendar labels and ordinals do not specify elapsed time. A frequency
// (e.g. every month) answers a recurrence question, not a duration question.
const elapsedTime = new RegExp('(?<![第每])'+numeral+'(?:个)?(?:工作日|自然日|天|日|小时|分钟|秒|周|月|季|年)|即时|立即|永久|长期|不限|随时|当天|当日')
const attributes: [RegExp, RegExp, string][] = [
  [/多少钱|多少元|几元|(?:价格|价钱|单价|定价|票价|资费|费用|金额|预算|售价|押金|收费)(?:$|是|为|标准|多少|如何|几元)|(?:怎么|如何)收费|收费吗|的费用|要花多少/, /元|免费|免收|不收费|[¥$￥]|人民币|价格为|按.{1,8}计费/, '金额'],
  [/几折|折扣(?!码|券)|比例|百分之几|费率|率(?:是多少|如何|$)/, /折|比例|百分之|%|费率|成$/, '比例'],
  [/温度|水温|气温|多少度/, /温度|[水气室]温|摄氏|°|度以上|度以下/, '温度'],
  [/(?<!隔)多久(?!.*(?:一次|一回))|(?:几|多少)(?:个)?(?:工作日|自然日|天|小时|分钟|秒|周|月|季度|年)|多长时间|时长|时间.{0,3}多长|保留期|有效期多长/, elapsedTime, '时长'],
  [/隔多久|多久.*(?:一次|一回)/, /每|定期|周期|一次|按[天日月周季年]|实时|连续|间隔/, '周期'],
  [/几点|几时|时刻|营业时间|开放时间/, /[零一二两三四五六七八九十0-9][点时]|[0-9]:[0-9]|全天|随时|不限时/, '具体时间'],
  [/什么时候|何时|哪天|什么时间|时间$/, /[点日天月年周秒前后]|期末|期初|星期|早晚|立即|定期|实时|随时|一旦|当时|上午|下午|凌晨|时段|小时|分钟|[0-9]:[0-9]|期间|等到|间歇|结束|开始|时(?:需|须|应|可|结|，|。|$)/, '时间'],
  [/哪一天|日期|截止日|几号/, /日|号|天|星期|月|周|年|季度/, '日期'],
  [/周期|频率|每隔|多长时间一次/, /每|定期|周期|一次|按[天日月周季年]|实时|连续|间隔/, '频率'],
  [/哪里|哪儿|何处|地点|什么地方|哪个位置|地址是|地址在哪|在哪(?!些|种|个部门)/, /[在到至回往入处楼层区室厅站台馆柜场店部群库端页栏内外路座门园市省县街]|地址|位置|原路|线上|线下|网站|https?:/, '地点或去向'],
  [/谁|哪个部门|哪些人|负责人是|哪位|由什么人/, /[人者员师组部长科处方岗家商队司主客监生官工民]|助理|代表|导师|秘书|主管|经理|负责|系统|客户|用户|财务|法务|客服|自动|由|联系|告知|给|批准|同意|签字/, '责任人'],
  [/几[人名位]|几个人|多少[人名位]|多少个人/, measured('人|名|位|员|个[^，。；]{0,6}(?:员|者|师|工|生|人|客户|用户)'), '人数'],
  [/几次|多少次/, measured('次|回|遍'), '次数'],
  [/几(?:个(?!人)|[件台份张项条本种把只枚册组辆座套箱页节瓶封门])|多少(?:个(?!人)|[件台份张项条本种])|最大|上限|容量多少|最多几/, measured('个|件|台|份|张|项|条|本|种|类|只|枚|册|组|辆|座|次|人|名|位|兆|字|把|套|箱|页|节|瓶|封|门|[kmg]b|%'), '数量或上限'],
  [/多少(?![天日周年月人张次件份本位种小时分钟秒个元米公斤])|数量|数值/, /[0-9零一二两三四五六七八九十百千万半双]|不限|无限|免费/, '数值'],
  [/多大|多少米|尺寸|限高|宽度|重量|多少公斤/, /[兆吉千百毫厘]?[米克斤吨升]|字节|兆|[kmg]b|页|篇|像素|英寸|不限|[0-9][x×*]/, '尺寸或容量'],
  [/如何取消|怎么取消|取消流程|如何撤销/, /取消|撤销|撤回|退订/, '撤销方式'],
  [/退还|归还/, /还|退|交回|返还/, '返还方式'],
  [/保修|质保/, /保修|质保|包修/, '保修'],
  [/有效期|过期时间/, /有效|失效|过期|作废|截止|期限|到期/, '有效期'],
  [/菜单|菜谱|餐食/, /菜单|菜谱|餐食|食堂/, '餐食'],
  [/申请资格|申请条件|什么条件|什么资格|哪些条件/, /限|需|仅|才|满|必须|不得|允许|资格|条件/, '资格条件'],
  [/格式|文件类型/, /格式|类型|\b[a-z0-9]{2,8}\b/, '格式'],
  [/网址|链接(?:是什么|在哪|地址|$)|域名|url|网站地址/, /https?:|www\.|\.[a-z]{2,6}\b|网址|域名|链接/, '网络地址'],
  [/电话多少|电话是|联系方式|电话号码|联系电话/, /[0-9]{3}|电话|邮箱|热线|@/, '联系方式'],
  [/算法|加密|协议|密钥/, /算法|加密|协议|密钥|aes|tls|https|rsa/, '技术条件'],
  [/如何|怎么|怎样|方法|步骤|流程/, /[应须要需可由通过先再将把用在向给按至到经做凭带交登报取发设为]|禁止|允许|自动|幂等|不得|不能/, '操作方法'],
]

// Compare like units only. Calendar dates, ordinals and working days are not
// elapsed time. In particular, "第二天" must not become a 48-hour constraint.
function duration(text:string) {
  const match = text.match(/(?<![第每\d])(\d+|[零一二两三四五六七八九十]+)(?:个)?(小时|天|周|分钟|秒)/u)
  if (!match) return
  const [,raw,unit] = match
  const digit = (v:string) => '零一二三四五六七八九'.indexOf(v.replace('两','二'))
  const [tens,ones] = raw.split('十')
  const n = /^\d+$/.test(raw) ? Number(raw) : ones === undefined ? digit(raw) :
    (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0)
  if (n > 0) return n * ({小时:3600, 天:86400, 周:604800, 分钟:60, 秒:1}[unit]!)
}

const segmenter = new Intl.Segmenter('zh-CN',{granularity:'word'})
const roles = /访客|员工|外包人员|管理员|客户|供应商|学生|教师/
function participants(text:string) {
  // ICU may split a role into several tokens. Check the two outer
  // boundaries only, and allow overlapping matches at the next boundary.
  if (!roles.test(text)) return []
  const parts = segmenter.segment(text)
  const result:string[] = []
  for (const match of text.matchAll(new RegExp('(?=('+roles.source+'))','g'))) {
    const end = match.index + match[1].length
    if (parts.containing(match.index)?.index === match.index &&
        (end === text.length || parts.containing(end)?.index === end)) result.push(match[1])
  }
  return result
}
const facets = [
  /开发环境|测试环境|预发环境|生产(?!日期|线|商|厂)|本地环境/g,
  /基础版|企业版|个人版|专业版|免费版|标准版/g,
  /退款|退货|退票/g,
  /合同|订单|工单|申请单|发货单|账单/g,
]
function conflicting(q:string, source:string, asked:string[]) {
  if (asked.length) {
    const actors = participants(source)
    if (actors.length && !asked.some(role=>actors.includes(role))) return true
    if (asked.length === 1 && actors.length > 1 && q.startsWith(asked[0]) &&
        source.startsWith(actors[0]) && asked[0] !== actors[0]) return true
  }
  for (const facet of facets) {
    const targets = q.match(facet)
    const actual = source.match(facet)
    if (targets && actual && !targets.some(term=>actual.includes(term))) return true
  }
  for (const term of q.match(/生产|开发环境|测试环境|预发环境|访客|员工|会员|工作日|工作时间/g) ?? []) {
    const excluded = (s:string) => new RegExp('(非|不是|排除|不含|不适用[于]?|除外|除了)'+term+'|'+term+'除外').test(s)
    if (source.includes(term) && excluded(q) !== excluded(source)) return true
  }
  return false
}

function anchors(q:string, source:string) {
  const common = new Set<string>()
  for (let i=1; i<q.length; i++) {
    const pair = q.slice(i-1,i+1)
    // A role or a generic verb alone does not establish the subject.
    if (/^(员工|访客|用户|客户|公司|部门|系统|工程|使用|处理|要求|申请|操作|服务|规定|时间|管理|负责|办理|提供)$/.test(pair)) continue
    if (!/[\s的了吗呢在是能有和要几]/.test(pair) && source.includes(pair)) common.add(pair)
  }
  return common.size
}

// In a compound subject the action and its object may appear in either
// order. Do not borrow an attribute from an adjacent operation when both
// parts are already attested together in an authorised original.
function compoundSubject(q:string, rows:Evidence[]) {
  const head = q.trim().match(/^(\p{Script=Han}{2})(\p{Script=Han}{2})/u)
  if (!head || /[的在了是能要有谁]/.test(head[0])) return
  const covers = (text:string) => text.includes(head[1]) && text.includes(head[2])
  if (rows.some(row=>row.candidate && covers(concepts(normalize(row.doc.body))))) return covers
}

// In “X 的 Y”, evidence for X alone cannot establish Y. A typed
// attribute can be expressed by its value (such as an amount or date).
// For an unknown attribute require evidence of its head noun instead.
function nominalAttribute(raw:string) {
  // A copular question can ask for the same attribute as a bare noun phrase.
  const noun = raw.replace(/(?:是什么|有哪些|是哪些|是什么呢|是什么呀)$/u,'')
  const parts = noun.match(/^(.{2,})的(\p{Script=Han}{2,})$/u)
  // A-not-A predicates form yes/no questions even without a final particle.
  if (!parts || /[吗呢么几谁哪]|如何|多少|多久|能否|是否|怎样|何时|(.{1,2})[不没]\1/u.test(noun)) return
  const words = [...segmenter.segment(concepts(parts[2]))].filter(word=>word.isWordLike)
  const head = words.at(-1)?.segment
  if (!head) return
  // An event-qualified time question needs evidence of the event or
  // an actual clock time. A weekday mentioned in passing is insufficient.
  const event = parts[2].match(/^(.{2,})时间$/u)?.[1]
  const support = attributes.filter(([ask])=>ask.test(parts[2]))
    .map(([,pattern])=>new RegExp(pattern.source,'gu'))
  return (content:string, source:string) => {
    if (event && !source.includes(concepts(event)) &&
        !/[零一二两三四五六七八九十0-9][点时]|[0-9]:[0-9]|全天|随时/.test(content)) return false
    if (source.includes(head)) return true
    for (const pattern of support) {
      for (const match of content.matchAll(pattern)) {
        if (!parts[1].includes(match[0])) return true
      }
    }
    return false
  }
}

function assess(query:string, rows:Evidence[]) {
  const raw = normalize(query).replace(/[?。！!]+$/,'')
  // Interrogative phrases and time-of-day adverbs identify the requested
  // attribute. They cannot also serve as evidence for the business object.
  const q = concepts(raw).replace(/几点|几时|什么时候|哪个|哪些|哪天|多久|几天|早上|上午|中午|下午|晚上|每天|每月|每周|今天|明天|昨天/g,' ')
  const subject = q.trim().slice(0,2)
  const asked = participants(q)
  const requested = attributes.filter(([ask])=>ask.test(raw))
  const covers = requested.length ? compoundSubject(q,rows) : undefined
  const attribute = nominalAttribute(raw)
  // “X 如何做 Y” requires support for the object, independently of
  // a shared action. Do not enforce word coverage on the whole query.
  const beforeAction = raw.match(/^(.{2,}?)(?:如何|怎么|怎样)/u)?.[1]
  const object = beforeAction && concepts(beforeAction).trim()
    .replace(/^(?:请问|请教|我想知道|我想|我们|我|请)+/,'').replace(/(?:应该|可以|需要|该|要)$/,'')
  const interval = duration(raw)
  const codes = raw.match(/\b(?:v\d+(?:\.\d+)*|[a-z]+[-_]\d+|[a-z]+\d{3,})\b|[#!]\d+/g) ?? []
  const identifiers = codes.map(code=>new RegExp('(?<![a-z0-9_])'+code.replaceAll('.','\\.')+'(?![a-z0-9_]|\\.\\d)'))
  const exactOnly = /[\\/]|\b[a-f0-9]{7,40}\b/.test(raw) || [...raw].length <= 2
  const results:Result[] = []
  // Keep the original semantic neighbourhood even if its closest item fails
  // an attribute check. An unrelated runner-up must not inherit first place.
  const nearest = rows.find(r=>r.candidate?.rank === 1)?.candidate?.distance ?? Infinity
  const neighbours: (Result & {candidate:MemoryCandidate; distance:number; common:number; timed:boolean})[] = []

  for (const row of rows) {
    const {doc,original,candidate} = row
    const body = candidate && !original ? normalize(doc.body) : ''
    const alias = doc.aliases?.some(name=>normalize(name) === raw)
    const lookup = original ? doc.normalized : [body,...(doc.terms ?? []).map(normalize)].join(' ')
    const exact = original || !!candidate && candidate.source !== 'semantic' && !/[\\/]/.test(raw)
    const add = (relevance:ResultGroup, ...matchReasons:string[]) => results.push({
      ...row,relevance,matchReasons,method:relevance === 'related' ? 'related' : candidate?.source,
    })
    if (doc.memoryBaseline && !alias && identifiers.some(test=>!test.test(lookup))) continue
    if (exact) {
      const reasons = [alias ? '通过已确认的旧称定位到当前结论' : '精确命中检索词']
      if (candidate?.source === 'both') reasons.push('语义也相符')
      if (doc.experience) reasons.push('复用前须核对适用条件和排除项')
      add('primary',...reasons)
      continue
    }
    if (!candidate || candidate.source === 'exact' || exactOnly) continue
    const content = body.replace(/^\[[^\]]*\]\s*/,'')
    const source = concepts(content)
    const common = anchors(q,source)
    const {rank,distance} = candidate
    const elapsed = interval && duration(body)
    const timed = !!interval && elapsed === interval
    if (!common && !timed && (distance > 0.122 || rank > 2)) continue
    if (conflicting(q,source,asked) || (elapsed && !timed)) {
      if (common) add('related','对象、环境或时间限制不同')
      continue
    }
    if ((covers && !covers(source)) || (object && object.length >= 2 &&
        !source.includes(object) && !anchors(object,source))) {
      if (common) add('related','缺少同一对象和操作的依据')
      continue
    }
    const missing = requested.find(([,support])=>!support.test(content))
    if (missing || (attribute && !attribute(content,source))) {
      if (common) add('related','主题相关，缺少'+(missing?.[2] ?? '所问属性的')+'依据')
      continue
    }
    neighbours.push({...row,candidate,common,timed,distance,relevance:'primary',matchReasons:[],method:'semantic'})
  }

  // Compare only viable answers. Exact and alias matches keep their original
  // ordering. An equivalent explicit duration can disambiguate close topics.
  neighbours.sort((a,b)=>Number(b.timed)-Number(a.timed) || a.distance-b.distance)
  const best = neighbours[0]
  if (!best) return results
  const lead = (neighbours[1]?.distance ?? 0.145) - best.distance
  for (const n of neighbours) {
    const {distance,common,timed,candidate} = n
    // Even a separated nearest neighbour needs corroboration when the
    // absolute similarity is weak. Ignore pronouns and question particles.
    const shared = common ? 0 : new Set([...q].filter(c=>/\p{Script=Han}/u.test(c) &&
      !'在的了吗什么要能谁时有何是用到可以上中下前后去'.includes(c) && n.doc.body.includes(c))).size
    const close = distance <= 0.113 && (common || lead >= 0.006 && (distance <= 0.102 || shared >= 2))
    // Distant matches need independent support near the subject of the
    // question. A shared verb elsewhere in the sentence is not sufficient.
    const anchored = subject.length === 2 && concepts(n.doc.body).includes(subject)
    const supported = common > 0 && (distance <= 0.115 || common >= 3 && distance <= 0.12 ||
      anchored && (distance <= 0.13 && lead >= 0.012 || common >= 2 && distance <= 0.14))
    const confident = (timed ? common > 0 : (close || supported) && candidate.rank <= 4 &&
      distance - nearest <= (anchored && common >= 2 ? 0.007 : 0.003)) &&
      distance-best.distance <= 0.003 && (!best.timed || timed)
    if (confident) {
      n.matchReasons.push('同义表达与原件内容相符')
      if (timed) n.matchReasons.push('时长换算后相符')
      if (n.doc.experience) n.matchReasons.push('复用前须核对适用条件和排除项')
      results.push(n)
    } else if (common) {
      results.push({...n,relevance:'related',method:'related',matchReasons:['主题相关，现有内容不足以直接作答']})
    }
  }
  return results
}

export function rankEvidence(query:string, literal:Ranked[], memory:Map<string,MemoryCandidate> | undefined,
  documents:SearchEntry[], eligible?:(doc:SearchEntry)=>boolean) {
  const byVersion = new Map<string,Evidence>()
  for (const row of literal) byVersion.set(row.doc.fingerprint,{...row,original:true})
  if (memory && eligible) {
    const current = new Map(documents.map(doc=>[doc.fingerprint,doc]))
    for (const [version,candidate] of memory) {
      const doc = current.get(version)
      if (!doc || !eligible(doc)) continue
      const entry = byVersion.get(version) ?? {doc,score:0,original:false}
      byVersion.set(version,{...entry,candidate})
    }
  }
  const ranked = assess(query,[...byVersion.values()])
  return {primary:ranked.filter(r=>r.relevance==='primary'), related:ranked.filter(r=>r.relevance==='related')}
}
