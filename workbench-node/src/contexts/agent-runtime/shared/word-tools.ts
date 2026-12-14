/** Advertise only the Word operations and destinations available to this round. */
export function wordToolDefinitions(options: { read: boolean, write: boolean, workspaceWordOnly?: boolean }) {
  const tools: Array<Record<string, unknown>> = []
  if (options.read) {
    tools.push({
      name: 'read_word_document',
      description: options.workspaceWordOnly ? '只读解析允许目录中的 Word (.docx) 文档。'
        : '受控只读解析工作区、本轮下载目录或本轮暂存目录内的 Word (.docx) 文档，将标题、段落、表格、页眉页脚、批注与 {{占位符}} 提取为结构化 Markdown 供分析。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: options.workspaceWordOnly ? '工程内相对路径' : '工程工作区相对路径，或本轮下载/暂存目录内的 .docx 绝对路径' },
          max_chars: { type: 'integer', description: '可选最大返回字符数（1000–60000，默认 16000）' },
          include_headers_footers: { type: 'boolean', description: '是否包含页眉页脚（默认 true）' },
          include_comments: { type: 'boolean', description: '是否包含文档批注（默认 true）' },
        },
        required: ['path'],
      },
    })
  }
  if (options.write) {
    tools.push({
      name: 'write_word_document',
      description: options.workspaceWordOnly ? '根据模板或 Markdown 生成 Word (.docx) 文档，写入工程允许目录。'
        : '基于 .docx 模板（保留原样式/页眉页脚/表格，按段落替换 {{占位符}} 或追加 Markdown 内容）或从零生成标准 Word (.docx) 文档。支持写入有效工程工作区（output_target:"workspace"）或本轮隔离暂存目录（output_target:"staging"，可直接传给 cua_browser_set_input_files 上传且轮次结束自动清理）。',
      inputSchema: {
        type: 'object',
        properties: {
          output_path: { type: 'string', description: options.workspaceWordOnly ? '工程内相对路径，如 docs/report.docx' : '输出文件名（staging 模式如 report.docx）或工作区相对路径（workspace 模式如 docs/report.docx）' },
          output_target: options.workspaceWordOnly ? { type: 'string', enum: ['workspace'] }
            : { type: 'string', enum: ['staging', 'workspace'], description: '落盘目标：staging（隔离暂存，默认适合上传测试/无绑定项目）或 workspace（写入有效工程工作区）' },
          template_path: { type: 'string', description: options.workspaceWordOnly ? '工程内 .docx 模板相对路径' : '可选源 .docx 模板路径（来自工作区或本轮下载目录）' },
          replacements_json: { type: 'string', description: '可选占位符替换映射的 JSON 字符串，如 {"{{客户名称}}":"测试医院","{{日期}}":"2026-12-10"}' },
          content_markdown: { type: 'string', description: '从零生成时的 Markdown 正文（支持 # 标题、列表与 | 表格 |）' },
          append_markdown: { type: 'string', description: '基于模板时在文末追加的 Markdown 内容' },
          title: { type: 'string', description: '从零生成时的文档标题元数据' },
        },
        required: ['output_path'],
      },
    })
  }
  return tools
}
