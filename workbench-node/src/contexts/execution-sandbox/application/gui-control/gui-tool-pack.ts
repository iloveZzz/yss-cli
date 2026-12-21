import { browserScenarioTool } from './browser-scenario.js'
import { isAbsolute, resolve } from 'node:path'
import { prototypePreviewHint } from '../../domain/gui-control-policy.js'
import type { EffectiveGuiControlPolicy } from '../../../../protocol/contracts/gui-control.js'
import type { GuiRoundBrokerParams, GuiToolDefinition } from './gui-types.js'

// Relative paths belong to the checkout, never the workbench process directory.
// The preview server independently enforces the directory and symlink rules.
export function prototypeRequest(params: GuiRoundBrokerParams, args: Record<string, unknown>) {
  if (args.prototype_file === undefined) return {}
  const file = typeof args.prototype_file === 'string' ? args.prototype_file.trim() : ''
  if (!file) return { error: '请提供非空的静态原型文件路径。' }
  if (args.url) return { error: 'prototype_file 和 url 只能指定一项。' }
  if (!params.hasBoundValidProject || !params.effectiveWorkspaceRoots.length)
    return { error: '当前未绑定可读的工程目录，无法预览本地原型。' }
  if (!params.policy.allowProjectPrototypePreview)
    return { error: '本轮未开启「允许绑定工程本地原型预览」。请检查频道的「检查原型预览授权」或助手 GUI 设置和本轮范围，勿更换路径重试。' }
  if (isAbsolute(file)) return { file }
  if (!params.checkoutRoot || file.split(/[\\/]/).includes('..'))
    return { error: '请提供相对绑定工程根目录的路径，或授权目录内的绝对路径。' }
  return { file: resolve(params.checkoutRoot, file) }
}

const INTERESTING_STATES = new Set([
  'disabled',
  'checked',
  'selected',
  'expanded',
  'invalid',
  'required',
  'focused',
  'readonly',
  'pressed',
  'busy',
])

function formatCompactStateFlags(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return ''
  const flags: string[] = []
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === true && INTERESTING_STATES.has(k)) flags.push(k)
  }
  return flags.length ? ` [${flags.join(',')}]` : ''
}

function cleanInlineText(raw: unknown, maxLen = 140): string {
  if (typeof raw !== 'string') return ''
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (!collapsed) return ''
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen)}…` : collapsed
}

/**
 * Formats a `cua-driver` `semantic_v2` (or bind-mode) `structuredContent` into a high-density,
 * 10x-15x smaller text representation while preserving every actionable `ref`, role, name, value,
 * state flag, dialog prompt, and key visible text.
 */
export function formatCompactBrowserState(structured: Record<string, unknown>, maxChars = 8_000): string {
  const lines: string[] = []
  const page = (structured.page && typeof structured.page === 'object'
    ? structured.page
    : {}) as Record<string, unknown>
  const pageTitle = cleanInlineText(page.title ?? structured.title, 100)
  const pageUrl = cleanInlineText(page.url ?? structured.url ?? structured.active_url, 200)
  const snapshotId = typeof structured.snapshot === 'string' ? structured.snapshot : ''
  const targetId = typeof structured.target_id === 'string' ? structured.target_id : ''
  const tabId = typeof structured.tab_id === 'string' ? structured.tab_id : ''

  const headerParts: string[] = []
  if (pageTitle || pageUrl) headerParts.push(`Page: ${pageTitle || '(untitled)'}${pageUrl ? ` (${pageUrl})` : ''}`)
  if (snapshotId) headerParts.push(`snapshot=${snapshotId}`)
  if (targetId) headerParts.push(`target=${targetId}`)
  if (tabId) headerParts.push(`tab=${tabId}`)
  if (headerParts.length) lines.push(headerParts.join(' | '))

  if (Array.isArray(structured.tabs) && structured.tabs.length > 0) {
    lines.push(`Tabs (${structured.tabs.length}):`)
    for (const rawTab of structured.tabs.slice(0, 12)) {
      if (!rawTab || typeof rawTab !== 'object') continue
      const t = rawTab as Record<string, unknown>
      const tid = String(t.tab_id ?? t.id ?? '')
      const tTitle = cleanInlineText(t.title, 70)
      const tUrl = cleanInlineText(t.url, 120)
      const mark = t.active ? '*' : ' '
      lines.push(` ${mark}[${tid}] ${tTitle || '(untitled)'}${tUrl ? ` (${tUrl})` : ''}`)
    }
  }

  if (structured.dialog && typeof structured.dialog === 'object') {
    const d = structured.dialog as Record<string, unknown>
    lines.push(
      `Dialog: type=${String(d.type ?? 'unknown')} id=${String(d.dialog_id ?? '')} msg=${JSON.stringify(cleanInlineText(d.message, 240))}`,
    )
  }

  const rawActionRefs = Array.isArray(structured.refs)
    ? structured.refs
    : Array.isArray(structured.action_refs)
      ? structured.action_refs
      : Array.isArray(structured.actions)
        ? structured.actions
        : []
  const seenActionNames = new Set<string>()
  if (rawActionRefs.length > 0) {
    lines.push(`Actions (${rawActionRefs.length}):`)
    for (const rawItem of rawActionRefs) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const ref = typeof item.ref === 'string' ? item.ref : ''
      const role = cleanInlineText(item.role, 32) || 'el'
      const name = cleanInlineText(item.name ?? item.label ?? item.text, 90)
      const val = cleanInlineText(item.value, 60)
      const flags = formatCompactStateFlags(item.states)
      if (name) seenActionNames.add(name)
      const parts = [ref ? `[${ref}]` : '-', role]
      if (name) parts.push(`"${name}"`)
      if (val && val !== name) parts.push(`val="${val}"`)
      lines.push(`  ${parts.join(' ')}${flags}`)
    }
  }

  const rawContentRefs = Array.isArray(structured.content_refs) ? structured.content_refs : []
  if (rawContentRefs.length > 0) {
    const contentLines: string[] = []
    const seenText = new Set<string>()
    for (const rawItem of rawContentRefs) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const item = rawItem as Record<string, unknown>
      const role = cleanInlineText(item.role, 28)
      if (role === 'rootwebarea' || role === 'generic' || role === 'form' || role === 'group') {
        const textOnly = cleanInlineText(item.name ?? item.value, 140)
        if (!textOnly) continue
      }
      const name = cleanInlineText(item.name ?? item.text, 140)
      const val = cleanInlineText(item.value, 100)
      const text = name || val
      if (!text) continue
      if (seenActionNames.has(text) && role !== 'heading' && role !== 'dialog' && role !== 'alert') continue
      const dedupeKey = `${role}:${text}`
      if (seenText.has(dedupeKey)) continue
      seenText.add(dedupeKey)
      const ref = typeof item.ref === 'string' ? `[${item.ref}] ` : ''
      const rolePrefix = role && role !== 'statictext' && role !== 'labeltext' ? `${role}: ` : ''
      contentLines.push(`  ${ref}${rolePrefix}${text}`)
    }
    if (contentLines.length > 0) {
      lines.push(`Content (${contentLines.length}):`)
      lines.push(...contentLines)
    }
  }

  if (typeof structured.continuation === 'string' && structured.continuation) {
    lines.push(`continuation=${structured.continuation} (可传 query 或 scope_ref 缩小范围)`)
  }
  if (structured.degraded === true) {
    lines.push('degraded=true')
  }

  const joined = lines.join('\n').trim()
  if (joined.length <= maxChars) return joined
  return `${joined.slice(0, maxChars)}\n... (compact browser state truncated at ${maxChars} chars; pass query or scope_ref to narrow)`
}

export function buildGuiToolDefinitions(
  policy: EffectiveGuiControlPolicy,
  opts: { driverKernelEnforcesManifest?: boolean; omitNativeDiscoveryTools?: boolean } = {},
): GuiToolDefinition[] {
  if (policy.level === 'G0') return []

  const defs: GuiToolDefinition[] = []
  if (!opts.omitNativeDiscoveryTools && policy.allowedNativeApps.length > 0) {
    defs.push(
      {
        name: 'cua_list_apps',
        description: '枚举当前运行中的非黑名单应用（敏感应用、个人浏览器与当前工作台宿主已静默剔除）。',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'cua_list_windows',
        description: '枚举当前可见非黑名单窗口（敏感应用、个人浏览器与当前工作台宿主已静默剔除）。',
        inputSchema: {
          type: 'object',
          properties: {
            app_id: { type: 'string', description: '可选应用标识过滤' },
          },
        },
      },
    )
  }
  defs.push(
    {
      name: 'cua_get_guide',
      description: '获取与当前 YSS 生效档位和十条红线严格对齐的受控 GUI 专题操作指引。',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: '专题名：overview / browser / native / vision' },
        },
      },
    },
    {
      name: 'cua_capture_screenshot',
      description: '轻量只读截屏：不拉取全量语义树，仅截取当前受控浏览器允许访问的标签页视口（或白名单原生窗口后台画面）并归档返回 yss-media://<mediaId>，便于核验画面效果或在最终回复中引用展示。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'string', enum: ['browser', 'window'], description: '截屏目标类型（G2/G3 浏览器默认 browser，G1 原生窗口默认 window）' },
          target_id: { type: 'string', description: '可选：浏览器 target_id（默认沿用本轮已绑定）' },
          tab_id: { type: 'string', description: '可选：浏览器 tab_id（默认沿用当前受控标签）' },
          window_id: { type: 'string', description: '可选：白名单原生窗口 ID' },
          app_id: { type: 'string', description: '可选：白名单原生应用标识' },
          attach_to_model: { type: 'boolean', description: '是否同时将压缩后的截图发给模型（默认 true；禁传图或纯文本模型下自动仅本机回显）' },
          reason: { type: 'string', description: '可选：截屏核验目的简述' },
        },
      },
    },
  )

  const allowNativeRead = policy.allowedNativeApps.length > 0
  if (allowNativeRead) {
    defs.push(
      {
        name: 'cua_get_window_state',
        description: '只读观测白名单内原生应用窗口的紧凑 AX 语义树，优先传 query 与 since:"latest"。',
        inputSchema: {
          type: 'object',
          properties: {
            window_id: { type: 'string' },
            app_id: { type: 'string' },
            query: { type: 'string' },
            since: { type: 'string' },
            attach_screenshot: { type: 'boolean', description: '仅在显式视觉核查时传 true' },
          },
        },
      },
      {
        name: 'cua_verify_state',
        description: '对白名单原生窗口控件执行只读状态断言（不可用于网页内容）。',
        inputSchema: {
          type: 'object',
          properties: {
            window_id: { type: 'string' },
            app_id: { type: 'string' },
            query: { type: 'string' },
            expected: { type: 'string' },
          },
          required: ['query'],
        },
      },
    )
  }

  if (policy.level === 'G2' || policy.level === 'G3') {
    if (policy.level === 'G2' && policy.allowProjectPrototypePreview && policy.browserProfileMode !== 'attach_chrome') {
      defs.push(browserScenarioTool)
    }
    defs.push(
      {
        name: 'cua_browser_prepare',
        description: prototypePreviewHint(policy) + '普通网站按本轮显式配置的连接模式（isolated_named 隔离持久化档案 / isolated_new 每次全新隔离 / 显式允许的 attach_chrome 本机 Chrome）准备并绑定受控浏览器会话，返回持久化标识、target_id、tab_id 与可操作的标签页；attach_chrome 失败绝不静默回退无状态浏览器。',
        inputSchema: {
          type: 'object',
          properties: {
            url: { type: 'string', description: '可选：计划访问的 HTTP/HTTPS 网址，附着 Chrome 时仅操作本轮新开的标签页' },
            capture_mode: {type:'string',enum:['smart','light','visual'],description:'内置浏览器按任务选择采集方式。会话手动指定优先，无权更改传图或开启完整轨迹。'},
            verify_text: { type: 'string', maxLength: 120, description: '可选：此页面应显示的非敏感固定文案，用于补充验证。' },
            ...(policy.allowProjectPrototypePreview ? {
              prototype_file: { type: 'string', description: '静态 HTML 或 prototypes/名称/index.html。内置 G2 自动识别 Vite，优先复用，通过授权后按需启动。构建产物请传 dist/index.html。' },
            } : {}),
          },
        },
      },
      {
        name: 'cua_request_human_handoff',
        description: '当受控浏览器页面停留在可由本机操作者现场完成的登录页、二维码扫码、SSO 跨域跳转、MFA、图形验证码或密码框限制时，调用本工具原地挂起本轮并弹出工作台原生人工接管卡（挂起前自动封口活跃录屏，挂起期间保持浏览器存活且 Agent 完全盲态，待操作者完成登录后复检网站访问策略后原地续跑；单轮最多 3 次）。严禁通过本工具请求放宽访问限制或切换模式。',
        inputSchema: {
          type: 'object',
          properties: {
            category: {
              type: 'string',
              enum: ['login', 'sso_redirect', 'captcha_or_mfa', 'password_field'],
              description: '准入阻塞类别：login / sso_redirect / captcha_or_mfa / password_field',
            },
            reason: { type: 'string', description: '面向操作者的简短中文阻塞说明（纯文本，不含链接）' },
            expected_url_hint: { type: 'string', description: '可选：期望登录完成后回到的业务页面提示' },
            user_action_hint: { type: 'string', description: '可选：给本机操作者的简短动作提示' },
          },
          required: ['category', 'reason'],
        },
      },
      {
        name: 'cua_get_browser_state',
        description: '读取受控浏览器当前允许访问的页面的紧凑 semantic_v2 语义树（默认高密度文本格式以节省上下文，保留全部 ref、名称、值、状态与弹窗正文；传 include_raw_json:true 可取原始 JSON）。默认自动使用本轮已绑定的 target_id 与 tab_id。',
        inputSchema: {
          type: 'object',
          properties: {
            target_id: { type: 'string', description: '可选：默认自动沿用本轮已绑定的 target_id' },
            tab_id: { type: 'string', description: '可选：默认自动沿用当前活跃 tab_id' },
            snapshot_format: { type: 'string', enum: ['semantic_v2', 'dom_refs_v1'] },
            query: { type: 'string', description: '可选：按角色/可访问名称/可见文本定向筛选语义节点' },
            scope_ref: { type: 'string', description: '可选：限定读取指定语义节点子树' },
            continuation: { type: 'string', description: '可选：翻页续读令牌' },
            include_raw_json: { type: 'boolean', description: '可选：仅在需要原始完整 JSON 结构时设为 true' },
            attach_screenshot: { type: 'boolean' },
            since_revision: {type:'string',description:'内置浏览器同范围对比上次 revision，返回变化项。旧 ref 失效后按目标重新查询。'},
            checkpoint: { type: 'boolean', description: '关键视觉状态本机留证，不自动传图' },
          },
        },
      },
      {
        name: 'cua_browser_navigate',
        description: '在受控浏览器中打开允许访问的网页或工作台受控预览 URL（默认自动注入当前已绑定的 target_id 与 tab_id；可传 observe_after:true 导航后顺带返回紧凑语义快照；禁原生 file:// 与受限网站）。',
        inputSchema: {
          type: 'object',
          properties: {
            url: { type: 'string' },
            observe_after: { type: 'boolean', description: '设为 true 时导航后自动顺带返回紧凑 semantic_v2 快照，省去额外一轮 cua_get_browser_state' },
            target_id: { type: 'string', description: '可选：默认自动沿用本轮已绑定的 target_id' },
            tab_id: { type: 'string', description: '可选：默认自动沿用当前活跃 tab_id' },
          },
          required: ['url'],
        },
      },
      {
        name: 'cua_browser_click',
        description: '在受控浏览器当前允许访问的页面点击语义元素 ref（或视口坐标 x/y）；默认自动注入当前 target_id 与 tab_id；可传 observe_after:true 点击后直接顺带返回紧凑语义快照。',
        inputSchema: {
          type: 'object',
          properties: {
            ref: { type: 'string', description: '来自 cua_get_browser_state 的页面元素 ref（如 p2:1）' },
            x: { type: 'number', description: '可选：视口 CSS 像素 X 坐标（ref 的替代项）' },
            y: { type: 'number', description: '可选：视口 CSS 像素 Y 坐标（ref 的替代项）' },
            observe_after: { type: 'boolean', description: '设为 true 时点击后自动等待并顺带返回紧凑 semantic_v2 快照' },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
        },
      },
      {
        name: 'cua_browser_type',
        description: '在隔离浏览器当前允许访问的页面向非密码输入框 ref 输入文本；默认自动注入当前 target_id 与 tab_id。',
        inputSchema: {
          type: 'object',
          properties: {
            ref: { type: 'string', description: '来自 cua_get_browser_state 的输入框 ref' },
            text: { type: 'string', description: '输入文本，单行输入框末尾加 \\n 可按回车' },
            replace: { type: 'boolean', description: 'true 时先全选清空再输入替换' },
            clear: { type: 'boolean', description: 'replace 的兼容别名' },
            mode: { type: 'string', enum: ['insert_text', 'keystrokes'] },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['ref', 'text'],
        },
      },
      {
        name: 'cua_browser_select',
        description: '在受控浏览器当前允许访问的页面无弹窗选择原生 HTML <select> 下拉框选项（按 value 或可见 label）；默认自动注入当前 target_id 与 tab_id；可传 observe_after:true 选完直接返回紧凑语义快照。',
        inputSchema: {
          type: 'object',
          properties: {
            ref: { type: 'string', description: '来自 cua_get_browser_state 的 <select> 元素 ref' },
            value: { type: 'string', description: '精确匹配选项的 value 属性' },
            label: { type: 'string', description: '精确匹配选项的可见文本 label' },
            observe_after: { type: 'boolean', description: '设为 true 时选择后自动顺带返回紧凑 semantic_v2 快照' },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['ref'],
        },
      },
      {
        name: 'cua_browser_pointer',
        description: '在隔离浏览器中执行受控指针悬停、右键、双击、滚动或拖放；默认自动注入当前 target_id 与 tab_id。',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['hover', 'right_click', 'double_click', 'scroll', 'drag'] },
            ref: { type: 'string' },
            x: { type: 'number' },
            y: { type: 'number' },
            delta_x: { type: 'number' },
            delta_y: { type: 'number' },
            destination_ref: { type: 'string' },
            to_x: { type: 'number' },
            to_y: { type: 'number' },
            input_route: { type: 'string', enum: ['trusted', 'dom_event'] },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['action'],
        },
      },
      {
        name: 'cua_browser_dialog',
        description: '检查或处理隔离浏览器原生 alert/confirm/prompt/beforeunload 对话框；先用 action:"inspect" 获取 dialog_id 与提示正文，再用该 dialog_id 执行 accept 或 dismiss。',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['inspect', 'accept', 'dismiss'] },
            dialog_id: { type: 'string', description: 'accept/dismiss 时传入 action:"inspect" 返回的 dialog_id' },
            prompt_text: { type: 'string' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['action'],
        },
      },
      {
        name: 'cua_browser_set_input_files',
        description: '向隔离浏览器文件上传控件 ref 提供 1–32 个本地常规文件（禁符号链接/目录/敏感凭据；跨工作区或非回环站点触发原轮审批卡）。',
        inputSchema: {
          type: 'object',
          properties: {
            ref: { type: 'string' },
            files: { type: 'array', items: { type: 'string' } },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['ref', 'files'],
        },
      },
      {
        name: 'cua_browser_download',
        description: '触发隔离浏览器受控下载，落盘强制锁定本轮私有媒体下载目录并受体积限额保护。',
        inputSchema: {
          type: 'object',
          properties: {
            ref: { type: 'string' },
            timeout_ms: { type: 'integer' },
            target_id: { type: 'string' },
            tab_id: { type: 'string' },
          },
          required: ['ref'],
        },
      },
      {
        name: 'cua_spreadsheet_inspect',
        description: '受控只读读取本轮下载目录、本轮暂存目录或有效工作区内的 .xlsx/.csv 文件，返回工作表列表、行号、表头与示例行预览。',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '待读取的 .xlsx 或 .csv 文件路径（来自 cua_browser_download 返回路径、本轮暂存路径或有效工作区路径）' },
            sheet_name: { type: 'string', description: '可选工作表名称，默认读取首个工作表' },
            max_rows: { type: 'integer', description: '最多返回的行数（1–100，默认 20）' },
          },
          required: ['path'],
        },
      },
      {
        name: 'cua_spreadsheet_write',
        description: '基于已下载模板（保留样式、列宽、数据验证与其他工作表）或从零生成 .xlsx/.csv 测试文件至本轮隔离暂存目录（不污染工程工作区，轮次结束后自动清理），返回可直接传给 cua_browser_set_input_files 的路径。',
        inputSchema: {
          type: 'object',
          properties: {
            output_name: { type: 'string', description: '输出文件名（如 contacts-smoke.xlsx 或 test.csv）' },
            template_path: { type: 'string', description: '可选源模板文件路径（来自 cua_browser_download 或有效工作区）；提供时原样保留模板结构并写入新行' },
            sheet_name: { type: 'string', description: '可选目标工作表名称，默认首个工作表或 Sheet1' },
            headers: { type: 'array', items: { type: 'string' }, description: '从零创建时的表头列名数组（与 template_path 互斥）' },
            rows_csv: { type: 'string', description: '待写入的数据行（标准 CSV 多行文本，每行一条记录，列之间用英文逗号分隔，含逗号的字段用双引号包裹）' },
            start_row: { type: 'integer', description: '可选起始写入行号（1 基，基于模板时默认紧接现有末行追加）' },
            mode: { type: 'string', enum: ['append', 'replace_rows'], description: '基于模板时的写入模式：append（默认，追加到末行后）或 replace_rows（从 start_row 起替换数据行）' },
          },
          required: ['output_name'],
        },
      },
    )
  }

  if (policy.level === 'G3') {
    defs.push(
      {
        name: 'cua_launch_app',
        description: '启动白名单原生应用（禁传 additional_arguments，urls 须通过网站访问策略校验）。',
        inputSchema: {
          type: 'object',
          properties: {
            bundle_id: { type: 'string', description: '推荐优先传应用 Bundle ID（如 com.apple.calculator）' },
            name: { type: 'string', description: '应用名称（仅当未传 bundle_id 时使用）' },
            urls: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      {
        name: 'cua_click',
        description: '后台点击白名单原生应用窗口内元素（默认 delivery_mode:"background"；优先传 element_token，仅在返回 background_unavailable 后可针对精确窗口单步申请 foreground）。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string', description: '来自 cua_get_window_state 的元素令牌（如 s0000002a:11）' },
            x: { type: 'number' },
            y: { type: 'number' },
            button: { type: 'string', enum: ['left', 'right', 'middle'] },
            count: { type: 'integer' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
        },
      },
      {
        name: 'cua_type_text',
        description: '后台向白名单原生窗口非密码控件输入文本。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string' },
            text: { type: 'string' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
          required: ['text'],
        },
      },
      {
        name: 'cua_set_value',
        description: '通过后台语义接口直接设置白名单原生窗口非密码控件值。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string' },
            value: { type: 'string' },
          },
          required: ['element_token', 'value'],
        },
      },
      {
        name: 'cua_press_key',
        description: '向白名单原生窗口发送单个按键（禁止退出与剪贴板组合键）。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string' },
            key: { type: 'string' },
            modifiers: { type: 'array', items: { type: 'string' } },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
          required: ['key'],
        },
      },
      {
        name: 'cua_hotkey',
        description: '向白名单原生窗口发送安全快捷键（严禁 cmd/ctrl+c/v/x 与 cmd+q）。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string' },
            keys: { type: 'array', items: { type: 'string' } },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
          required: ['keys'],
        },
      },
      {
        name: 'cua_scroll',
        description: '后台滚动白名单原生窗口。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            element_token: { type: 'string' },
            direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
            amount: { type: 'number' },
            x: { type: 'number' },
            y: { type: 'number' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
        },
      },
      {
        name: 'cua_drag',
        description: '在白名单原生窗口内执行受控拖拽（窗口局部像素坐标）。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            from_x: { type: 'number' },
            from_y: { type: 'number' },
            to_x: { type: 'number' },
            to_y: { type: 'number' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
        },
      },
      {
        name: 'cua_invoke_menu',
        description: '调用白名单原生应用安全菜单项（禁 Copy/Cut/Paste/Quit；若返回 automation_consent_required 请提示授予系统自动化权限）。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            path: { type: 'array', items: { type: 'string' }, description: '菜单路径数组（如 ["File", "New"]）' },
            delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          },
          required: ['path'],
        },
      },
      {
        name: 'cua_set_window_frame',
        description: '调整白名单原生窗口大小与位置。',
        inputSchema: {
          type: 'object',
          properties: {
            pid: { type: 'integer' },
            window_id: { type: 'integer' },
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
        },
      },
      {
        name: 'cua_run_steps',
        description: '对白名单原生窗口执行后台批处理（单批上限 64 步，遇错即停，严禁任何前台参数）。',
        inputSchema: {
          type: 'object',
          properties: {
            window_id: { type: 'string' },
            app_id: { type: 'string' },
            steps: { type: 'array', items: { type: 'object' } },
          },
          required: ['steps'],
        },
      },
    )

    if (opts.driverKernelEnforcesManifest) {
      defs.push({
        name: 'cua_run_script',
        description: '在驱动内核级强制施加匹配白名单/黑名单边界时执行原生脚本。',
        inputSchema: {
          type: 'object',
          properties: {
            app_id: { type: 'string' },
            script: { type: 'string' },
          },
          required: ['script'],
        },
      })
    }
  }

  return defs
}
