import { WorkbenchError } from '../../protocol.js'
import { menuBarOverviewResponse } from '../../protocol/menu-bar.js'

export function menuBarSnapshotData(payload: unknown, serviceVersion: string, connection: 'resident' | 'owned' | 'external') {
  const { specs, projects, mergeRequests, runtimeHealth, ai } = menuBarOverviewResponse.parse(payload)
  const buckets = Object.fromEntries(Object.entries(specs.buckets).map(([scope, { count }]) => [scope, { count }]))
  let healthMessage: string | undefined
  if (runtimeHealth?.status === 'stalled') {
    healthMessage = runtimeHealth.message ?? '本机服务异步 I/O 停滞，请核对在途作业后手动重启。'
  } else if (runtimeHealth?.status === 'unverifiable') {
    healthMessage = runtimeHealth.message ?? '本机服务异步 I/O 状态暂无法核验。'
  }
  return {
    specs: { verification: specs.verification, buckets, pending: specs.pending }, projects, mergeRequests, ...(ai ? { ai } : {}),
    serviceVersion,
    connection,
    ...(runtimeHealth ? { runtimeHealth } : {}), ...(healthMessage ? { message: healthMessage } : {}),
  }
}

export function menuBarSnapshotFailure(error: unknown, current: boolean, owned: boolean, serviceVersion: string) {
  if (error instanceof WorkbenchError && error.status === 501 && current) {
    return { connection: owned ? 'owned' : 'external', serviceVersion, message: '当前服务版本暂无菜单栏概览。' }
  }
  return { connection: 'disconnected', message: '暂时无法核对服务，请刷新或打开桌面设置。' }
}
