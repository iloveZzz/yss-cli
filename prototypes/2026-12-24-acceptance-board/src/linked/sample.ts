export const stages = ['待开始', '进行中', '等待中', '待确认', '已结束'] as const
export const actors = ['验收助手', '前端助手', '后端助手', '人工']
export const titles = { bots: '运行看板', board: '任务看板', list: '执行记录', inbox: '我的事项', scope: '需求与验收', spec: '规格' }
export type Page = keyof typeof titles
export const roles = { normal:'林舟 · 可答复', reader:'顾言 · 只读', cached:'林舟 · 数据过期' }
export const edition = '联系人与跟进 · v1.8'
export const otherEdition = '线索管理 · v2.1'
export const requirements = ['新建联系人', '联系人权限', '跟进状态', '跟进人变更', '操作记录']
export const clauses = [
  { id:1, fr:[1], text:'重复号码不能新建联系人', fact:'尚未启动验收。' },
  { id:2, fr:[1,2], text:'跨组新建和编辑受权限控制', fact:'已核对 3 个场景，跨组编辑仍待核对。' },
  { id:3, fr:[3], text:'停用状态不再出现在可选项中', fact:'已核对新建候选项，历史详情与导出范围待确认。' },
  { id:4, fr:[3], text:'历史记录保留原状态名称', fact:'仅 v1.7 有实测，v1.8 缺少详情页观察。' },
  { id:5, fr:[4], text:'跟进人变更后列表与详情一致', fact:'已核对列表和详情，返回列表仍待验证。' },
  { id:6, fr:[2], text:'受限成员能看清不可编辑原因', fact:'已交付权限提示，等待产品核对原文。' },
  { id:7, fr:[5], text:'变更日志标明操作者和发生时间', fact:'联调环境尚未恢复，现有观察不足。' },
  { id:8, fr:[4], text:'清空跟进人后焦点回到选择框', fact:'v1.8 · 桌面版 · 清空后已回焦选择框。' },
]
export const code = (id:number, kind='AC') => kind+'-'+String(id).padStart(2, '0')
export type Item = {
  id:number; title:string; actor:number; owner:string; stage:number; clause:number
  next:string; at:string; source:string; done?:number; total?:number; result?:string
}
export const items:Item[] = [
  {id:40,title:'校验重复号码',actor:0,owner:'林舟',stage:0,clause:1,next:'等待派发',at:'14:10',source:'验收安排'},
  {id:41,title:'刷新跟进人列表',actor:1,owner:'林舟',stage:1,clause:5,next:'核对返回列表后的回显',at:'14:36',source:'工程任务',done:2,total:3},
  {id:42,title:'验证跨组操作权限',actor:2,owner:'顾言',stage:1,clause:2,next:'继续验证跨组编辑',at:'14:33',source:'多 Bot 协作',done:3,total:4},
  {id:43,title:'核对已停用的跟进状态',actor:0,owner:'林舟',stage:2,clause:3,next:'等待范围确认',at:'14:39',source:'协作频道'},
  {id:48,title:'核对变更日志',actor:2,owner:'顾言',stage:2,clause:7,next:'等联调环境恢复',at:'14:23',source:'协作频道'},
  {id:44,title:'确认权限提示文案',actor:3,owner:'苏晴',stage:3,clause:6,next:'等苏晴核对文案',at:'14:16',source:'本人处理'},
  {id:45,title:'保留历史状态名称',actor:1,owner:'顾言',stage:4,clause:4,next:'已交付 · 缺本版实测',at:'14:05',source:'工程任务',result:'成功'},
  {id:47,title:'清空后回到选择框',actor:0,owner:'林舟',stage:4,clause:8,next:'本版实测通过 · 待体验',at:'13:54',source:'工程任务',result:'成功'},
  {id:60,title:'查重规则迁移',actor:3,owner:'顾言',stage:4,clause:0,next:'需求已撤回',at:'13:32',source:'个人计划',result:'取消'},
]
export const independent:Item = {id:90,title:'梳理导入失败原因',actor:1,owner:'林舟',stage:3,clause:0,next:'会话中断，核对最后回报',at:'14:29',source:'独立话题'}
export const runs = [...items.filter(t=>t.actor<3 && t.stage>0), independent]
export function byId(id:number) { return [...items,independent].find(row=>row.id===id) }
export const questions = [
  {title:'旧记录是否继续显示已停用项？', choices:['只读展示','不再显示'],hint:'仅涉及历史详情，新增候选项保持不变。'},
  {title:'导出时是否保留历史状态值？', choices:['保留原值','显示为空'],hint:'选择只答复本次询问，规格正文保持不变。'},
]
