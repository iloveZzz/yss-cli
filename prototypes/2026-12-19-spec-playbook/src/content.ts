import { Archive, ContactRound, FileDiff, ShieldOff, Sheet, Undo2, CalendarDays, FileInput, Files, FolderKey, History, Inbox, MessagesSquare, NotebookPen, PhoneCall, ScanSearch, Settings2, UserPlus, UsersRound, Waypoints, type LucideIcon } from '@lucide/vue'

export const materialIcons = {
  '来源与样本':'research', '条款原文':'spec', '业务决定':'analysis', '原型样例':'prototype',
  '实测记录':'verify', '体验意见':'note', '版本记录':'deliver',
} as const
export type Material = keyof typeof materialIcons
export const materials = Object.keys(materialIcons) as Material[]
// Each question can draw from several types of material. A receipt can stand on its own.
export const questions = [
  {name:'查依据', prompt:'这个说法从哪里来？', icon:'research', groups:['来源与样本']},
  {name:'核对约定', prompt:'谁认可了哪些条款？', icon:'spec', groups:['条款原文','业务决定']},
  {name:'看原型', prompt:'去哪里试用原型？', icon:'prototype', groups:['原型样例']},
  {name:'查实测', prompt:'当时的结果如何？', icon:'verify', groups:['实测记录','体验意见']},
] as const satisfies readonly {name:string; prompt:string; icon:string; groups:readonly Material[]}[]
export type Question = typeof questions[number]['name']
export type Clause = {
  id:string; title:string; icon:LucideIcon; body:string; ref:string; refs:string[]
  when?:string; given?:string; exception?:string; example?:boolean
}
const frs: [string,LucideIcon,string,string,string][] = [
  ['普通新增联系人',UserPlus,'员工从联系人列表新增联系人，保存成功后进入该联系人的详情页。','填入联系人姓名和可用联系方式，核对归属后保存。','保存失败时保留已输入内容，校验信息放在字段旁。'],
  ['对象归属与疑似提示',ScanSearch,'新增时核对同一联系方式下的已有对象。疑似记录只显示当前员工有权查看的字段。','按号码查找已有联系人，核对可见对象的归属。','没有查看权限时不展示对方姓名、归属和数量。'],
  ['机会状态与归档',Archive,'成单 / 丢单后保留归属与历史，默认隐藏且可显示。按权限切回普通阶段恢复待成单。删除动作采用归档保留历史，仅待成单可由有编辑资格员工归档，成单或丢单可先恢复待成单再归档。','',''],
  ['患者主管与转移',UsersRound,'主管变更后，患者与原有跟进记录保持关联，历史记录仍显示当时经办人。','有转移权限的员工可将患者转给可选范围内的新主管。','取消转移时主管和归属保持不变。'],
  ['就诊划分与历史',CalendarDays,'同一患者的不同就诊记录分别展示，保留每次就诊的时间与经办人。','选择一次就诊，查看当次材料和跟进记录。','没有就诊记录时只显示空列表。'],
  ['对象授权',FolderKey,'查看名单依照当前授权范围显示，撤销后再次打开需重新核实权限。','主管可以授予指定员工对单个对象的查阅权。','查阅授权不包含修改权限。'],
  ['资料接收与核对',Inbox,'收到的资料按原始来源保存，经办人核对归属后归入对应记录。','打开资料预览，对照来源和接收时间。','无法核实归属的文件不自动关联患者。'],
  ['资料纠正',NotebookPen,'材料纠正后以更正内容为准，保留原材料及更正说明。','按资料编号打开原记录，复核更正后的内容。','无权读取原件的人员不可通过更正记录查看原件。'],
  ['公海、线索池与交接',Waypoints,'交接记录同时保留转出方、接收方和所属对象。','在授权的线索池中领取线索并打开详情。','领取冲突时展示最新归属，避免重复分配。'],
  ['跟进与提醒',PhoneCall,'跟进记录显示经办人、联系时间及内容。提醒对象与客户归属分开。','员工为自己设置联系提醒，提醒仅本人可见。','不因跟进人变化公开私人提醒。'],
  ['正式导入',FileInput,'导入后可按来源文件核对新增的联系人和未录入的行。','预览可导入内容，确认后写入所选范围。','有误的行需保留原行号和原因。'],
  ['企微身份与好友标签',MessagesSquare,'同一联系人可以查看获准展示的企微身份及对应标签。','在联系人详情切换企微身份，核对该身份的标签。','不同身份之间的标签不混用。'],
  ['配置与历史',Settings2,'配置更新仅影响生效后的业务记录，已有记录保留当时含义。','选择生效日期查看该日期适用的配置。','无变更权限时可在获准范围内阅读。'],
]
const acs: [string,string[],string,string,string][] = [
  ['保存联系人后查看详情',['01'],'员工拥有新增和查看权限，信息校验通过。','在联系人列表新增联系人并保存。','打开新建联系人的详情页，姓名、联系方式和归属与输入一致。'],
  ['重复号码的可见范围',['01','02','06'],'同一手机号对应两条记录，员工仅获准查看其中一条。','在新增页面输入手机号，查看疑似联系人。','仅显示获准查看的联系人。隐藏记录的姓名、归属和数量均不可见。'],
  ['取消主管转移',['04'],'原主管可执行转移。','选择另一位主管，随后取消。','主管保持不变，历史跟进中的经办人保持原样。'],
  ['按就诊查看历史',['05'],'同一患者已有两次就诊记录。','选择较早一次就诊。','只展示这次就诊对应的资料及跟进内容。'],
  ['撤销单个对象的查看权',['06','07'],'员工通过授权打开了对象资料。','主管撤销授权后，员工再次打开资料。','不再展示旧资料，其他获准查阅的对象不受影响。'],
  ['核对资料更正前后的来源',['07','08'],'已收到更正资料，员工有权查阅两个版本。','打开更正说明，定位到原始材料。','可分别核对更正后的材料、原始来源及更正说明。'],
  ['并发领取同一条线索',['09'],'两人同时查看同一条可领取线索。','一人已领取，另一人在原页面再次点击领取。','仅有一人获得线索，另一人看到最新归属。'],
  ['错误行保留原始行号',['11'],'导入样本中第 3 行缺少必填字段。','预览导入结果并查看错误明细。','错误指向第 3 行并说明缺少的字段。'],
]
export const requirements:Clause[]=frs.map(([title,icon,body,when,exception],i)=>({
  id:'FR-'+String(i+1).padStart(2,'0'),title,icon,body,when,exception,
  ref:i===2?'机会状态、11 月 17 日确认':'一期 MVP · 业务范围',refs:[],example:i!==2,
}))
const caseIcons=[ContactRound, ScanSearch, Undo2, History, ShieldOff, FileDiff, UsersRound, Sheet]
export const acceptance:Clause[]=acs.map(([title,links,given,when,body],i)=>({
  id:'AC-0'+(i+1),title,icon:caseIcons[i],body,when,given,ref:'一期 MVP · 验收条件',
  refs:links.map(k=>'FR-'+k),example:true,
}))
export const clauses=[...requirements,...acceptance]
export function byId(id:string){return clauses.find(c=>c.id===id)!}
export function links(c:Clause) {
  return c.id.startsWith('FR') ? acceptance.filter(a=>a.refs.includes(c.id)) : requirements.filter(f=>c.refs.includes(f.id))
}
export const origin='wiki/scope.md'
export type Attachment={name:string; path:string; text:string}
export type RecordRow={
  id:string; group:Material; title:string; kind:string; summary:string; text:string; source:string
  day:string; version:string; actor:string; clauses:string[]; note?:string; action?:string
  related?:string[]; compareWith?:string; replay?:boolean
  sample?:{listed:number;hint:number}; files?:Attachment[]; excerpt?:boolean; raw?:string; env?:string; pair?:string
}
const report='医疗 SCRM 一期业务来源、GitLab 关联仓与 11 月 23 日新确认口径的源码级缺口盘点。'
const files:Attachment[]=[
  {name:'一期 MVP 主规格与业务来源汇总',path:origin,text:'原报告记载「一期 MVP 主规格与业务来源汇总 · 通过」。该结论适用于报告所列资料的核查。'},
  {name:'产品仓库地图与关联工程基线',path:'REPOSITORIES.md',text:'原报告记载「产品仓库地图与关联工程基线 · 通过」。仅引用报告中的记录，未重新核实外部文件。'},
]
function research(second:boolean):RecordRow{
  const code=second?'-v2':''
  return {
    id:'rep23'+code,group:'来源与样本',kind:'调研报告',title:'一期 MVP 业务来源与工程基线核查',
    summary:'核对了 4 个关联工程与 11 月 23 日的业务约定。报告列出两个资料来源，分别为一期主规格和产品仓库地图。',
    text:'已完成'+report.replace('关联仓','关联仓（pd-spec@0548080、scrm-backend@5c4ab8d、scrm-frontend@8e71b6b、scrm-frontend-mobile@25cdd15）'),
    source:'rep-scrm-mvp-research-20261123'+code,day:'2026-11-23 '+(second?'11:47':'11:45'),version:second?'报告 v2':'首份报告',actor:'产品研究组',clauses:[],
    note:'仅用作本次调研的记录，未对应单独验收。外部原件未重新核实。',files,excerpt:true,
    raw:'dfbfa87a70c1 · 215676e9d65e489610070932cbaeb42b · 05480804e9e954f57be2a7e0c8f1f0576784feca · e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  }
}
const same='在新增联系人页输入样本手机号，查看疑似联系人。'
const verify=['AC-02','FR-02','FR-06','FR-01']
export const records:RecordRow[]=[
  research(true),research(false),
  {id:'research24',group:'来源与样本',kind:'调研报告',title:'患者建档与一期 MVP 范围对照',summary:'对照主规格和患者建档说明，核对企微模拟范围。',text:'核查四仓工作树、未推送提交、业务来源与 11 月 23 日患者建档及企微模拟验收边界。',source:'rep-scrm-mvp-research-20261124-sv1',day:'2026-11-24 10:05',version:'建档核查',actor:'产品研究组',clauses:[],files:[{name:'一期 MVP 主规格与患者建档对齐说明',path:origin,text:'原报告将此材料列为建档范围的业务依据。'}],excerpt:true,note:'报告只说明核查过的范围。'},
  {id:'feedback',group:'来源与样本',kind:'走查反馈',title:'隐藏的联系人仍计入提示人数',summary:'一条反馈提到列表人数与提示不符。',text:'走查样本 A 中，普通员工可见一个联系人，主管可见两个。员工打开查重列表时只看到一行，提示却写着两人。',source:'查重走查笔记 · 样本 A',day:'2026-12-02',version:'查重样本 A',actor:'产品组',clauses:verify,note:'样本只说明这次走查。关于提示位置的建议尚无对应的业务决定。'},
  {id:'terms',group:'条款原文',kind:'验收条件',title:'重复号码的可见范围',summary:acceptance[1]!.body,text:acceptance[1]!.given+acceptance[1]!.body,source:origin+' · AC-02',day:'2026-12-03',version:'甲版',actor:'产品组',clauses:verify,compareWith:'exception',related:['handoff']},
  {id:'exception',group:'业务决定',kind:'决定摘录',title:'提示人数仅统计可查看的联系人',summary:'确认查重提示的计数范围。',text:'普通员工的查重提示只能统计该员工看得到的联系人。',source:'甲版查重范围 · 答复摘录',day:'2026-12-03',version:'甲版',actor:'业务负责人',clauses:['AC-02','FR-02'],excerpt:true,compareWith:'terms',note:'只确认提示人数的范围，不涉及提示的位置或样式。'},
  {id:'decision',compareWith:'spec',group:'业务决定',kind:'业务决定',title:'机会归档保留历史',summary:'删除机会采用归档，保留原归属与历史。',text:'仅待成单可由有编辑资格员工归档。成单或丢单可先恢复待成单再归档。',source:'机会状态 · 11 月 17 日确认',day:'2026-11-17',version:'归档约定',actor:'业务负责人',clauses:['FR-03'],excerpt:true,note:'这次答复只涉及归档条件，未对整份规格作出决定。'},
  {id:'spec',compareWith:'decision',group:'条款原文',kind:'规格正文',title:'医疗 SCRM 一期 MVP 主规格',summary:'当前查阅的正文与验收条件。',text:requirements[2]!.body,source:origin,day:'2026-12-19',version:'当前正文',actor:'产品组',clauses:['FR-03'],note:'此处摘录机会状态与归档条款。'},
  {id:'proto',replay:true,group:'原型样例',kind:'交互演示',title:'不同角色的查重结果',summary:'样例中只出现一条可查看的记录。',text:'用同一号码查重，普通员工只看到甲，主管能看到甲和乙。',source:'联系人查重演示记录',day:'2026-12-04',version:'原型 02',actor:'产品设计',clauses:verify,env:'本机模拟',note:'使用演示数据，不能证明线上访问控制有效。'},
  {id:'handoff',group:'版本记录',kind:'发送记录',title:'一期验收样本已发送',summary:'发送记录包含查重样本和验收约定。',text:'12 月 6 日向交付组提供一期验收样本和对应的条款摘录。',source:'一期交接单 06',day:'2026-12-06',version:'甲版',actor:'产品组',clauses:['AC-02'],note:'未附接收记录。'},
  {id:'impl',group:'版本记录',kind:'代码变更',title:'按授权范围过滤疑似联系人',summary:'调整联系人的检索条件和可见记录计数。',text:'检索页面仅使用授权范围内的数据计算可见数量。',source:'scrm-frontend · 查重筛选改动 13',day:'2026-12-09',version:'候选构建 13',actor:'研发组',clauses:verify,note:'仅说明候选分支改动范围。'},
  {id:'build-receipt',group:'版本记录',kind:'取用回执',title:'测试组取得查重页面候选包',summary:'测试组已取用候选构建 13。',text:'测试组已取得本次查重复验使用的前端候选构建 13。',source:'测试组 · 候选包取用回执 C13',day:'2026-12-10 09:40',version:'候选构建 13',actor:'测试组',clauses:verify,note:'只证明测试组取用了候选包。不能据此判断交付组是否收到此前的验收样本。'},
  {id:'release',group:'版本记录',kind:'发布记录',title:'查重页面已发布至隔离测试环境',summary:'测试环境已加载候选构建 13。',text:'隔离测试环境中的查重页面已更新到前端候选构建 13。',source:'查重页面 · 测试环境发布单 13',day:'2026-12-10 10:20',version:'候选构建 13',env:'隔离测试环境',actor:'工程组',clauses:verify,note:'此记录仅证明该测试环境已更新。没有主干复验或生产发布结论。'},
  {id:'receipt',group:'版本记录',kind:'接收回执',title:'一期演示资料包收件回执',summary:'接收方确认已取得演示资料包。',text:'已收到医疗 SCRM 一期主规格对应的演示资料包 B07，清单中有两份脱敏样本。',source:'演示资料 · 收件单 B07',day:'2026-12-13 15:12',version:'资料包 B07',actor:'接收组',clauses:[],note:'只确认收到这一版材料。回执未指向单条需求或验收，也未记录使用结果。'},
  {id:'restore',group:'实测记录',kind:'实测记录',title:'机会恢复后的归属与历史',summary:'恢复后，原归属和两条历史记录均保留。',text:'有编辑资格的员工将已成单机会切回普通阶段。状态恢复为待成单，原归属和两条历史记录均保留。',source:'机会样本 07 · 操作记录',day:'2026-12-12 10:24',version:'甲版',actor:'桌面测试组',clauses:['FR-03'],env:'候选构建 13',action:'显示已成单机会并恢复待成单。',note:'这次观察只覆盖恢复操作。'},
  {id:'first',related:['handoff'],sample:{listed:1,hint:2},group:'实测记录',kind:'首次实测',title:'疑似联系人数量与列表不一致',summary:'列表只展示 1 人，提示中仍出现 2 人。',text:'屏幕只列出 1 个可见联系人，顶部提示却显示「发现 2 人」。提示暴露了范围外的联系人数量。',source:'查重实测 · 样本 A / 01',day:'2026-12-08 09:15',version:'甲版',actor:'测试组',clauses:verify,env:'候选构建 12',action:same,pair:'retry'},
  {id:'retry',related:['impl','build-receipt','release','handoff'],sample:{listed:1,hint:1},group:'实测记录',kind:'原条件复验',title:'列表和数量均只显示获授权的 1 人',summary:'沿用原手机号与员工权限，显示 1 人。',text:'沿用样本 A 和普通员工账号。查重列表展示 1 人，提示也显示「发现 1 人」。未看到其他账号的归属。',source:'查重实测 · 样本 A / 02',day:'2026-12-10 16:30',version:'甲版',actor:'测试组',clauses:verify,env:'候选构建 13',action:same,pair:'first',note:'仅核对候选构建 13。主干和正式环境未在此记录中验证。'},
  {id:'review',related:['impl','release'],group:'体验意见',kind:'体验意见',title:'审阅人建议调整提示位置',summary:'疑似提示在窄屏下遮挡了归属信息。',text:'不同意当前展示方式。窄窗口下，疑似提示挡住了可见联系人的归属，需要重新排版。',source:'体验记录 · 备注 03',day:'2026-12-11 11:02',version:'甲版',actor:'指定体验人',clauses:['AC-02'],env:'候选构建 13',note:'仅代表该体验人的原始意见。'},
]
export const modes={
  reader:'需求与验收', evidence:'Playbook 全部证据', prototype:'原型与演示记录',
  links:'有链接，无演示记录', multi:'多份材料与重试', guide:'只有交互说明',
  history:'仅有历史演示', compare:'验收与复验', versions:'复验对应的版本',
  receipt:'仅有独立回执', empty:'无匹配记录', error:'来源暂不可用', summary:'只读摘要',
} as const
export type Mode=keyof typeof modes
