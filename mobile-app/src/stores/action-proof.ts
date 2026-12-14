import type { MobileHostTunnelClient } from '@yss/mobile-e2ee'
import { proveAction } from '@/native/capacitor-bridge'
import { errorText, str, row, type Row } from './mobile-data'
import type { HostRuntimeView } from './mobile-hub'

export function originalCardIssue(host?: HostRuntimeView, round?: Row, requestId?: string) {
  const cap = host?.capabilities
  if (cap?.originalCard !== 1 || cap.verifiedScope !== 1 || cap.operations !== 1)
    return '无法核实原轮、权限或办理回执，请升级工作台。'
  if (!round?.id || !requestId || row(round.cardIdentity).requestId !== requestId ||
      !str(row(round.cardIdentity).cardVersion)) return '无法定位原卡或核实版本，请刷新或升级工作台。'
  return ''
}

export function proofIssue(host?: HostRuntimeView, card?: Row) {
  const cap = host?.capabilities
  if (!host?.profile.highPrivilege) return '此设备没有目标主机的高权授信，请在桌面办理。'
  if (cap?.actionProof !== 1 || cap.collaboration !== 1 || cap.verifiedScope !== 1)
    return str(cap?.actionProofReason, '主机无法独立核实本次高权确认，请升级工作台或在桌面处理。')
  if (card) {
    if (cap.desktopPresent !== true) return '桌面未连接，请先在主机打开工作台。'
    if (card.kind !== 'single_foreground') return '此操作仅可在桌面办理。'
    if (![card.assistantName, card.targetAppName, card.targetAppId, card.targetWindowTitle,
      card.targetWindowId, card.toolName, card.actionDigest].every(v => !!str(v)))
      return '无法确认原应用、窗口和操作，请回桌面核对原卡。'
  }
  return ''
}

export async function signAction(
  client: MobileHostTunnelClient,
  path: string,
  operationId: string,
  body: Row,
  card: Row | undefined,
  valid: () => boolean,
) {
  const ensureCurrent = () => {
    if (!valid()) throw Error('主机、设备或操作已变化，请重新核对。')
  }
  const profile = client.getProfile()
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)))
  const bodyDigest = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
  const input = {
    path: path.replace(/^\/api\//, '/'), requestId: body.requestId, operationId, bodyDigest,
    assistantId: body.assistantId,
  }
  ensureCurrent()
  const result = await client.request<Row>({ method: 'POST', path: '/api/mobile/self/action-challenge', body: input })
  ensureCurrent()
  if (result.status !== 200 || !str(result.body?.challenge))
    throw Error(errorText(result.body, '主机未能签发本次核验，请回桌面核对原卡。'))
  const challenge = str(result.body.challenge)
  const signed = row(JSON.parse(challenge))
  if (signed.hostId !== profile.hostId || signed.hostFingerprint !== profile.hostFingerprint ||
      signed.deviceId !== profile.deviceId || signed.operationId !== operationId ||
      signed.path !== input.path || signed.bodyDigest !== bodyDigest || signed.requestId !== body.requestId ||
      signed.action !== (card ? 'approve_gui_single_foreground' : 'takeover_full_access_session') ||
      (card && JSON.stringify(result.body.card) !== JSON.stringify(card)))
    throw Error('主机、助手或窗口与原操作不符，未提交本次决定。')
  const { proof, enrollment } = await proveAction(challenge)
  ensureCurrent()
  if (!proof) throw Error('未完成本次生物识别。')
  if (enrollment) {
    const registered = await client.request<Row>({ method: 'POST', path: '/api/mobile/self/action-key', body: enrollment })
    ensureCurrent()
    if (registered.status !== 200 || registered.body?.ok !== true)
      throw Error(errorText(registered.body, '主机无法验证应用来源，请回桌面处理。'))
  }
  return proof
}
