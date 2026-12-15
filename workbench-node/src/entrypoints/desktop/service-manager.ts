import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { app, dialog } from 'electron'
import { z } from 'zod'
import { call, connect } from '../../client.js'
import { acquireDirectoryLock, dataDirectory, missing, publishPrivateFile, readLocal } from '../../kernel/app-paths.js'
import { opaqueId, sha256, type SessionInfo, WorkbenchError } from '../../protocol.js'
import { readStop, saveStop, serviceImpact, stopHistory, type ServiceImpact, type StopReceipt } from '../../kernel/desktop-service.js'
import type { Selection } from './desktop-selection.js'

const route = '/api/desktop/service'
const preference = z.object({
  dataDir: z.string(), databaseId: opaqueId, hostId: z.string(), fingerprint: z.string(),
  persistent: z.boolean(), stopped: z.boolean(), pending: opaqueId.optional(),
})
type Preference = z.infer<typeof preference>
export const serviceCommand = z.object({
  action: z.enum(['status', 'enable', 'cancel', 'disable', 'login', 'stop', 'quit', 'tray', 'start']),
  revision: z.string().optional(), enabled: z.boolean().optional(), interrupt: z.boolean().optional(),
}).strict()
type Command = z.infer<typeof serviceCommand>
type Reason = StopReceipt['reason']
export type ManagedConnection = {
  session: SessionInfo
  child?: ChildProcess
  service?: {
    mode: 'desktop' | 'daemon' | 'external' | 'stopped' | 'unknown'
    prefs?: Preference
    impact?: ServiceImpact
    waiting?: boolean
    failure?: 'handover' | 'unknown' | 'pending'
  }
}

const failureMessages = {
  handover: '交接未核实，请先退托盘并重试常驻。',
  unknown: '未核实当前服务状态，请检查连接。',
  pending: '停服结果待核实，请核对本机原记录。',
}

function readPrivate(path: string): unknown {
  try { return JSON.parse(readLocal(path, 64 * 1024, { privateFile: true }).toString()) }
  catch (error) { if (!missing(error)) throw error }
}

function changed() {
  return new WorkbenchError('IMPACT_CHANGED', '影响已变化，尚未停止。请重新核对任务和设备。', 409)
}

function taskLabel(status: string) {
  return status === 'waitingInput' ? '等待答复' : status === 'stopping' ? '中止中' : '执行中'
}

export class DesktopServiceManager {
  private readonly profile = app.getPath('userData')
  readonly manager = sha256(this.profile)
  private readonly loginFile = join(this.profile, 'workbench-login-service.json')
  private readonly loginAvailable: boolean
  private working = false

  constructor(
    isolated: boolean,
    private readonly controlledJobs: () => string[],
    private readonly notify: () => void,
  ) {
    this.loginAvailable = app.isPackaged && !isolated
  }

  get busy() { return this.working }

  private file(dataDir: string) {
    return join(this.profile, 'workbench-service-' + sha256(dataDir) + '.json')
  }

  private read(dataDir: string) {
    const prefs = preference.optional().parse(readPrivate(this.file(dataDir)))
    if (prefs && prefs.dataDir !== dataDir) throw new Error('所选数据目录与常驻记录不一致。')
    return prefs
  }

  private save(prefs: Preference, patch: Partial<Preference>) {
    const next = preference.parse({ ...prefs, ...patch })
    publishPrivateFile(this.file(prefs.dataDir), JSON.stringify(next))
    Object.assign(prefs, next)
  }

  private loginTarget() {
    const selected = z.string().nullable().optional().parse(readPrivate(this.loginFile))
    return selected ? this.read(selected) : undefined
  }

  loginSelection(): Selection | undefined {
    if (!this.loginAvailable) return
    const item = app.getLoginItemSettings()
    if (!item.wasOpenedAtLogin) return
    const target = this.loginTarget()
    if (!item.openAtLogin || item.status !== 'enabled' || !target?.persistent) {
      throw new Error('未核实本机登录恢复设置，本次未自动启动服务。请检查系统设置中的登录项。')
    }
    return { directory: target.dataDir, databaseId: target.databaseId }
  }

  private loginState(prefs?: Preference) {
    if (!this.loginAvailable) return { available: false, enabled: false, notice: '请在安装版 macOS 工作台中设置登录恢复。' }
    const target = this.loginTarget()
    if (target && target.databaseId !== prefs?.databaseId) {
      return { available: false, enabled: false, notice: '其他工作台已设置登录恢复，请先在原工作台取消。' }
    }
    let item: Electron.LoginItemSettings
    try { item = app.getLoginItemSettings() } catch {
      return { available: false, enabled: false, notice: '当前无法核实 macOS 登录项。请检查系统设置。' }
    }
    const enabled = !!target && item.openAtLogin && item.status === 'enabled'
    return { available: true, enabled, requested: !!target, notice: target && !enabled ? '系统尚未允许登录恢复，请在系统设置的登录项中核对。' : '' }
  }

  private setLogin(prefs: Preference, enabled: boolean) {
    if (!prefs.persistent || !this.loginState(prefs).available) throw new Error('当前无法设置本机登录恢复。')
    if (enabled) publishPrivateFile(this.loginFile, JSON.stringify(prefs.dataDir))
    try {
      app.setLoginItemSettings({ openAtLogin: enabled })
      const item = app.getLoginItemSettings()
      if (enabled ? !item.openAtLogin || item.status !== 'enabled' : item.openAtLogin || item.status === 'requires-approval') {
        throw new Error()
      }
      if (!enabled) publishPrivateFile(this.loginFile, 'null')
    } catch {
      throw new Error('系统未确认修改，请在「系统设置 → 通用 → 登录项与扩展」核对 YSS 工作台。')
    }
  }

  async allowLaunch(selection: Selection, check = connect) {
    let canonical = selection.directory
    try { canonical = dataDirectory(canonical) } catch (error) { if (!missing(error)) throw error }
    selection.directory = canonical
    const prefs = this.read(canonical)
    if (!prefs?.stopped && !prefs?.pending) return true
    if (await check(selection.directory)) return true
    const state = prefs.pending ? '上次停服结果待核实。重新启动后只核对原记录。' : '本次服务已停止，配对和登录偏好保留。'
    const response = await dialog.showMessageBox({ type: 'question', message: state,
      detail: '手动启动不会重派中断任务。', buttons: ['取消', '手动启动服务'], defaultId: 0, cancelId: 0 })
    if (response.response === 1) selection.databaseId = prefs.databaseId
    return response.response === 1
  }

  private async inspect(connection: ManagedConnection) {
    const { session, service } = connection
    const live = await connect(session.dataDir)
    if (!live || live.instanceId !== session.instanceId || live.databaseId !== session.databaseId || live.pid !== session.pid) {
      throw new Error('原工作台服务身份待核实，请从桌面重新连接。')
    }
    const view = serviceImpact.parse(await call(live, route, undefined, 4000))
    const saved = service?.prefs
    if (view.manager !== this.manager) throw new WorkbenchError('EXTERNAL', '服务由其他入口管理。', 403)
    if (view.instanceId !== live.instanceId || view.databaseId !== live.databaseId ||
        (saved && (saved.hostId !== view.hostId || saved.fingerprint !== view.fingerprint || saved.databaseId !== view.databaseId))) {
      throw new Error('工作台或主机身份已改变，未接管此服务。')
    }
    if (service) {
      service.mode = view.mode
      service.impact = view
      service.prefs ??= { dataDir: session.dataDir, databaseId: session.databaseId, hostId: view.hostId,
        fingerprint: view.fingerprint, persistent: false, stopped: false }
    }
    return view
  }

  async initialize(connection: ManagedConnection) {
    const { session, child } = connection
    const prefs = this.read(session.dataDir)
    connection.service = { mode: 'unknown', prefs }
    try {
      const live = await this.inspect(connection)
      const state = connection.service
      if (!child && live.mode !== 'daemon') {
        connection.service = { mode: 'external' }
        return
      }
      if (prefs?.persistent && live.mode === 'desktop') await this.promote(connection)
      if (state.prefs && (state.prefs.stopped || state.prefs.pending || state.mode === 'daemon' && !state.prefs.persistent)) {
        this.save(state.prefs, { persistent: state.mode === 'daemon' || state.prefs.persistent, stopped: false, pending: undefined })
      }
    } catch (error) {
      if (!child && error instanceof WorkbenchError && [403, 404, 501].includes(error.status)) {
        connection.service = { mode: 'external' }
      } else connection.service.failure = 'unknown'
    }
  }

  private async promote(connection: ManagedConnection) {
    const state = connection.service!
    try {
      const before = await this.inspect(connection)
      state.failure = undefined
      if (before.mode === 'desktop' && before.busy) {
        state.waiting = true
        return
      }
      if (before.mode !== 'daemon') {
        await call(connection.session, route, { action: 'promote', revision: before.revision, manager: this.manager })
      }
      const after = await this.inspect(connection)
      if (after.mode !== 'daemon') throw new Error('未核实独立服务。')
      this.save(state.prefs!, { persistent: true, stopped: false, pending: undefined })
      state.waiting = false
    } catch (error) {
      state.waiting = error instanceof WorkbenchError && ['IMPACT_CHANGED', 'BUSY'].includes(error.code)
      if (state.waiting) return
      state.failure = 'handover'
      try { await this.inspect(connection) } catch { state.mode = 'unknown' }
    }
  }

  async checkWaiting(connection: ManagedConnection) {
    if (this.working || !connection.service?.waiting) return
    this.working = true
    try { await this.promote(connection) } finally {
      this.working = false
      if (!connection.service.waiting) this.notify()
    }
  }

  private async disable(connection: ManagedConnection) {
    const state = connection.service!
    const prefs = state.prefs!
    if (!['daemon', 'stopped'].includes(state.mode) || !prefs.persistent && state.mode !== 'daemon') throw changed()
    if (this.loginTarget()?.databaseId === prefs.databaseId) this.setLogin(prefs, false)
    if (state.mode === 'daemon') {
      await call(connection.session, route, { action: 'attach', manager: this.manager,
        revision: state.impact!.revision, parentPid: process.pid })
      const live = await this.inspect(connection)
      if (live.mode !== 'desktop') throw new Error('未核实服务已随桌面运行，请先退托盘。')
    }
    this.save(prefs, { persistent: false })
    state.failure = undefined
  }

  private confirmLostReceipt(session: SessionInfo, receipt: StopReceipt) {
    // A broken HTTP link alone proves nothing. Require the old PID to be gone
    // and acquire the same directory lock before reconciling a lost final write.
    try { process.kill(session.pid, 0); return false }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return false }
    if (dataDirectory(session.dataDir) !== session.dataDir) return false
    const lock = acquireDirectoryLock(session.dataDir)
    try {
      const marker = JSON.parse(readLocal(join(session.dataDir, 'state.json'), 16 * 1024).toString())
      if (marker.databaseId !== session.databaseId || marker.phase !== 'active') return false
      lock.assertHeld()
      saveStop(session.dataDir, { ...receipt, service: 'stopped', verifiedAt: new Date().toISOString() })
      return true
    } finally { lock.close() }
  }

  private async verifyUnsentStop(connection: ManagedConnection, operation: string) {
    const state = connection.service!
    const view = await this.inspect(connection)
    const proof = await call(connection.session, route, { action: 'reconcile', operation,
      manager: this.manager, revision: view.revision }, 1500)
    z.object({ operation: z.literal(operation), state: z.literal('notAccepted') }).parse(proof)
    this.save(state.prefs!, { pending: undefined })
    state.failure = undefined
  }

  private async verifyStop(connection: ManagedConnection, operation: string, timeout: number) {
    const state = connection.service!
    const { session } = connection
    const deadline = Date.now() + timeout
    do {
      try {
        const record = readStop(session.dataDir, operation)
        if (record.databaseId === session.databaseId && record.instanceId === session.instanceId &&
            record.hostId === state.prefs?.hostId && !(await connect(session.dataDir)) &&
            (record.service === 'stopped' || this.confirmLostReceipt(session, record))) {
          state.mode = 'stopped'
          state.impact = undefined
          state.failure = undefined
          this.save(state.prefs!, { stopped: record.reason === 'stop', pending: undefined })
          return true
        }
      } catch (error) {
        if (missing(error)) {
          try {
            await this.verifyUnsentStop(connection, operation)
            return false
          } catch { /* A lost connection does not prove either outcome. */ }
        }
      }
      if (!timeout) break
      await wait(100)
    } while (Date.now() < deadline)
    state.mode = 'unknown'
    state.failure = 'pending'
    return false
  }

  private async stop(connection: ManagedConnection, reason: Reason) {
    const state = connection.service!
    const prefs = state.prefs!
    if (prefs.pending || !state.impact) throw new Error('上次停止待核实，请先核对。')
    const operation = randomBytes(16).toString('hex')
    this.save(prefs, { pending: operation })
    try {
      await call(connection.session, route, { action: 'stop', operation, reason, manager: this.manager,
        revision: state.impact.revision, interrupt: state.impact.tasks.length > 0 }, 4000)
    } catch (error) {
      if (error instanceof WorkbenchError && error.status < 500) {
        this.save(prefs, { pending: undefined })
        throw error
      }
    }
    state.waiting = false
    const verified = await this.verifyStop(connection, operation, 7000)
    if (!verified && !prefs.pending) throw new Error('服务未受理本次停止请求，请重新核对任务与设备。')
    return verified
  }

  async snapshot(connection: ManagedConnection) {
    const state = connection.service!
    if (state.prefs?.pending) await this.verifyStop(connection, state.prefs.pending, 0)
    else if (state.mode !== 'external' && state.mode !== 'stopped') {
      try {
        await this.inspect(connection)
        if (state.failure !== 'handover' || state.mode === 'daemon' && state.prefs?.persistent) state.failure = undefined
      } catch {
        state.mode = 'unknown'
        state.failure = 'unknown'
      }
    }
    const { mode, impact, prefs } = state
    const active = this.controlledJobs()
    const desktopTasks = active.map(id => impact?.tasks.find(task => task.id === id) ??
      { kind: 'job', id, jobId: id, title: '内置浏览器或人工接管', status: 'running' })
    const revision = sha256(JSON.stringify([mode, connection.session.instanceId, impact?.revision, active]))
    return {
      mode, revision, waiting: !!state.waiting, failure: state.failure ? failureMessages[state.failure] : undefined,
      persistent: !!prefs?.persistent, login: this.loginState(prefs),
      tasks: impact?.tasks ?? [], desktopTasks, devices: impact?.devices ?? [],
      records: mode === 'external' ? [] : stopHistory(connection.session),
    }
  }

  async command(connection: ManagedConnection, command: Command, reason?: Reason) {
    if (this.working) throw new Error('正在核对服务，请稍后重试。')
    this.working = true
    try {
      const before = await this.snapshot(connection)
      const action = command.action
      if (action === 'status') return before
      if (action === 'cancel') {
        connection.service!.waiting = false
        return this.snapshot(connection)
      }
      if (before.mode === 'unknown') throw new Error('服务状态待核实，未执行操作。')
      if (action === 'enable' && before.mode === 'desktop') await this.promote(connection)
      else if (action === 'login' && before.persistent && (before.mode === 'daemon' || before.mode === 'stopped')) {
        this.setLogin(connection.service!.prefs!, command.enabled === true)
      } else if (action === 'disable' || action === 'stop' || action === 'quit') {
        if (command.revision !== before.revision) throw changed()
        if (action === 'disable') await this.disable(connection)
        else {
          const stopping = action === 'stop' || before.mode === 'desktop'
          if (action === 'stop' && before.mode !== 'daemon') throw changed()
          if ((stopping ? before.tasks : before.desktopTasks).length && !command.interrupt) throw changed()
          if (!stopping) return before
          if (!await this.stop(connection, reason ?? action)) {
            const result = await this.snapshot(connection)
            if (result.mode !== 'unknown' && result.mode !== 'stopped') throw changed()
            return result
          }
        }
      } else throw new Error('当前服务归属不支持此操作。')
      return this.snapshot(connection)
    } catch (error) {
      if (error instanceof WorkbenchError && error.code === 'IMPACT_CHANGED') {
        return { ...await this.snapshot(connection), changed: true }
      }
      throw error
    } finally {
      this.working = false
    }
  }

  async confirmNative(connection: ManagedConnection, reason: Exclude<Reason, 'stop'> = 'quit') {
    const verb = { quit: '退出桌面', switch: '切换工作台', restart: '重启桌面' }[reason]
    let review = false
    for (;;) {
      const view = await this.command(connection, { action: 'status' })
      if (view.mode === 'unknown') throw new Error(view.failure || '服务待核实，请先退托盘。')
      const stop = view.mode === 'desktop'
      const affected = stop ? view.tasks : view.desktopTasks
      const detail = [stop ? '常驻尚未生效。服务将结束，手机会断开，已中止任务不会重派。'
        : view.mode === 'external' ? '外部服务继续运行，依赖窗口的操作需重开桌面。'
          : view.mode === 'daemon' ? '常驻服务保留，普通任务继续。依赖窗口的操作需重开桌面。' : '本次服务保持停止。',
        ...affected.map(task => task.id.slice(0, 8) + ' · ' + task.title + ' · ' + taskLabel(task.status)),
        ...(stop ? view.devices.map(device => '设备 · ' + device.name + ' · ' + device.id.slice(0, 8)) : [])]
      const response = await dialog.showMessageBox({
        type: stop || affected.length ? 'warning' : 'question', title: verb,
        message: review ? '影响已变化，尚未停止。请重新确认。' : verb + '？',
        detail: detail.join('\n'), buttons: ['取消', '先退托盘', (affected.length ? '中止任务并' : '确认') + verb],
        ...(review ? { checkboxLabel: '已核对变更后的任务与设备', checkboxChecked: false } : {}),
        defaultId: 0, cancelId: 0,
      })
      if (response.response !== 2) return response.response === 1 ? 'tray' : 'cancel'
      if (review && !response.checkboxChecked) continue
      const result = await this.command(connection, { action: 'quit', revision: view.revision, interrupt: affected.length > 0 }, reason)
      if (!('changed' in result)) return result.mode === 'unknown' ? 'cancel' : 'confirmed'
      review = true
    }
  }
}
