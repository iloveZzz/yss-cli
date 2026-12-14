import {
  assertHostFingerprintMatch,
  HostFingerprintMismatchError,
  parsePairingUri,
  type MobileHostTunnelClient,
  type MobileRouteMode,
  type PairedHostProfile,
} from '@yss/mobile-e2ee'
import { relayLabel, row, str, type Row } from './mobile-data'
import type { HostRuntimeView } from './mobile-hub'

export type NetworkKind = 'cellular' | 'wifi' | 'unknown' | 'none'
export type ConnectionHistory = {
  lastSync?: string
  lastSeenAt?: string
  pairingPending?: boolean
  blockedFingerprint?: string
  external?: { at: string; route: MobileRouteMode; epoch: string; valid: boolean }
}
export type LocalHost = PairedHostProfile & { history?: ConnectionHistory }

export function restoreHost(saved: LocalHost): HostRuntimeView {
  // A legacy enterprise token must neither leave this device nor survive migration.
  const { history = {}, relayToken: legacy, ...identity } = saved
  const profile = legacy
    ? { ...identity, relayUrl: undefined, relayUnavailable: '请通过原私网刷新授权，或在可信桌面生成修复码。' }
    : identity
  return {
    profile,
    history,
    lastSync: history.lastSync,
    route: null,
    state: history.blockedFingerprint ? 'fingerprint_mismatch' : 'host_offline',
    expectedFingerprint: history.blockedFingerprint ? profile.hostFingerprint : undefined,
    actualFingerprint: history.blockedFingerprint,
    lastSeenAt: history.lastSeenAt ?? null,
    supportsDispatch: false,
    platform: '',
    stalled: false,
    synced: false,
    syncing: false,
    syncError: '',
    projects: [],
    authority: 0,
    statusMessage: '',
    l2WindowExpiresAt: null,
    overviewItems: [],
    botsCatalog: null,
    l1Drafts: [],
    deliveries: [],
    specs: [],
    recentAudit: [],
  }
}

export function hasCredentials(host: HostRuntimeView) {
  return !!(host.profile.deviceId && host.profile.devicePrivKey && host.profile.devicePubKey)
}

export function pathLabel(profile: { directUrl?: string; relayUrl?: string }) {
  return (
    [profile.directUrl && '私网直连', profile.relayUrl && relayLabel(profile.relayUrl)].filter(Boolean).join('与') || '暂无路径'
  )
}

export async function reviewInvitation(uri: string, target?: HostRuntimeView) {
  const qr = parsePairingUri(uri)
  if (!(Date.parse(qr.expiresAt) > Date.now())) throw Error('邀请已失效，请在可信桌面重新生成。')
  if (target) {
    if (!hasCredentials(target)) throw Error('缺少原设备凭据，请在可信桌面处理原登记，再按新设备配对。')
    if (qr.hostId !== target.profile.hostId) throw Error('不是所选主机的修复码，请核对主机指纹。')
    if (!qr.repairDeviceId || qr.repairDeviceId !== target.profile.deviceId)
      throw Error('需要这台 iPhone 的原设备修复码，不能使用新增邀请或其他设备的修复码。')
    await assertHostFingerprintMatch(target.profile.hostFingerprint, qr.hostPubKey)
  } else if (qr.repairDeviceId) {
    throw Error('这是原设备专用修复码。请从原手机上的对应主机进入修复。')
  }
  const identity = await assertHostFingerprintMatch(qr.hostFingerprint, qr.hostPubKey)
  return { ...qr, hostFingerprint: identity.fingerprint, shortFingerprint: identity.shortFingerprint }
}

export async function readHostStatus(client: MobileHostTunnelClient, repairCode?: string) {
  const profile = client.getProfile()
  const response = await client.request<Row>({
    method: 'GET',
    path: '/api/mobile/self/status',
    repairCode,
    timeoutMs: 8000,
  })
  if (response.status !== 200) throw Error('主机未确认本机授权，请回可信桌面核对设备列表。')
  const status = row(response.body),
    device = row(status.device)
  if (status.hostFingerprint && status.hostFingerprint !== profile.hostFingerprint)
    throw new HostFingerprintMismatchError(profile.hostFingerprint, str(status.hostFingerprint))
  if (
    status.hostId !== profile.hostId ||
    status.hostFingerprint !== profile.hostFingerprint ||
    (status.deviceId !== undefined && status.deviceId !== profile.deviceId) ||
    device.deviceId !== profile.deviceId ||
    typeof device.highPrivilege !== 'boolean' ||
    typeof status.stalled !== 'boolean'
  )
    throw Error('未能核实原主机和原设备授权，请回可信桌面核对。')
  return status
}

export function observedProfile(profile: PairedHostProfile, status: Row): PairedHostProfile {
  const controlsRelay = typeof status.relayUrl === 'string'
  // Only a temporary interruption on the same approved endpoint retains its
  // grant. A policy change, a disabled relay or a new address must drop it.
  const interrupted =
    controlsRelay &&
    !status.relayUrl &&
    !!profile.relayGrant &&
    !!profile.relayUrl &&
    status.relayRetryUrl === profile.relayUrl
  const relayUrl = controlsRelay && !interrupted ? str(status.relayUrl) || undefined : profile.relayUrl
  return {
    ...profile,
    hostAlias: str(status.hostAlias, profile.hostAlias),
    hostMode:
      status.hostMode === 'daemon' || status.hostMode === 'desktop' ? status.hostMode : profile.hostMode,
    highPrivilege: row(status.device).highPrivilege === true,
    canDeliver: status.canDeliver === true,
    // An empty direct address can mean that the approved private network is
    // temporarily absent. Keep the pinned candidate for the next recovery.
    directUrl: status.directEnabled === false ? undefined : str(status.directUrl, profile.directUrl) || undefined,
    relayUrl,
    relayGrant:
      controlsRelay && !interrupted ? (relayUrl && str(status.relayGrant)) || undefined : profile.relayGrant,
    relayUnavailable: controlsRelay ? str(status.relayUnavailable) || undefined : profile.relayUnavailable,
  }
}

export function staleHistory(history: ConnectionHistory): ConnectionHistory {
  return history.external?.valid ? { ...history, external: { ...history.external, valid: false } } : history
}

// Only a fresh encrypted status obtained on a known external network is evidence.
// Epoch changes cover service restarts and relay changes even while the phone slept.
export function observeConnection(
  host: HostRuntimeView,
  profile: PairedHostProfile,
  status: Row,
  route: MobileRouteMode,
  network: NetworkKind,
  endpoint: string | undefined,
) {
  const epoch = str(status.connectivityEpoch)
  const at = new Date(Math.max(Date.now(), Date.parse(host.lastSeenAt ?? '') || 0)).toISOString()
  const changed =
    profile.relayUrl !== host.profile.relayUrl ||
    profile.directUrl !== host.profile.directUrl ||
    profile.relayGrant !== host.profile.relayGrant
  const interrupted =
    changed ||
    status.stalled ||
    (profile.relayUrl && status.relayOnline === false) ||
    !epoch ||
    epoch !== host.history.external?.epoch
  const history: ConnectionHistory = {
    ...(interrupted ? staleHistory(host.history) : host.history),
    lastSeenAt: at,
  }
  delete history.pairingPending
  const sameEndpoint = endpoint && endpoint === (route === 'relay' ? profile.relayUrl : profile.directUrl)
  if (
    sameEndpoint &&
    network === 'cellular' &&
    !status.stalled &&
    (route !== 'relay' || status.relayOnline !== false)
  )
    history.external = { at, route, epoch, valid: true }
  const relayVerified =
    (!!sameEndpoint && route === 'relay' && status.relayOnline !== false) ||
    (!changed && status.relayOnline !== false && !!epoch && epoch === host.serviceEpoch && host.relayVerified)
  return {
    profile,
    history,
    lastSeenAt: at,
    serviceEpoch: epoch,
    relayVerified,
    relayOnline: typeof status.relayOnline === 'boolean' ? status.relayOnline : undefined,
  }
}
