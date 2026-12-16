import { existsSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import type { Express } from 'express'
import { z } from 'zod'
import { terminalJobStatus } from '../../../kernel/storage/history.js'
import { digest, opaqueId, sameSecret, sha256, WorkbenchError } from '../../../protocol.js'
import { parseSecurityConstraintObject } from '../../../protocol/wire.js'
import { saveStop, stopHistory, type ServiceImpact, type ServiceTask, type StopReceipt } from '../../../kernel/desktop-service.js'
import type { ServerContext } from '../context.js'

type ServiceContext = Pick<ServerContext, 'getSession' | 'sessionView' | 'assertActive' | 'isClosing' |
  'automation' | 'botRounds' | 'structuredInputs' | 'jobLedger' | 'piManager' | 'mobileControl'>

export interface DesktopOwner {
  manager: string
  parentPid: number
  onMode: (mode: 'desktop' | 'daemon', parentPid: number) => void
}

function tasks(ctx: ServiceContext): ServiceTask[] {
  const items: ServiceTask[] = ctx.automation.impact()
  for (const job of ctx.jobLedger.listJobs()) {
    const id = String(job.id)
    const status = String(job.status)
    if (terminalJobStatus(status)) continue
    items.push({ kind: 'job', id, jobId: id, title: String(job.title || '工作台任务').slice(0, 160), status })
    const cards = ctx.structuredInputs.listForJob(id).filter(card => ['pending', 'submitting', 'deliveryFailed'].includes(card.status))
    for (const card of cards) {
      items.push({ kind: 'card', id: card.id, jobId: id, title: card.title.slice(0, 160), status: 'waitingInput' })
    }
    for (const request of ctx.botRounds.pendingInputIds(id)) {
      if (!cards.some(card => card.id === request)) {
        items.push({ kind: 'question', id: request, jobId: id, title: '等待答复 · ' + String(job.title || id).slice(0, 150), status: 'waitingInput' })
      }
    }
  }
  for (const job of ctx.piManager.listJobs()) {
    if (job.status === 'running') items.push({ kind: 'maintenance', id: job.id, jobId: job.id, title: job.title, status: job.status })
  }
  return items.sort((a, b) => a.id.localeCompare(b.id))
}

function outcome(ctx: ServiceContext, item: ServiceTask) {
  if (item.kind === 'schedule') return 'interrupted'
  if (item.kind === 'automation') return ctx.automation.outcome(item.id)
  let status: string | undefined
  if (item.kind === 'maintenance') status = ctx.piManager.getJob(item.id)?.status
  else if (item.kind === 'card') {
    try { status = ctx.structuredInputs.get(item.id).status } catch { return 'pending' }
  } else if (item.kind === 'question') {
    let cursor = 0
    for (;;) {
      const events = ctx.jobLedger.jobEvents(item.jobId, cursor)
      if (events.items.some(event => event.kind === 'inputResolved' &&
          (event.payload as { requestId?: string } | null)?.requestId === item.id)) return 'answered'
      if (!events.hasMore) break
      cursor = events.nextAfter
    }
    const job = ctx.jobLedger.findJob(item.jobId)
    return ['interrupted', 'canceled', 'cancelled', 'stopped'].includes(String(job?.status)) ? 'interrupted' : 'pending'
  } else status = String(ctx.jobLedger.findJob(item.jobId)?.status ?? '')
  return status && (terminalJobStatus(status) || status === 'answered' || status === 'expired') ? status : 'pending'
}

export function registerDesktopService(
  app: Express, ctx: ServiceContext, owner: DesktopOwner,
  stop: (impact: ServiceImpact) => Promise<boolean>,
) {
  let active: StopReceipt | undefined
  let recovered = false
  const notAccepted = new Set<string>()

  function verifyTasks(record: StopReceipt) {
    for (const item of record.tasks) {
      if (item.result === 'pending') item.result = outcome(ctx, item)
    }
  }

  async function impact(authorization: string | undefined): Promise<ServiceImpact> {
    const session = ctx.getSession()
    if (!session || ctx.sessionView(authorization)?.kind !== 'owner') {
      throw new WorkbenchError('FORBIDDEN', '请由本机工作台启动入口管理服务。', 403)
    }
    const { hostId, hostFingerprint } = await ctx.mobileControl.ensureHostConfig()
    ctx.assertActive()
    if (ctx.isClosing()) throw new WorkbenchError('UNAVAILABLE', '服务正在停止，请核对本机记录。', 503)
    if (!recovered) {
      // This process holds the exclusive directory lock. A previous instance cannot
      // still own it. Re-read terminal outcomes only, never repeat the stop command.
      for (const record of stopHistory(session)) {
        if (record.instanceId === session.instanceId || record.hostId !== hostId ||
            record.service === 'stopped' && record.tasks.every(task => task.result !== 'pending')) continue
        verifyTasks(record)
        record.service = 'stopped'
        record.verifiedAt ??= new Date().toISOString()
        saveStop(session.dataDir, record)
      }
      recovered = true
    }
    return snapshot(hostId, hostFingerprint)
  }

  function snapshot(hostId: string, fingerprint: string): ServiceImpact {
    const { databaseId, instanceId } = ctx.getSession()!
    const devices = ctx.mobileControl.listActiveDevices().map(device => ({ id: device.deviceId, name: device.deviceName }))
      .sort((a, b) => a.id.localeCompare(b.id))
    const items = tasks(ctx)
    const busy = !!items.length || ctx.botRounds.hasAnyInFlightBotActivity().busy
    const view = { instanceId, databaseId, hostId, fingerprint, manager: owner.manager,
      mode: ctx.mobileControl.getHostMode(), tasks: items, devices, busy }
    return { ...view, revision: sha256(JSON.stringify(view)) }
  }

  const route = '/api/desktop/service'
  app.get(route, (req, res, next) => {
    void impact(req.get('authorization')).then(value => res.json(value)).catch(next)
  })
  app.post(route, (req, res, next) => {
    void impact(req.get('authorization')).then(previous => {
      const command = parseSecurityConstraintObject({
        action: z.enum(['promote', 'attach', 'stop', 'reconcile']), manager: digest, revision: digest,
        operation: opaqueId.optional(), reason: z.enum(['stop', 'quit', 'switch', 'restart']).optional(),
        parentPid: z.int().positive().optional(), interrupt: z.boolean().optional(),
      }, req.body, '桌面管理操作')
      if (!sameSecret(owner.manager, command.manager)) {
        throw new WorkbenchError('FORBIDDEN', '此服务由其他入口管理，无法接管或停止。', 403)
      }
      ctx.assertActive()
      if (ctx.isClosing()) throw new WorkbenchError('UNAVAILABLE', '服务正在停止。', 503)
      // If a request failed before admission, fence a delayed copy before
      // reporting that nothing happened. An accepted stop is already closing.
      if (command.action === 'reconcile') {
        if (!command.operation || active) throw new WorkbenchError('CONFLICT', '停服记录待核实。', 409)
        notAccepted.add(command.operation)
        res.json({ operation: command.operation, state: 'notAccepted' })
        return
      }
      // No await between this second check, the admission fence and closing=true.
      const current = snapshot(previous.hostId, previous.fingerprint)
      if (current.revision !== command.revision) {
        throw new WorkbenchError('IMPACT_CHANGED', '影响已变化，尚未停止。请重新核对任务和设备。', 409)
      }
      if (command.action !== 'stop') {
        const mode = command.action === 'promote' ? 'daemon' : 'desktop'
        if (mode === 'daemon' && current.busy) throw new WorkbenchError('BUSY', '等待空闲，尚未生效。', 409)
        if (mode === 'desktop' && !command.parentPid) throw new WorkbenchError('INVALID_INPUT', '未核实桌面进程。', 400)
        owner.onMode(mode, command.parentPid ?? owner.parentPid)
        ctx.mobileControl.setHostMode(mode)
        res.json({ mode })
        return
      }
      if (current.busy && !current.tasks.length) {
        throw new WorkbenchError('BUSY', '仍有任务受理或上传未完成，请稍后再核对。', 409)
      }
      const { reason, operation } = command
      if (!reason || !operation || (reason === 'stop') !== (current.mode === 'daemon') ||
          (current.tasks.length && command.interrupt !== true)) {
        throw new WorkbenchError('INVALID_INPUT', '需明确确认本次停止及任务中止范围。', 400)
      }
      const { dataDir } = ctx.getSession()!
      if (notAccepted.has(operation) || existsSync(join(dataDir, 'workbench-stop-' + operation + '.json'))) {
        throw new WorkbenchError('CONFLICT', '请核对原停服记录，不能重复中止。', 409)
      }
      const record: StopReceipt = {
        id: operation, actor: userInfo().username, at: new Date().toISOString(), reason,
        instanceId: current.instanceId, databaseId: current.databaseId, hostId: current.hostId, mode: current.mode,
        devices: current.devices, tasks: current.tasks.map(item => ({ ...item, result: 'pending' })), service: 'pending',
      }
      saveStop(dataDir, record)
      active = record
      const closing = stop(current)
      res.json({ operation, state: 'pending' })
      void closing.then(clean => {
        if (!clean) return
        record.service = 'stopped'
        record.verifiedAt = new Date().toISOString()
        saveStop(dataDir, record)
      }).catch(() => { /* The pre-stop receipt stays pending until a verified recovery. */ })
    }).catch(next)
  })
  return () => {
    if (!active) return
    verifyTasks(active)
    saveStop(ctx.getSession()!.dataDir, active)
  }
}
