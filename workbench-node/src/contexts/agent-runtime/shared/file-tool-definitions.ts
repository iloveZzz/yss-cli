export function fileToolDefinitions(options: {
  host?: string; readOnly?: boolean; excerpts: boolean; workspaceFiles: boolean
}, allowFileTools: boolean) {
  const projectPath = options.host === 'mcode' ? 'projectPath' : 'path'
  const projectDir = options.host === 'mcode' ? 'projectDir' : 'dir'
  const tools: Array<Record<string, unknown>> = []
  if (options.workspaceFiles) {
    tools.push({
      name: 'home_workspace',
      description: '访问本轮关联工程。先用 select 查看目标规则，project 传目标标识，路径参数传该目标内的相对路径。edit 使用 oldText 和 newText，write 使用 content。',
      inputSchema: { type: 'object', required: ['action', 'project'], additionalProperties: false,
        properties: {
          action: { type: 'string', enum: ['select', 'list', 'read', ...(options.readOnly ? [] : ['edit', 'write'])] },
          project: { type: 'string' }, [projectPath]: { type: 'string' }, content: { type: 'string' },
          oldText: { type: 'string' }, newText: { type: 'string' },
        },
      },
    })
  }
  if (allowFileTools) {
    tools.push(
      {
        name: 'list_files',
        description: '列出工作区允许读取范围内的普通文件路径（最多 200 条）。',
        inputSchema: {
          type: 'object',
          properties: { [projectDir]: { type: 'string', description: '可选相对目录路径，默认工作区根路径' } },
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
