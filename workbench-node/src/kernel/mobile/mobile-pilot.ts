import { createHmac, createPrivateKey, createPublicKey, diffieHellman } from 'node:crypto'
import { WorkbenchError } from '../../protocol.js'
import type { MobileDeviceRepository, StoredMobileHostConfig } from '../storage/mobile-device-repository.js'
import { modeOf, nonce, officialEndpoint, serviceOf } from './mobile-private.js'

type Challenge = { challenge: string; ephemeral: string; mode: string }
type Binding = Challenge & { generation: string; service: string }
function fail(status = 503): never {
  throw new WorkbenchError(
    'INVALID_INPUT',
    status === 429
      ? '服务限流，请稍后测试。'
      : status === 403
        ? '试点身份或凭据无效。'
        : '试点网关不可达或配置不匹配。',
    status,
  )
}
async function post(endpoint: string, path: string, body: unknown) {
  try {
    const url = new URL(endpoint)
    if (
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      url.username ||
      url.password
    )
      fail()
    const r = await fetch(new URL(path, url), {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(5500),
      body: JSON.stringify(body),
    })
    if (!r.ok) fail(r.status)
    return (await r.json()) as Challenge & { state: string }
  } catch (e) {
    if (e instanceof WorkbenchError) throw e
    fail()
  }
}
async function challenge(cfg: StoredMobileHostConfig, endpoint: string) {
  const { challenge, ephemeral, mode } = await post(endpoint, '/challenge', { host: cfg.hostId })
  if (
    !/^[0-9a-f]{32}$/.test(challenge) ||
    !/^[\w-]{43}$/.test(ephemeral) ||
    mode !== (process.env.YSS_PILOT_PUSH_ENV || 'mock')
  )
    fail()
  return { challenge, ephemeral, mode }
}
async function request(
  cfg: StoredMobileHostConfig,
  action: string,
  data: unknown,
  issued?: Challenge,
  endpoint = officialEndpoint(),
) {
  const c = issued ?? (await challenge(cfg, endpoint))
  const secret = diffieHellman({
    privateKey: createPrivateKey({
      key: Buffer.from(cfg.hostPrivKey, 'base64url'),
      format: 'der',
      type: 'pkcs8',
    }),
    publicKey: createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: c.ephemeral }, format: 'jwk' }),
  })
  const mac = createHmac('sha256', secret)
    .update(JSON.stringify(['yss-push-host-v1', c.challenge, cfg.hostId, c.mode, action, data]))
    .digest('base64url')
  const result = await post(endpoint, '/request', {
    host: cfg.hostId,
    challenge: c.challenge,
    mac,
    action,
    data,
  })
  if (result.mode !== c.mode) fail()
  return result.state
}

export class MobilePilot {
  private readonly pending = new Map<string, Binding>()
  private flushing = false
  constructor(private repo: MobileDeviceRepository) {
    setInterval(() => void this.flush(), 60000).unref()
    queueMicrotask(() => void this.flush())
  }
  async issue(id: string, service: string) {
    const cfg = this.repo.findHostConfig()
    if (!cfg || modeOf(cfg.pushBridge) !== 'official' || service !== serviceOf(cfg.pushBridge)) fail()
    const value = { ...(await challenge(cfg, officialEndpoint())), generation: nonce(), service }
    if (this.repo.findDevice(id)?.status !== 'active') fail(403)
    this.pending.set(id, value)
    return value
  }
  async bind(id: string, token: string, signature: string, generation: string) {
    const cfg = this.repo.findHostConfig(),
      device = this.repo.findDevice(id),
      c = this.pending.get(id)
    this.pending.delete(id)
    if (
      !cfg ||
      device?.status !== 'active' ||
      !c ||
      generation !== c.generation ||
      serviceOf(cfg.pushBridge) !== c.service
    )
      fail(403)
    try {
      const result = await request(
        cfg,
        'bind',
        { device: device.devicePubKey, generation, token, signature },
        c,
      )
      const live = this.repo.findHostConfig()
      if (
        result !== 'bound' ||
        !live ||
        serviceOf(live.pushBridge) !== c.service ||
        this.repo.findDevice(id)?.status !== 'active'
      )
        fail()
      return c
    } catch (e) {
      this.retire(generation)
      throw e
    }
  }
  async send(
    cfg: StoredMobileHostConfig,
    generation: string,
    handle: string,
    hint: string,
    expires: number,
    relevant: () => boolean,
  ) {
    await this.flush()
    const data = { generation, handle, hint, event: handle, expires }
    for (let retry = 0; retry < 2; retry++) {
      const c = await challenge(cfg, officialEndpoint())
      if (!relevant() || expires <= Date.now()) return 'expired'
      let state: string
      try {
        state = await request(cfg, 'deliver', data, c)
      } catch {
        state = await request(cfg, 'status', { generation, event: handle })
      }
      if (state !== 'temporary' || retry) return state
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
    return 'unknown'
  }
  retire(generation?: string) {
    if (!generation) return
    this.repo.enqueueRetirement(generation)
    void this.flush()
  }
  async flush() {
    if (this.flushing || !officialEndpoint()) return
    this.flushing = true
    try {
      const cfg = this.repo.findHostConfig()
      if (!cfg) return
      for (const generation of this.repo.retirements()) {
        if ((await request(cfg, 'revoke', { generation })) === 'revoked')
          this.repo.dequeueRetirement(generation)
      }
    } catch {
      /* The local grant is already gone. Retry tombstones on reconnect. */
    } finally {
      this.flushing = false
    }
  }
}
