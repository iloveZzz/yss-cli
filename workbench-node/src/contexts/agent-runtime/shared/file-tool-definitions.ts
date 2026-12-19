export const HOME_FILE_ACTIONS = ['select', 'list', 'read', 'search', 'edit', 'write'] as const
export const HOME_ACTIONS = [...HOME_FILE_ACTIONS, 'run', 'stop', 'spec_list', 'spec_request'] as const
export const projectWikiDescription = '只读查阅 wiki/ 下的 Markdown。当前工程（包括当前工程本身是 Home）用 target=project。仅跨仓查阅唯一有效的产品 Home 自身 Wiki 时用 target=home。禁止访问其他兄弟仓。列目录用 list，搜索用 search 和 query，读单页用 read 和页面相对路径（如 index.md）。'

type HomeMode = { host?: string, readOnly?: boolean, filesOnly?: boolean }

export function homeActions({ readOnly, filesOnly }: HomeMode) {
  const actions = filesOnly ? HOME_FILE_ACTIONS : HOME_ACTIONS
  return actions.filter(action => !readOnly || !['edit', 'write', 'run'].includes(action))
}

export function homeActionHint(mode: HomeMode) {
  return '可用 action：' + homeActions(mode).join('、') + '。列目录用 list，查文件内容用 search 并提供 query，分段读取用 read。续读原样传上页的 offset 和 digest。'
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
        project: { type: 'string', minLength: 1, maxLength: 128 },
        [path]: { type: 'string', maxLength: 4096 },
        inventory: { type: 'boolean', description: '仅 list 盘点规格时设 true，按可见清单逐份核对本版状态' },
        query: { type: 'string', maxLength: 256, description: mode.filesOnly ? 'search 必填的非空关键词' : 'search 必填的非空关键词，或 spec_list 的筛选词' },
        ...(mode.readOnly ? {} : { oldText: { type: 'string' }, newText: { type: 'string' }, content: { type: 'string' } }),
        offset: { type: 'integer', minimum: 0, maximum: 524288 },
        digest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        ...(mode.filesOnly ? {} : { specId: { type: 'string' } }),
        ...(mode.filesOnly || mode.readOnly ? {} : { argv: { type: 'array', items: { type: 'string' } }, background: { type: 'boolean' } }),
      },
    },
  }
}

export function fileToolDefinitions(options: {
  host?: string; readOnly?: boolean; excerpts: boolean; workspaceFiles: boolean
}, allowFileTools: boolean) {
  const projectPath = options.host === 'mcode' ? 'projectPath' : 'path'
  const projectDir = options.host === 'mcode' ? 'projectDir' : 'dir'
  const tools: Array<Record<string, unknown>> = []
  if (options.workspaceFiles) tools.push(homeWorkspaceDefinition({ ...options, filesOnly: true }))
  if (allowFileTools) {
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
        description: '首次读取只提供工程相对路径。续读时原样传入上一段返回的 offset 和完整 digest，不要猜测版本。',
        inputSchema: {
          type: 'object',
          properties: {
            [projectPath]: { type: 'string', description: '相对工作区根路径的文件路径' },
            ...(options.excerpts ? {
              offset: { type: 'integer', minimum: 0, description: '片段续读的起点，与 digest 同用' },
              digest: { type: 'string', pattern: '^[a-f0-9]{64}$', description: '续读时使用上一段返回的完整 SHA-256（64 位小写十六进制），首次省略' },
            } : {}),
          },
          required: [projectPath],
        },
      },
    )
    if (!options.readOnly) {
      tools.push(
        {
          name: 'edit',
          description: '对允许编辑的文件做精确唯一文本替换。',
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
          description: '创建或覆写允许范围内的文本文件。',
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
