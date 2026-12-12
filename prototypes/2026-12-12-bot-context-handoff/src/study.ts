import mint from './assets/mint.webp'
import grape from './assets/grape.webp'
import honey from './assets/honey.webp'
import orange from './assets/orange.webp'
export const scenes = {
  review:'审阅交接', mini:'受限续聊', conflict:'决定冲突', late:'草稿过期',
  failed:'生成失败', channel:'频道未结', signed:'频道已办结', pending:'写入待核对', revoked:'敏感撤回',
  uncertain:'确认断线', deleted:'来源已删除', cold:'重建后续办',
}
export type Scene = keyof typeof scenes
export type Mode = 'idle'|'loading'|'ready'|'stale'|'failed'|'pending'|'channel'|'revoked'|'unknown'|'done'|'clean'
export function readScene(): Scene {
  const key = location.hash.slice(1)
  return Object.hasOwn(scenes,key) ? key as Scene : 'review'
}
export const hosts = {
  pi: {host:'Pi', name:'产品助手', face:mint, usage:'92%', detail:'117,760 / 128,000 Token', fee:'261,490 Token'},
  mini:{host:'MiniMax Code', name:'需求助手', face:grape, usage:'78%', detail:'25,528 / 32,768 Token', fee:'未完整上报'},
  failed:{host:'DeepSeek Harness',name:'研发助手',face:honey,usage:'未知',detail:'缺少当前模型窗口上限',fee:'未完整上报'},
  channel:{host:'Pi',name:'交付协作频道',face:orange,usage:'92%',detail:'117,760 / 128,000 Token',fee:'261,490 Token'},
}
export const rows = [
  {n:2,title:'保留脱敏要求',kind:'用户决定',time:'09:12',text:'导出文件不能显示完整手机号，所有行都要隐藏中间四位。',note:'一直有效。之后调整的只有导出范围。'},
  {n:8,title:'导出全部筛选结果',kind:'已被替代',time:'09:36',text:'先按筛选结果全量导出。',note:'第 23 轮已明确改为仅导出勾选项。'},
  {n:15,title:'检查接口说明',kind:'工具片段',time:'10:08',text:'读取 export.md 第 86–102 行。导出范围可按选中的联系人编号传入。',note:'临时诊断日志只保留了退出状态和片段，原件已清理。此缺口不影响已确认规则。'},
  {n:21,title:'写入核对清单',kind:'执行回执',time:'10:26',text:'已写入 docs/export-check.md，记录了当时的全量方案。尚未导出联系人。',note:'该版本是修改范围前的候选稿，不能当作最终版。'},
  {n:23,title:'改为只导出勾选项',kind:'用户修订',time:'10:41',text:'这次改一下，只导出我勾选的联系人。',note:'替代第 8 轮的范围，不取消第 2 轮脱敏要求。'},
  {n:24,title:'核对变更',kind:'最新要求',time:'10:43',text:'先核对一下现在的规则，文件先别改。',note:'只做核对。后续写入仍需重新确认。'},
]
export const lateRow = {n:25,title:'新增格式要求',kind:'用户补充',time:'10:49',text:'再加一条，只核对 CSV 格式。',note:'原草稿只到第 24 轮，需重新整理。'}
export const headings = ['任务目标与当前阶段','已确认的业务决策与口径','涉及文件路径与当前状态','已尝试并排除的方案及原因','必须保留的未决约束与红线','推荐的下一步动作']
export const fields = ['目标与阶段','已确认决定','文件与状态','已排除方案','约束与未决项','下一步']
export const refs = [24,23,21,8,2,24]
export const mask='手机号隐藏中间四位'
export const omit='排除手机号处理，禁止导出或使用该字段'
export function makeDraft(manual=false, late=false) {
  return [
    '核对联系人导出规则，当前只做检查。'+(late?'仅核对 CSV 格式。':''),
    '只导出勾选项，'+mask+'。',
    'docs/export-check.md 已写入，仍是旧范围，尚未修改。',
    '全量导出已被第 23 轮的新决定替代。',
    '未获准改文件或实际导出。日志缺失不影响本次核对。',
    manual?'':'对照新范围列出差异，等用户确认后再决定是否修改。',
  ]
}
export const lengthOf = (a:string[]) => Array.from(a.map((v,i)=>'### '+(i+1)+'. '+headings[i]+'\n'+(v.trim()||['（待补充）','（无）','（无）','（无）','（无）','（待确认）'][i])).join('\n\n')).length
export const stops = {
  idle:['整理这段对话','在当前话题保留消息和未发草稿。确认交接后，再到新话题继续。'],
  loading:['正在整理交接摘要','只读分析中，不调用工具。可以随时停止。'],
  failed:['未能生成摘要','本次分析已超时，没有自动重试。可用本机记录预填，不再调用模型。'],
  channel:['还有 1 件事项未结','“导出范围复核”正等待签收。请先在原事项核对结果，交接不会转移授权。'],
  pending:['写入结果待核对','原请求 W-021 已受理，尚未取得回执。请核对原请求，不要重复写入。'],
  revoked:['当前上下文已失效','已撤回的材料和相关草稿不可用于交接。请从空白话题开始，不带入旧内容。'],
  unknown:['正在等待交接回执','连接中断，尚未确定是否已创建话题。只核对原请求 H-024，不能再次提交。'],
  clean:['已新建干净话题','没有沿用原消息、引用、交接草稿或旧批准。'],
}
