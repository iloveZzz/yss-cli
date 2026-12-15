import { app, dialog, type BrowserWindow } from 'electron'
import { existingServiceDifference } from './service-compatibility.js'
import type { Selection } from './desktop-selection.js'
import type { SessionInfo } from '../../protocol.js'
import { ProbeFailure, probeDesktop } from './connection-check.js'
import type { ManagedConnection } from './service-manager.js'

export class WindowConnection {
  private active?: AbortController
  private previous?: { session: ManagedConnection, at: number }
  failure?: ProbeFailure

  constructor(private readonly current: () => ManagedConnection | undefined,
    private readonly main: () => BrowserWindow | undefined) {}

  private notify(message = '', pending = false) {
    const target = this.main()
    if (target && !target.isDestroyed() && !target.webContents.isCrashed()) {
      target.webContents.send('yss:connection-state', { message, pending })
    }
  }

  cancel() {
    this.active?.abort()
    this.active = undefined
    this.previous = undefined
    this.failure = undefined
    this.notify()
  }

  async check(source: 'activate' | 'resume' | 'retry') {
    const selected = this.current()
    if (!selected || selected.service?.mode === 'stopped' || this.active) return
    if (source === 'activate' && this.previous?.session === selected && performance.now() - this.previous.at < 1000) return
    const control = this.active = new AbortController()
    const valid = () => !control.signal.aborted && selected === this.current() && selected.service?.mode !== 'stopped'
    const timer = setTimeout(() => {
      if (valid()) this.notify('正在核对工作台连接，当前页面已保留。', true)
    }, 1500)
    try {
      await probeDesktop(selected.session.dataDir, source, { signal: control.signal, expected: selected.session })
      if (!valid()) return
      this.previous = { session: selected, at: performance.now() }
      this.failure = undefined
      this.notify()
    } catch (error) {
      if (!valid()) return
      this.failure = error instanceof ProbeFailure ? error : new ProbeFailure('local', '连接检查未完成')
      this.notify(this.failure.message)
    } finally {
      clearTimeout(timer)
      if (this.active === control) this.active = undefined
    }
  }

  async retry(switchDirectory: (selection: Selection) => Promise<void>) {
    const selected = this.current()
    if (!selected || selected.service?.mode === 'stopped') return
    const failure = this.failure
    if (!failure) return
    if (failure.reason !== 'absent' && failure.reason !== 'changed') {
      await this.check('retry')
      return
    }
    const result = await dialog.showMessageBox({
      type: 'question', message: failure.message,
      detail: '重新打开可能启动服务或重新加载页面。请先保存当前输入。不会自动重派任务。',
      buttons: ['取消', '重新打开'], defaultId: 0, cancelId: 0,
    })
    if (result.response === 1 && this.current() === selected && failure === this.failure) {
      await switchDirectory({ directory: selected.session.dataDir, databaseId: selected.session.databaseId })
    }
  }

  async diagnose(settings: boolean, reconnectSelected: (selected: ManagedConnection) => Promise<SessionInfo>, choose: () => Promise<void>) {
    const selected = this.current()
    let detail = '请从菜单选择工作台数据目录。'
    if (selected) {
      try {
        const session = await reconnectSelected(selected)
        const source = selected.service?.mode === 'daemon' ? '本机受管常驻服务' :
          session.pid === selected.child?.pid || selected.service?.mode === 'desktop' ? '随桌面运行' : '其他入口启动的本机服务'
        detail = [`数据目录  ${session.dataDir}`, `工作台版本  ${session.version}`,
          `服务来源  ${source}`, `实例  ${session.instanceId}`].join('\n')
      } catch {
        detail = `无法核对当前服务。\n${selected.session.dataDir}`
      }
    }
    if (this.failure && !settings) {
      detail += '\n' + this.failure.message + '\n' + this.failure.diagnostic
    }
    const title = settings ? '桌面设置' : '工作台连接'
    const choice = await dialog.showMessageBox({ title, message: title, detail,
      buttons: settings ? ['关闭', '选择数据目录…'] : ['关闭'], cancelId: 0 })
    if (settings && choice.response === 1) await choose()
  }
}

export async function showDiagnostic(error: ProbeFailure) {
  await dialog.showMessageBox({ title: '工作台连接诊断', message: error.message,
    detail: error.diagnostic, buttons: ['关闭'] })
}

export async function confirmRetry(error: ProbeFailure, quitting: () => boolean) {
  while (!quitting()) {
    const result = await dialog.showMessageBox({
      type: 'warning', message: '暂时无法连接工作台服务', detail: error.message,
      buttons: ['重新连接', '查看诊断', '取消'], defaultId: 0, cancelId: 2,
    })
    if (result.response !== 1) return result.response === 0
    await showDiagnostic(error)
  }
  return false
}

export async function confirmCompatibility(session: SessionInfo, assets: string,
  verify: (directory: string, expected: SessionInfo) => Promise<SessionInfo | null>, quitting: () => boolean) {
  const difference = await existingServiceDifference(session, app.getVersion(), assets)
  if (quitting()) return false
  if (!difference) return true
  const choice = await dialog.showMessageBox({
    type: 'warning', message: '此工作台已有服务在运行',
    detail: `${difference}\n继续连接会使用现有服务提供的页面和功能。要使用随包版本，请先核对在途任务，从原启动入口停止服务，再从菜单打开工作台。\n本次不会自动停止服务。`,
    buttons: ['暂不连接', '继续使用现有服务'], defaultId: 0, cancelId: 0,
  })
  if (choice.response !== 1 || quitting()) return false
  await verify(session.dataDir, session)
  return !quitting()
}
