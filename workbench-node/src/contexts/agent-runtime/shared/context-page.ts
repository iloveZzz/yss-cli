export type ContextExcerpt = {
  tool: string
  total: number
  start: number
  end: number
  kind: 'file' | 'changed' | 'excerpt'
  previousDigest?: string
  digest?: string
  path?: string
}

/** This is a conservative character budget for one result, never reported as measured token usage. */
export function resultBudget(watermark?: { used: number | null; size: number | null } | null) {
  if (watermark?.used == null || !watermark.size) return 12_000
  const room = watermark.size - watermark.used - Math.max(2048, Math.ceil(watermark.size / 10))
  return Math.min(16_000, Math.max(800, Math.floor(room / 2)))
}

function boundary(value: string, index: number) {
  const code = value.charCodeAt(index)
  return code >= 0xdc00 && code <= 0xdfff ? index - 1 : index
}

export function filePage(value: string, path: string, digest: string, args: Record<string, unknown>, limit: number) {
  const start = args.offset ?? 0
  const total = value.length
  if (args.digest != null && (typeof args.digest !== 'string' || !/^[a-f0-9]{64}$/.test(args.digest)))
    return { error: 'invalid_input', text: '首次读取请省略 digest 和 offset。续读请原样提供上一段返回的 offset 与完整 64 位小写 SHA-256 digest。' }
  if (args.digest != null && args.digest !== digest) {
    return {
      error: 'concurrent_change',
      text: `文件版本已变化，原版本 ${args.digest} 不可续读，当前 digest=${digest}。请重新核对，不能拼接旧片段。`,
      event: {
        tool: 'read',
        kind: 'changed',
        path,
        digest,
        previousDigest: args.digest,
        total,
        start: 0,
        end: 0,
      } as const,
    }
  }
  if (
    typeof start !== 'number' ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    (start !== 0 && (start >= total || args.digest == null || start !== boundary(value, start)))
  ) {
    return { error: 'invalid_input', text: '请使用上一段返回的 offset 和 digest 续读。' }
  }
  if (start === 0 && total <= limit) return { text: value }
  const end = boundary(value, Math.min(total, start + limit))
  const next = end < total ? `续读请用同一路径、offset=${end} 和本次 digest` : '已到末尾'
  return {
    text: `[文件片段 ${JSON.stringify(path)} · UTF-16 [${start},${end}) / ${total} · digest=${digest} · ${next}。禁止以片段覆盖原件]\n${value.slice(start, end)}`,
    event: { tool: 'read', kind: 'file', path, digest, total, start, end } as const,
  }
}

export function excerptOutput(value: string, limit: number) {
  const reserve = Math.floor(limit * 0.28)
  const head = boundary(value, Math.floor((limit - reserve) * 0.55))
  const tail = boundary(value, value.length - (limit - reserve - head))
  const middle = value.slice(head, tail)
  const index = middle.search(/\b(?:error|fatal|failed|exception|exit code|traceback)\b|错误|失败|异常|退出码/iu)
  const start = boundary(middle, Math.max(0, index - Math.floor(reserve / 5)))
  const diagnostic = index < 0 ? '' : middle.slice(start, boundary(middle, start + reserve))
  const excerpt = diagnostic ? `\n…（中间诊断片段）…\n${diagnostic}` : ''
  const end = diagnostic ? head : boundary(value, head + reserve)
  return `[工具输出节选，共 ${value.length} 字符。无法凭片段确认全文。请按权限核对原件或补问，不得自动重跑。]\n${value.slice(0, end)}${excerpt}\n…（部分省略）…\n${value.slice(tail)}`
}
