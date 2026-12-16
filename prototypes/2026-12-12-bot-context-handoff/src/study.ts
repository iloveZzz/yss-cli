import lagoon from './assets/lagoon.webp'
import mint from './assets/mint.webp'
import grape from './assets/grape.webp'
import honey from './assets/honey.webp'
import orange from './assets/orange.webp'
export const scenes = {
  current:'当前话题 63%', auto:'自动整理', running:'运行中 52%', inventory:'批量盘点', review:'手动交接', mini:'受限续聊', conflict:'决定冲突', late:'草稿过期',
  failed:'生成失败', channel:'频道未结', signed:'频道已办结', pending:'写入待核对', revoked:'敏感撤回',
  uncertain:'确认断线', deleted:'来源已删除', cold:'重建后续办',
}
export type Scene = keyof typeof scenes
export type Mode = 'idle'|'loading'|'ready'|'stale'|'failed'|'pending'|'channel'|'revoked'|'unknown'|'done'|'clean'
export function readScene(): Scene {
  const key = location.hash.slice(1)
  return Object.hasOwn(scenes,key) ? key as Scene : 'current'
}
export const hosts = {
  current:{host:'Pi',name:'spec推进',face:lagoon,usage:'63%',detail:'660,240 / 1,048,000 tokens',fee:'未完整上报'},
  running:{host:'Pi',name:'spec推进',face:honey,usage:'52%',detail:'549,658 / 1,048,000 tokens',fee:'未完整上报'},
  auto: {host:'Pi', name:'产品助手', face:mint, usage:'31%', detail:'39,680 / 128,000 tokens', fee:'301,170 tokens'},
  pi: {host:'Pi', name:'产品助手', face:mint, usage:'92%', detail:'117,760 / 128,000 tokens', fee:'261,490 tokens'},
  mini:{host:'MiniMax Code', name:'需求助手', face:grape, usage:'78%', detail:'25,528 / 32,768 tokens', fee:'未完整上报'},
  failed:{host:'DeepSeek Harness',name:'研发助手',face:honey,usage:'未知',detail:'缺少当前模型窗口上限',fee:'未完整上报'},
  channel:{host:'Pi',name:'交付协作频道',face:orange,usage:'92%',detail:'117,760 / 128,000 tokens',fee:'261,490 tokens'},
}
export const specRows=[
  {n:1,title:'分析当前未完成的 Spec',kind:'任务目标',time:'第 1 轮',text:'已按稿面状态、确认记录和未决事项核对 29 份规格，后续按版本补查。',note:'文稿状态和工程实施结果分别核对。'},
  {n:2,title:'随诊中心暂时延期，优先处理其他就绪稿',kind:'用户决定',time:'第 2 轮',text:'随诊中心保留延期，其他就绪稿按已确认的范围处理。',note:'本次处理不改变延期条件。'},
  {n:3,title:'核对修订稿与文件记录',kind:'文件状态',time:'第 3 轮',text:'规格、索引、未决清单和来源记录共 4 份修改仍保留，未提交、未推送。',note:'这些是修改记录，不能作为提交回执。'},
  {n:4,title:'执行提交 git commit',kind:'失败回执',time:'第 4 轮',text:'两次提交均因文件访问失效被拒绝，未生成新提交。',note:'继续前核对检出、权限、文件范围和原请求，不自动重放。'}
]
export const specDraft=(manual:boolean)=>[
  '核对规格修订后的工作树状态，提交尚未成功。',
  '随诊中心保留延期，仅处理本次已确认的修订范围。',
  '专题规格、README.md、wiki/open-questions.md 和 wiki/sources.md 仍有修改。',
  '两次提交均被拒绝。重新选择工程后访问仍失效。',
  '不沿用写入批准，不覆盖并发修改，不自动重试或推送。',
  manual?'':'先核对原请求、当前检出与文件范围，再决定后续动作。'
]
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
  idle:['生成交接摘要','确认后在新话题继续，原草稿和授权不会带入。'],
  loading:['正在整理交接摘要','只读分析中，不调用工具。可以随时停止。'],
  failed:['整理超时','可用本机记录预填，或重试模型整理。'],
  channel:['还有 1 件事项未结','“导出范围复核”正等待签收。请先在原事项核对结果，交接不会转移授权。'],
  pending:['写入结果待核对','原请求 W-021 已受理，尚未取得回执。请核对原请求，不要重复写入。'],
  revoked:['当前上下文已失效','已撤回的材料和相关草稿不可用于交接。请从空白话题开始，不带入旧内容。'],
  unknown:['正在等待交接回执','连接中断，尚未确定是否已创建话题。只核对原请求 H-024，不能再次提交。'],
  clean:['已新建干净话题','没有沿用原消息、引用、交接草稿或旧批准。'],
}
