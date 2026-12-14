import { createHash, createHmac } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { BlockList, isIPv4 } from 'node:net'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { WorkbenchError } from '../../protocol.js'
import type { MobileHostConfigPatch } from '../../protocol/contracts/mobile.js'
import type { StoredMobileHostConfig, StoredPushBridgeConfig } from '../storage/mobile-device-repository.js'

const run = promisify(execFile)
const local = new BlockList()
local.addSubnet('10.0.0.0', 8)
local.addSubnet('172.16.0.0', 12)
local.addSubnet('192.168.0.0', 16)
const overlay = new BlockList()
overlay.addSubnet('100.64.0.0', 10)

export interface PrivateNetwork {
  id: string
  name: string
  address: string
  prefix: number
}

/** A reused RFC1918 address alone does not identify the network. Use the OS network signature. */
export async function currentPrivateNetworks(): Promise<PrivateNetwork[]> {
  if (process.platform !== 'darwin') return []
  const networks: PrivateNetwork[] = []
  const entries = Object.entries(networkInterfaces()).filter(([name]) => /^en\d+$/.test(name))
  await Promise.all(
    entries.map(async ([name, addresses]) => {
      const candidates = addresses?.filter((a) => a.family === 'IPv4' && !a.internal && a.cidr && local.check(a.address))
      if (!candidates?.length) return
      try {
        const { stdout } = await run('/usr/sbin/ipconfig', ['getsummary', name], { timeout: 1200, maxBuffer: 65536 })
        const signature = stdout.match(/^\s*NetworkID\s*:\s*(.+)$/m)?.[1]?.trim()
        if (!signature || !/RouterARPVerified\s*:\s*(?:TRUE|1|YES)/i.test(stdout)) return
        for (const entry of candidates) {
          const prefix = Number(entry.cidr?.split('/')[1])
          if (prefix < 8 || prefix > 30 || !Number.isInteger(prefix)) continue
          const id = createHash('sha256')
            .update(JSON.stringify([name, entry.cidr, signature]))
            .digest('hex')
          networks.push({ id, name, address: entry.address, prefix })
        }
      } catch {
        /* Cannot attest the network. Do not offer this interface. */
      }
    }),
  )
  return networks.sort((a, b) => a.name.localeCompare(b.name))
}

export function localPeerAllowed(network: PrivateNetwork, address: string): boolean {
  if (!isIPv4(address) || !local.check(address)) return false
  const subnet = new BlockList()
  subnet.addSubnet(network.address, network.prefix)
  return subnet.check(address)
}

export function isOverlay(address: string) {
  return isIPv4(address) && overlay.check(address)
}

export function endpointUrl(raw: string): URL | undefined {
  if (!raw || !/^wss?:\/\//i.test(raw)) return
  try {
    const url = new URL(raw)
    if (url.username || url.password || url.search || url.hash || url.hostname === '0.0.0.0' || url.hostname === '[::]')
      return
    return url
  } catch {
    return
  }
}

export function relayEndpoint(raw: string, role: 'host' | 'mobile'): string {
  const url = endpointUrl(raw)
  if (!url) return ''
  const base = url.pathname.replace(/\/+$/, '').replace(/\/relay(?:\/(?:host|mobile))?$/i, '')
  url.pathname = base + '/relay/' + role
  return url.toString()
}

export function validInvitationEndpoint(raw: string): boolean {
  const u = endpointUrl(raw)
  if (!u) return false
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  return (
    !host.startsWith('127.') &&
    !host.startsWith('[::ffff:') &&
    host !== '[::1]' &&
    host !== 'localhost' &&
    !host.endsWith('.localhost')
  )
}

const publicHost = '124.222.97.51'
export const PUBLIC_RELAY = `wss://${publicHost}/relay/host`

// Never reuse saved enterprise credentials on the public path. Old configs had only relayUrl.
export function relayMode(cfg: StoredMobileHostConfig) {
  return cfg.relayMode ?? (cfg.relayUrl ? 'custom' : 'off')
}

export function activeRelayUrl(cfg: StoredMobileHostConfig): string {
  switch (relayMode(cfg)) {
    case 'public':
      return PUBLIC_RELAY
    case 'custom': {
      const url = endpointUrl(cfg.relayUrl)
      return url && url.hostname !== publicHost ? cfg.relayUrl : ''
    }
    default:
      return ''
  }
}

/** Resolve a settings patch against the current owner-approved network, never a wildcard. */
export async function resolveMobileHostConfig(cur: StoredMobileHostConfig, patch: MobileHostConfigPatch) {
  for (const value of [patch.relayUrl, patch.directUrl]) {
    if (value && !endpointUrl(value))
      throw new WorkbenchError('INVALID_INPUT', '请填写无账号、口令或查询参数的 WebSocket 地址。', 400)
  }
  const nextPush: StoredPushBridgeConfig = patch.pushBridge
    ? {
        ...cur.pushBridge,
        ...(patch.pushBridge.mode ? {mode:patch.pushBridge.mode}:{}),
        ...(patch.pushBridge.apnsGatewayUrl !== undefined ? { apnsGatewayUrl: patch.pushBridge.apnsGatewayUrl } : {}),
        ...(patch.pushBridge.apnsGatewayToken !== undefined ? { apnsGatewayToken: patch.pushBridge.apnsGatewayToken } : {}),
        ...(patch.pushBridge.fcmGatewayUrl !== undefined ? { fcmGatewayUrl: patch.pushBridge.fcmGatewayUrl } : {}),
        ...(patch.pushBridge.fcmGatewayToken !== undefined ? { fcmGatewayToken: patch.pushBridge.fcmGatewayToken } : {}),
        ...(patch.pushBridge.wecomWebhookUrl !== undefined ? { wecomWebhookUrl: patch.pushBridge.wecomWebhookUrl } : {}),
        ...(patch.pushBridge.feishuWebhookUrl !== undefined ? { feishuWebhookUrl: patch.pushBridge.feishuWebhookUrl } : {}),
        enabledCategories: {
          ...cur.pushBridge.enabledCategories,
          ...(patch.pushBridge.enabledCategories ?? {}),
        },
      }
    : cur.pushBridge
  const next: StoredMobileHostConfig = {
    ...cur,
    ...(patch.hostAlias !== undefined ? { hostAlias: patch.hostAlias } : {}),
    relayMode: patch.relayMode ?? (patch.relayUrl === undefined ? relayMode(cur) : patch.relayUrl ? 'custom' : 'off'),
    ...(patch.relayUrl !== undefined ? { relayUrl: patch.relayUrl } : {}),
    ...(patch.relayToken !== undefined ? { relayToken: patch.relayToken } : {}),
    ...(patch.directUrl !== undefined ? { directUrl: patch.directUrl } : {}),
    ...(patch.directListenEnabled !== undefined ? { directListenEnabled: patch.directListenEnabled } : {}),
    ...(patch.directBindHost !== undefined ? { directBindHost: patch.directBindHost } : {}),
    ...(patch.directPort !== undefined ? { directPort: patch.directPort } : {}),
    pushBridge: nextPush,
    updatedAt: new Date().toISOString(),
  }
  if (next.relayMode === 'custom' && !activeRelayUrl(next)) {
    throw new WorkbenchError('INVALID_INPUT', '请填写自定义中继地址。连接 YSS 公共中继请直接选择公共模式。', 400)
  }
  // A saved access token is scoped to its relay, including any reverse proxy prefix.
  if (patch.relayToken === undefined && relayEndpoint(cur.relayUrl, 'host') !== relayEndpoint(next.relayUrl, 'host')) {
    next.relayToken = ''
  }
  if (patch.privateNetworkId !== undefined) {
    if (patch.privateNetworkId) {
      const selected = (await currentPrivateNetworks()).find((n) => n.id === patch.privateNetworkId)
      if (!selected) throw new WorkbenchError('INVALID_INPUT', '所选网络已改变，请刷新并重新选择。', 400)
      next.privateNetworkId = selected.id
      next.directListenEnabled = true
      next.directBindHost = selected.address
      next.directUrl = ''
    } else {
      next.privateNetworkId = undefined
      next.directBindHost = '127.0.0.1'
    }
  }
  if (!next.directListenEnabled) {
    next.privateNetworkId = undefined
    next.directBindHost = '127.0.0.1'
  } else if (next.privateNetworkId) {
    if (next.directUrl || (patch.directBindHost && patch.directBindHost !== cur.directBindHost)) {
      throw new WorkbenchError('INVALID_INPUT', '当前私网由系统限定地址，不可另填直连地址。', 400)
    }
  } else {
    const advertised = endpointUrl(next.directUrl)
    if (advertised && isOverlay(advertised.hostname)) {
      if (advertised.protocol !== 'ws:' || advertised.pathname !== '/direct' || advertised.port === '0') {
        throw new WorkbenchError('INVALID_INPUT', '请填写本机 Tailscale 监听地址，如 ws://100.x.y.z:9480/direct。', 400)
      }
      next.directBindHost = advertised.hostname
      next.directPort = Number(advertised.port || 80)
    } else if (next.directBindHost !== '127.0.0.1' || (next.directUrl && advertised?.hostname !== '127.0.0.1')) {
      throw new WorkbenchError('INVALID_INPUT', '请明确选择当前私网或填写本机 Tailscale 地址。', 400)
    }
  }

  return next
}

export function grantKey(cfg: StoredMobileHostConfig) {
  return createHmac('sha256', cfg.hostPrivKey)
    .update('yss-relay-bind-v1\0' + relayEndpoint(activeRelayUrl(cfg), 'host'))
    .digest('base64url')
}
export function deviceGrant(cfg: StoredMobileHostConfig, deviceId: string) {
  return createHmac('sha256', grantKey(cfg))
    .update(JSON.stringify([cfg.hostId, deviceId]))
    .digest('base64url')
}
