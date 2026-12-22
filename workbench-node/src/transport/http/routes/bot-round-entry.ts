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
