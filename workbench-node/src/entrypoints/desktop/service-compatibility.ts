import { join } from 'node:path'
import { readLocal } from '../../kernel/app-paths.js'
import type { SessionInfo } from '../../protocol.js'

// 同版本的本地构建也可能使用不同的 Vue 资源。入口文件引用带内容哈希的资源名。
export async function existingServiceDifference(
  session: SessionInfo, desktopVersion: string, assets: string,
): Promise<string | undefined> {
  if (session.version !== desktopVersion) {
    return `桌面版本为 ${desktopVersion}，正在运行的工作台服务版本为 ${session.version}。`
  }
  const expected = readLocal(join(assets, 'index.html'), 1024 * 1024)
  try {
    const response = await fetch(`${session.origin}/index.html`, {
      redirect: 'error', signal: AbortSignal.timeout(2000),
    })
    if (!response.ok || response.headers.get('content-length') !== String(expected.length)) {
      await response.body?.cancel()
      if (!response.ok) return '暂时无法核对现有服务提供的页面。'
    } else if (expected.equals(new Uint8Array(await response.arrayBuffer()))) {
      return undefined
    }
    return `桌面和现有服务均为 ${desktopVersion}，但它们的页面资源不同。`
  } catch {
    return '暂时无法核对现有服务提供的页面。'
  }
}
