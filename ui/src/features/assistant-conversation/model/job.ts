import { processAction } from '@yss/protocol/contracts/bot-process.js'
import {
  jobStatusLabels,
  objectValue,
  type JobActivity,
  type JobRecord
} from '@/services/workbench-platform'

import { byteLabel } from '@/lib/file-size'
import type { WorkbenchFeedbackReceipt } from '@/hooks/useWorkbenchMotion'

export type JobPendingAction = { kind: 'question' | 'approval' | 'input'; id: number }

export interface JobExecutionFeedback {
  label: string
  terminal: boolean
  connection?: string
  pending?: JobPendingAction
  stage?: { key: string; eventId?: number; receipt?: WorkbenchFeedbackReceipt }
}

export const jobKindLabels: Record<string, string> = {
  agent: 'Agent 运行',
  localProjectTask: '本机工程任务',
  engineering: '工程操作',
  externalRefresh: '外部关联读取',
  backup: '数据备份',
  restore: '数据恢复',
  storageMaintenance: '存储维护'
}
// Older job titles contain the Spec request digest as a generated suffix.
export function jobTitle(job: JobRecord): string {
  if (job.kind === 'agent') {
    const parts = /^Spec 续办 · (.+) · [0-9a-f]{8}$/s.exec(job.title)
    if (parts) return `${parts[1]} · Spec 续办`
  }
  return job.title
}
export const activityLabels = {
  message: 'Agent 答复',
  reasoning: '推理',
  progress: '执行进度',
  user: '用户消息',
  info: '运行消息',
  command: '执行命令',
  files: '文件操作',
  tool: '文件工具',
  question: '业务提问',
  status: '状态变化',
  error: '执行异常'
}
export function commandFailureResult(row: JobActivity) {
  if (row.kind !== 'command') return
  const signal = row.terminationSignal
  if (signal) return signal.name ? `收到 ${signal.name}（${signal.number}）` : `收到信号 ${signal.number}`
  if (row.exitCode === -1) return '异常终止，信号未记录'
  if (row.exitCode != null && row.exitCode !== 0) return `退出码 ${row.exitCode}`
}
export function activityFailed(row: JobActivity) {
  return row.kind === 'error' || row.status === 'failed' || !!row.terminationSignal ||
    (row.exitCode != null && row.exitCode !== 0)
}
export function activityRunning(row: JobActivity) {
  return row.status === 'inProgress' || row.status === 'running'
}

const toolOperations: Readonly<Record<string, string>> = {
  list: '列出目录',
  search: '搜索文件',
  channel_home: '查阅频道工程',
  read: '读取文件',
  ls: '列出目录',
  list_files: '列出文件',
  grep: '搜索文件',
  find: '查找文件',
  glob: '查找文件',
  write: '写入文件',
  edit: '编辑文件',
  bash: '执行离线命令',
  command: '执行命令',
  compact: '压缩上下文',
  fetch: '读取外部资源',
  delete: '删除文件',
  move: '移动文件',
  home_workspace: 'Home 工程与规格',
  read_skill: '读取技能',
  read_project_wiki: '读取项目 Wiki',
  search_memory_and_history: '检索历史与记忆',
  inspect_bot_setup: '盘点配置',
  propose_bot_setup: '提交配置提案',
  ask_bot_question: '询问用户',
  ask_structured_input: '结构化收集卡',
  update_plan: '更新计划',
  read_word_document: '读取 Word 文档',
  write_word_document: '生成 Word 文档',
  ocr_health: '检查 OCR 审查环境',
  ocr_delegate_preview: 'OCR 预览待审范围',
  ocr_delegate_rule: 'OCR 解析生效规则',
  ocr_git_diff: '只读拉取 Git 差异',
  ocr_review: 'OCR 原生独立二审',
  cua_spreadsheet_inspect: '读取受控表格',
  cua_spreadsheet_write: '生成受控表格',
  cua_list_apps: '枚举运行应用',
  cua_list_windows: '枚举可见窗口',
  cua_get_window_state: '观测原生窗口',
  cua_capture_screenshot: '轻量截屏',
  cua_verify_state: '断言原生控件',
  cua_launch_app: '启动白名单应用',
  cua_click: '点击原生控件',
  cua_type_text: '输入文本',
  cua_set_value: '语义设值',
  cua_press_key: '发送按键',
  cua_hotkey: '发送快捷键',
  cua_scroll: '滚动窗口',
  cua_drag: '拖拽元素',
  cua_invoke_menu: '调用应用菜单',
  cua_set_window_frame: '调整窗口区域',
  cua_run_steps: '原生批量操作',
  cua_run_script: '执行原生脚本',
  cua_browser_prepare: '准备受控浏览器',
  cua_request_human_handoff: '申请人工浏览器接管',
  cua_get_browser_state: '观测隔离页面',
  cua_browser_navigate: '隔离浏览器导航',
  cua_browser_run_steps: '核验浏览器场景',
  cua_browser_click: '页面类型化点击',
  cua_browser_type: '页面类型化输入',
  cua_browser_pointer: '页面指针交互',
  cua_browser_dialog: '处理页面弹窗',
  cua_browser_set_input_files: '上传本地文件',
  cua_browser_download: '受控隔离下载',
  cua_get_guide: '查阅受控 GUI 指引',
  run_verifier: '受控验证',
  web_search: '联网搜索',
  fetch_content: '抓取网页',
  get_search_content: '读取搜索详情',
  run_subagent: '只读子代理',
  subagent: '委派子代理',
  codemode: '代码沙箱',
  tool_search: '检索扩展工具',
  lsp: '语言服务',
  mcp: 'MCP 工具'
}
export function toolOperationLabel(row: JobActivity) {
  const op = processAction(row)?.trim()
  if (!op) return undefined
  return toolOperations[op] ?? op
}

export function stepResult(row: JobActivity) {
  const failure = commandFailureResult(row)
  if (failure) return failure
  if (row.exitCode != null) return row.exitCode === 0 ? '已完成' : `退出码 ${row.exitCode}`
  const states: Record<string, string> = {
    inProgress: '执行中',
    declined: '已拒绝',
    pending: row.kind === 'tool' ? '等待执行' : '待答复',
    saving: '正在保存',
    saved: '已保存',
    ...jobStatusLabels
  }
  return states[row.status] ?? (row.status || '—')
}
function firstText(...values: unknown[]): string {
  return values.find((value): value is string => typeof value === 'string') ?? ''
}
export function resultFacts(job: JobRecord): { label: string; value: string }[] {
  const result = objectValue(job.result)
  const facts: { label: string; value: string }[] = []
  const fields = {
    root: '目标目录',
    targetPath: '保存位置',
    archivePath: job.kind === 'storageMaintenance' ? '日志归档文件' : '备份文件',
    targetVersion: '目标版本',
    diskVersion: '磁盘版本'
  }
  for (const [key, label] of Object.entries(fields)) {
    const value = result[key]
    if (typeof value === 'string' && value) facts.push({ label, value })
  }
  if (job.kind === 'backup' && !result.archivePath && typeof result.path === 'string')
    facts.push({ label: '备份文件', value: result.path })
  const transaction = objectValue(result.transaction)
  if (transaction.cleanup === 'pending' || result.cleanup === 'pending')
    facts.push({ label: '后续处理', value: '操作已记录，仍需恢复或清理事务材料。' })
  if (result.restartRequired)
    facts.push({ label: '后续处理', value: '程序已更新，重启工作台后使用新版本。' })
  if (Array.isArray(result.changes))
    facts.push({ label: '文件变化', value: `${result.changes.length} 项` })
  if (typeof result.message === 'string') facts.push({ label: '结果说明', value: result.message })
  if (Array.isArray(result.warnings)) {
    for (const warning of result.warnings) {
      const message = firstText(warning, objectValue(warning).message, objectValue(warning).reason)
      if (message) facts.push({ label: '注意事项', value: message })
    }
  }
  if (job.kind === 'storageMaintenance') {
    if (typeof result.events === 'number' && result.events > 0)
      facts.push({ label: '移除日志', value: `${result.events} 条 · ${byteLabel(result.eventBytes)}` })
    if (typeof result.blobs === 'number' && result.blobs > 0)
      facts.push({ label: '回收内容快照', value: `${result.blobs} 份 · ${byteLabel(result.blobBytes)}` })
    if (typeof result.beforeBytes === 'number' && typeof result.afterBytes === 'number') {
      facts.push({ label: '数据库体积', value: `${byteLabel(result.beforeBytes)} → ${byteLabel(result.afterBytes)}` })
    }
    if (result.compacted === true) facts.push({ label: '数据库整理', value: '已压缩' })
    const compactionError = objectValue(result.compactionError)
    if (typeof compactionError.message === 'string')
      facts.push({ label: '数据库整理未完成', value: compactionError.message })
  }
  if (job.kind === 'externalRefresh') {
    const data = objectValue(result.data)
    if (typeof data.title === 'string') facts.push({ label: '关联事项', value: data.title })
    const status = [data.state, data.status, data.conclusion].filter(
      (value) => typeof value === 'string'
    )
    if (status.length) facts.push({ label: '平台状态', value: status.join(' · ') })
  }
  return facts
}
