import { createHash } from 'node:crypto'
import type { Request, RequestHandler } from 'express'
import type { ServerContext } from './context.js'
import { WorkbenchError } from '../../protocol.js'
import { isDelegationNonTerminal } from '../../contexts/bot-cognition/index.js'

import type {
  MobileOperationItem as Item,
  StoredMobileOperation as Operation,
} from '../../kernel/storage/mobile-device-repository.js'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
function lookup(ctx: ServerContext, device: string, id: string) {
  return ctx.mobileControl.receipts.findOperation(device, id)
}
function persist(ctx: ServerContext, op: Operation) {
  op.revision++
  op.updatedAt = new Date().toISOString()
  ctx.mobileControl.receipts.saveOperation(op)
}
// Called synchronously after the scope check, before the first cancellation.
export function recordStop(req: Request, cid: string, items: Omit<Item, 'state'>[]) {
  req.res?.locals.recordStop?.(cid, items)
}
export function operationMiddleware(ctx: ServerContext): RequestHandler {
  return (req, res, next) => {
    const id = req.get('x-yss-mobile-request-id')
    if (
      !id ||
      req.method !== 'POST' ||
      !/^\/(?:jobs\/[\da-f]{32}\/(?:cancel|input)|bots\/mobile-clarifications\/[\da-f]{32}|bots\/delegations\/conversations\/[\da-f]{32}\/stop|mandates\/[\da-f]{32}\/resolve)$/.test(
        req.path,
      ) ||
      (req.path.endsWith('/stop') && !req.body?.confirmation)
    )
      return next()
    const session = ctx.sessionView(req.get('authorization'))
    if (session?.kind !== 'mobile') return next()
    if (!/^[a-f\d]{32}$/.test(id)) throw new WorkbenchError('INVALID_INPUT', '请求编号无效。', 400)
    const device = session.deviceId,
      digest = hash(JSON.stringify([req.path, req.body]))
    const prev = lookup(ctx, device, id)
    if (prev && prev.digest !== digest)
      throw new WorkbenchError('CONFLICT', '请求内容已变化，请重新确认。', 409)
    if (prev && prev.state !== 'rejected') {
      res.status(202).json({ operationId: id, state: prev.state, duplicate: true })
      return
    }
    const op: Operation = {
      id,
      device,
      digest,
      path: req.path,
      cid: '',
      items: [],
      state: 'pending',
      revision: prev?.revision ?? 0,
      updatedAt: '',
    }
    persist(ctx, op)
    res.locals.recordStop = (cid: string, items: Item[]) => {
      op.cid = cid
      op.items = items.map((i) => ({ ...i, state: 'requested' }))
      persist(ctx, op)
    }
    const json = res.json.bind(res)
    res.json = (body) => {
      res.json = json
      op.state =
        res.statusCode >= 500 || res.statusCode === 408
          ? 'unknown'
          : res.statusCode >= 400
            ? 'rejected'
            : body?.changed
              ? 'changed'
              : 'accepted'
      for (const item of op.items) {
        if (body?.failed?.includes(item.id)) {
          item.state = 'failed'
          item.reason = '主机未能停止此项，请重新核对范围'
        }
      }
      persist(ctx, op)
      return json(body)
    }
    next()
  }
}

export function readOperation(ctx: ServerContext, req: Request) {
  const session = ctx.sessionView(req.get('authorization'))
  if (session?.kind !== 'mobile' || ctx.mobileControl.findDevice(session.deviceId)?.status !== 'active')
    throw new WorkbenchError('FORBIDDEN', '只能核对本设备请求。', 403)
  const op = lookup(ctx, session.deviceId, req.params.id)
  if (!op) return { state: 'missing', id: req.params.id, revision: 0 }
  const old = JSON.stringify(op.items)
  if (op.items.length && op.state !== 'rejected') {
    const view = ctx.bots.conversation(op.cid)
    const tasks = op.items.some((i) => i.type === 'task')
      ? ctx.botDelegation.listForConversation(op.cid, {
          kind: 'mobile',
          readOnly: session.readOnly,
          delegatedBy: null,
          allowedProjectIds: null,
        }).items
      : []
    for (const i of op.items) {
      if (i.settled) continue
      const task = tasks.find((t) => t.task.id === i.id)?.task
      const current = i.type === 'task' ? task : view.rounds.find((r) => r.id === i.id)
      if (!current || (task && task.attemptCount !== i.attempt)) {
        i.state = 'unknown'
        continue
      }
      const status = String(current.status)
      if (['canceled', 'cancelled', 'stopped'].includes(status)) i.state = 'stopped'
      else if (['stopping', 'canceling'].includes(status)) i.state = 'stopping'
      else if (status === 'unverifiable') i.state = 'unknown'
      else if (
        task
          ? !isDelegationNonTerminal(task.status)
          : ['succeeded', 'failed', 'completed', 'interrupted'].includes(status)
      ) {
        i.state = 'ended'
        i.reason = status
      }
      if (['ended', 'stopped', 'failed'].includes(i.state)) i.settled = true
      if (['ended', 'stopped'].includes(i.state)) {
        i.at = String(('finishedAt' in current ? current.finishedAt : null) ?? current.updatedAt ?? '')
        if (i.state === 'stopped') delete i.reason
      }
    }
    if (old !== JSON.stringify(op.items)) persist(ctx, op)
  }
  const { id, revision, state, items, updatedAt } = op
  return { id, revision, state, items, updatedAt }
}
