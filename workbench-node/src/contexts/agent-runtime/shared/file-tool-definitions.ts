export const HOME_FILE_ACTIONS = ['select', 'list', 'read', 'search', 'edit', 'write'] as const
export const HOME_ACTIONS = [...HOME_FILE_ACTIONS, 'run', 'stop', 'spec_list', 'spec_request'] as const
export const projectWikiDescription = '只读查阅 wiki/ 下的 Markdown。当前工程（包括当前工程本身是 Home）用 target=project。仅跨仓查阅唯一有效的产品 Home 自身 Wiki 时用 target=home。禁止访问其他兄弟仓。列目录用 list，搜索用 search 和 query，读单页用 read 和页面相对路径（如 index.md）。'

const readOptions = {
  maxChars: { type: 'integer', minimum: 1, maximum: 524288, description: '本次原文最多读取的 UTF-16 码元数，仍受共享预算限制' },
  verify: { type: 'boolean', description: '主动复核原文或写后验证时设为 true，允许有界重复读取' },
}

type HomeMode = { host?: string, readOnly?: boolean, filesOnly?: boolean }

export function homeActions({ readOnly, filesOnly }: HomeMode) {
  const actions = filesOnly ? HOME_FILE_ACTIONS : HOME_ACTIONS
  return actions.filter(action => !readOnly || !['edit', 'write', 'run'].includes(action))
}

export function homeActionHint(mode: HomeMode) {
  return '可用 action：' + homeActions(mode).join('、') + '。目录用 list，文件用 read，查内容用 search 并提供 query。首次读取省略 offset 和 digest，续读原样传上页返回的两项。'
}

export function homeInputHint(field: string | undefined, mode: HomeMode) {
  switch (field) {
    case 'query': return '请提供非空单行 query，最多 256 字符。'
    case 'maxChars': return '仅 read 可用 maxChars，请传 1 至 524288 的整数，或省略。'
    case 'limit': return '仅 read 可用 limit，请传 1 至 524288 的整数行数，或省略。'
    case 'project': return '请用 project 指定当前 Home 地图中的成员标识。'
    case 'offset':
    case 'digest': return '首次 read 省略 offset 和 digest。续读请原样传回上页的 UTF-16 偏移量和完整 digest，不要用行号。'
    default: return 'Home 工具参数' + (field ? ' ' + field + ' ' : '') + '不符合声明。' + homeActionHint(mode)
  }
}

export function homeWorkspaceDefinition(mode: HomeMode) {
  const path = mode.host === 'mcode' ? 'projectPath' : 'path'
  const description = [
    '访问本轮关联工程。project 传地图中的成员标识，' + path + ' 传工程内相对路径。每轮先 select 核对目标规则和检出。',
    homeActionHint(mode),
    'search 在指定目录或文件内按区分大小写的单行字面量查找，省略路径从工程根开始。每文件最多 3 行，总计最多 40 行。结果不完整时缩小范围。',
    mode.readOnly ? '' : '编辑前 read 目标原文。edit 用唯一的 oldText 和 newText，write 用 content。',
    mode.filesOnly ? '' : 'spec_list 查询可读的规格，spec_request 按返回的 specId 查原文、条款与证据。这两项可省略 project。已移除成员会询问恢复。',
    mode.filesOnly || mode.readOnly ? '' : 'run 用 argv 参数数组，background 为 true 时后台运行，stop 停止该成员的服务。',
  ].filter(Boolean).join('')
  return {
    name: 'home_workspace', description,
    inputSchema: {
      type: 'object', required: mode.filesOnly ? ['action', 'project'] : ['action'], additionalProperties: false,
      properties: {
        action: { type: 'string', enum: homeActions(mode) },
        project: { type: 'string', minLength: 1, maxLength: 128, description: '使用当前 Home 地图的成员标识，不填目录或仓库名' },
        [path]: { type: 'string', maxLength: 4096 },
        inventory: { type: 'boolean', description: '仅 list 盘点规格时设 true，按可见清单逐份核对本版状态' },
        query: { type: 'string', maxLength: 256, description: mode.filesOnly ? 'search 必填的非空关键词' : 'search 必填的非空关键词，或 spec_list 的筛选词' },
        ...(mode.readOnly ? {} : { oldText: { type: 'string' }, newText: { type: 'string' }, content: { type: 'string' } }),
        ...readOptions,
        limit: { type: 'integer', minimum: 1, maximum: 524288, description: '仅 read 可选，最多读取的行数，仍受上下文分页限制' },
        offset: { type: 'integer', minimum: 0, maximum: 524288, description: '文件续读用上一段返回的 UTF-16 偏移量，非行号' },
        digest: { type: 'string', pattern: '^[a-f0-9]{64}$', description: '文件续读时原样传回上页的完整 digest，首次省略' },
        ...(mode.filesOnly ? {} : { specId: { type: 'string' } }),
        ...(mode.filesOnly || mode.readOnly ? {} : { argv: { type: 'array', items: { type: 'string' } }, background: { type: 'boolean' } }),
      },
    },
  }
}

export function fileToolDefinitions(options: {
  host?: string; readOnly?: boolean; excerpts: boolean; workspaceFiles: boolean; search?: boolean
}, allowFileTools: boolean) {
  const projectPath = options.host === 'mcode' ? 'projectPath' : 'path'
  const projectDir = options.host === 'mcode' ? 'projectDir' : 'dir'
  const tools: Array<Record<string, unknown>> = []
  const search = options.excerpts && options.search !== false
  if (options.workspaceFiles) tools.push(homeWorkspaceDefinition({ ...options, filesOnly: true }))
  if (allowFileTools) {
    if (search) tools.push({
      name: 'search_files',
      description: '在允许读取的工程目录或文件中按区分大小写的单行字面量搜索。返回行号、摘录与同版 locationRef，每文件最多 3 行，共 40 行。摘录不能代替编辑前核对。',
      inputSchema: {
        type: 'object', required: ['query'], additionalProperties: false,
        properties: {
          query: { type: 'string', minLength: 1, maxLength: 256 },
          [projectDir]: { type: 'string', maxLength: 4096, description: '可选相对目录或文件，默认从工程根查询' },
        },
      },
    })
    tools.push(
      {
        name: 'list_files',
        description: '列出工作区允许读取范围内的普通文件路径（最多 200 条）。',
        inputSchema: {
          type: 'object',
          properties: {
            [projectDir]: { type: 'string', description: '可选相对目录路径，默认工作区根路径' },
            ...(options.excerpts ? { inventory: { type: 'boolean', description: '盘点规格时设 true，按可见清单逐份核对本版状态' } } : {}),
          },
        },
      },
      {
        name: 'read',
        description: options.excerpts
          ? '首次读取提供工程相对路径。续读传路径、上一段的 offset 和完整 digest。' +
            (search ? '或单独传 search_files 的 locationRef 或本轮 read 的 ref 跳读，不与 offset、digest 同用。' : '')
          : '提供工程相对路径，读取允许范围内的文本。',
        inputSchema: {
          type: 'object',
          properties: {
            [projectPath]: { type: 'string', description: '相对工作区根路径的文件路径' },
            ...(options.excerpts ? {
              ...readOptions,
              ...(search ? { locationRef: { type: 'string', pattern: '^loc_[a-f0-9]{24}$', description: '本轮当前工程内服务端返回的同版定位引用' } } : {}),
              offset: { type: 'integer', minimum: 0, description: '片段续读的起点，与 digest 同用' },
              digest: { type: 'string', pattern: '^[a-f0-9]{64}$', description: '续读时使用上一段返回的完整 SHA-256（64 位小写十六进制），首次省略' },
            } : {}),
          },
          ...(search ? {} : { required: [projectPath] }),
        },
      },
    )
    if (!options.readOnly) {
      tools.push(
        {
          name: 'edit',
          description: '对允许编辑的文件做精确唯一文本替换。修改前须读取本版匹配范围。',
          inputSchema: {
            type: 'object',
            properties: {
              [projectPath]: { type: 'string' },
              oldText: { type: 'string' },
              newText: { type: 'string' },
            },
            required: [projectPath, 'oldText', 'newText'],
          },
        },
        {
          name: 'write',
          description: '创建或覆写允许范围内的文本文件。覆写前须完整读取本版原文。',
          inputSchema: {
            type: 'object',
            properties: {
              [projectPath]: { type: 'string' },
              content: { type: 'string' },
            },
            required: [projectPath, 'content'],
          },
        },
      )
    }
  }
  return tools
}
