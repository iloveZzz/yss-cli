import type { Request } from 'express'
import { WorkbenchError } from '../../../protocol.js'
import type { BotsRoutesContext } from '../context.js'
import { executionCheck } from '../mobile-action-check.js'
import { localEditor } from './bot-handoff.js'

// Entry privileges are derived exclusively from the authenticated session.
export function roundEntry(ctx: BotsRoutesContext, request: Request) {
  const view = ctx.sessionView(request.get('authorization'))
  const restrictMatters = Boolean(view?.readOnly || view?.specId || view?.jobId)
  if (view?.kind !== 'mobile') return { restrictMatters, localHandoffSend: localEditor(ctx, request) }
  return {
    restrictMatters,
    clientScope: 'mobile' as const,
    mobileDeviceId: view.deviceId,
    recheckMobile: () => {
      if (ctx.mobileControl.findDevice(view.deviceId)?.status !== 'active')
        throw new WorkbenchError('FORBIDDEN', '设备授权已失效。', 403)
      executionCheck(request)?.()
    },
    mobileDeviceName: view.deviceName,
  }
}

export type BoardDispatch = (request: Request) => Promise<undefined | {
  preview: boolean
  readonlyTaskProjects?: string[]
  repair: boolean
  release: () => boolean
  record: (job: string) => void
}>

export async function boardTurn(request: Request, prompt: unknown, prepare?: BoardDispatch) {
  if (typeof prompt === 'string' && /^【(?:隔离研发|持续研发|只读交办)/.test(prompt.trim()) && (!prepare || prompt !== request.body?.prompt))
    throw new WorkbenchError('FORBIDDEN', '请从有权管理的原工作台派发。', 403)
  const record = await prepare?.(request)
  const policy = record?.preview ? { action: 'preview' } :
    record?.repair ? { action: 'edit', permission: 'requestEdit' } : undefined
  return { record, policy }
}
