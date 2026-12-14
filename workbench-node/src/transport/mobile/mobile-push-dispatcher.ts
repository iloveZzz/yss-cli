import { WorkbenchError } from '../../protocol.js'
import { diagnosis, digest, nonce, modeOf, type PushState } from '../../kernel/mobile/mobile-private.js'
import type { MobileControlService } from '../../kernel/mobile/mobile-control-service.js'
import {
  buildZeroPlaintextPushPayload,
  type PushEventCategory,
  type ZeroPlaintextPushPayload,
} from '../../protocol/mobile-e2ee.js'

export interface PushDispatchResult {
  readonly payload: ZeroPlaintextPushPayload
  readonly deliveredDevices: number
  readonly deliveredWecom: boolean
  readonly deliveredFeishu: boolean
  readonly errors: string[]
}

export type PushHttpFetcher = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>

/**
 * FR-09 / MOB-03 Zero-Plaintext Dual-Channel Push Dispatcher.
 *
 * Security invariants:
 * - Strictly strips all code, file paths, diffs, prompts, and question text via `buildZeroPlaintextPushPayload`.
 * - Dispatches independently to native device push gateways (iOS APNs / Android FCM) and optional WeCom/Feishu webhooks.
 * - Immediately skips any device that has been revoked (its pushToken is purged synchronously on revoke).
 * - Never embeds lock-screen approve buttons.
 */
export class MobilePushDispatcher {
  private readonly fetcher: PushHttpFetcher

  constructor(
    private readonly mobileControl: MobileControlService,
    options: { readonly fetcher?: PushHttpFetcher } = {},
  ) {
    this.fetcher = options.fetcher ?? ((url, init) => fetch(url, init))
  }

  async dispatchEvent(input: {
    readonly category: PushEventCategory
    readonly pendingCount: number
    readonly conversationId?: string
    readonly jobId?: string
    readonly requestId?: string
    readonly matterId?: string
    readonly cardVersion?: string
    readonly mandateId?: string
    readonly status?: string
    readonly resultVersion?: string
    readonly testDevice?: string
    readonly matterEnd?: boolean
    readonly stillRelevant?: () => boolean
  }): Promise<PushDispatchResult> {
    const cfg = await this.mobileControl.ensureHostConfig()
    const payload = buildZeroPlaintextPushPayload({
      hostId: cfg.hostId,
      hostAlias: cfg.hostAlias,
      shortFingerprint: cfg.shortFingerprint,
      category: input.category,
      pendingCount: input.pendingCount,
      conversationId: input.conversationId,
      jobId: input.jobId,
      requestId: input.requestId,
      matterId: input.matterId,
      cardVersion: input.cardVersion,
      mandateId: input.mandateId,
      resultVersion: input.resultVersion,
    })

    const errors: string[] = []
    let deliveredDevices = 0
    let deliveredWecom = false
    let deliveredFeishu = false

    const bridge = cfg.pushBridge
    const result = () => ({ payload, deliveredDevices, deliveredWecom, deliveredFeishu, errors })
    const test = input.testDevice !== undefined
    if (!test && bridge.enabledCategories[input.category] === false) return result()
    const devices = this.mobileControl
      .listActiveDevices()
      .filter((d) => !test || d.deviceId === input.testDevice)
    if (test && devices.length !== 1) {
      errors.push('请选择一台有效的目标设备。')
      return result()
    }
    for (const listed of devices) {
      const id = listed.deviceId
      const dev = this.mobileControl.findDevice(id)
      if (!dev || dev.status !== 'active') continue
      const liveBridge = (await this.mobileControl.ensureHostConfig()).pushBridge
      if (JSON.stringify(liveBridge) !== JSON.stringify(bridge)) break
      if (this.mobileControl.findDevice(id)?.status !== 'active') continue
      const eligible = () => {
        const { push, follows } = this.mobileControl.privateFor(id)
        if (test) return true
        if (input.stillRelevant && !input.stillRelevant()) return false
        if (!push?.focused) return !input.matterEnd
        if (input.category === 'waitingInput' || input.category === 'suspended') return true
        if (input.status === 'canceled' || input.status === 'cancelled') return false
        if (!input.matterId && (input.status === 'failed' || input.status === 'interrupted')) return true
        return !!follows?.some(
          (f) =>
            f.conversationId === input.conversationId &&
            (input.matterId
              ? input.matterEnd && f.matterId === input.matterId
              : !f.matterId && f.jobId === input.jobId),
        )
      }
      if (!eligible()) continue
      let state = this.mobileControl.privateFor(id).push ?? {}
      const diag = diagnosis(cfg, dev, state)
      const gatewayUrl = dev.pushChannel === 'fcm' ? bridge.fcmGatewayUrl : bridge.apnsGatewayUrl
      const gatewayToken = dev.pushChannel === 'fcm' ? bridge.fcmGatewayToken : bridge.apnsGatewayToken
      if (!test && dev.pushCategories[input.category] === false) continue
      if (test && !Object.values(bridge.enabledCategories).some(Boolean)) {
        errors.push('主机已关闭全部提醒类别。')
        continue
      }
      if (dev.pushChannel !== 'fcm' && !diag.configured) {
        if (test) errors.push('未配置通知通道，请在 Mac 选择并保存。')
        continue
      }
      if (
        !diag.bound ||
        dev.pushChannel === 'none' ||
        state.permission === 'denied' ||
        state.registration === 'failed'
      ) {
        if (test) errors.push('目标手机未订阅，请在手机主机详情开启。')
        continue
      }
      const now = Date.now(),
        handle = nonce(),
        expires = now + (test ? 300000 : 1800000)
      const event = test ? handle : digest(payload.deepLink)
      const notices = (state.notices ?? []).filter((n) => n.expires > now)
      if (notices.some((n) => n.event === event)) continue
      const hint = digest(cfg.hostFingerprint + ':' + id + ':' + handle).slice(0, 24)
      const deepLink = 'yssbot://open?notice=' + handle + '&hint=' + hint
      const notice = { handle, url: test ? '' : payload.deepLink, expires, test, event }
      state = {
        ...state,
        notices: [...notices.slice(-127), notice],
        gateway: '正在请求',
        apple: '未知',
        at: new Date().toISOString(),
        ...(test ? { test: handle, openedAt: undefined } : {}),
      }
      this.mobileControl.updatePrivate(id, { push: state })
      let invalid = false
      let message = '网关不可达，请检查连接',
        ok = false,
        apple = '未知'
      try {
        if (modeOf(bridge) === 'official' && dev.pushChannel === 'apns') {
          if (!state.binding) throw Error()
          const outcome = await this.mobileControl.pilot.send(
            cfg,
            state.binding,
            handle,
            hint,
            expires,
            () => {
              const live = this.mobileControl.findDevice(id)
              if (live?.status !== 'active' || (!test && !live.pushCategories[input.category])) return false
              const latest = this.mobileControl.privateFor(id).push
              return (
                latest?.binding === state.binding &&
                latest?.permission !== 'denied' &&
                latest?.registration !== 'failed' &&
                (test ? latest?.test === handle : eligible())
              )
            },
          )
          ok = ['apple', 'simulated'].includes(outcome)
          invalid = outcome === 'invalid'
          apple = outcome === 'apple' ? '已受理' : outcome === 'simulated' ? '未调用（模拟）' : '未知'
          message =
            outcome === 'simulated'
              ? '模拟网关已受理'
              : ok
                ? '网关已受理'
                : invalid
                  ? '令牌失效，请重新订阅'
                  : outcome === 'limited'
                    ? '服务限流，请稍后测试'
                    : outcome === 'credentials'
                      ? '请更新 Apple 凭据'
                      : outcome === 'unknown'
                        ? '投递状态未知，请查询网关'
                        : '网关未受理，请检查服务'
        } else {
          if (!gatewayUrl) throw Error()
          const res = await this.fetcher(gatewayUrl, {
            method: 'POST',
            redirect: 'error',
            headers: {
              'Content-Type': 'application/json',
              ...(gatewayToken ? { Authorization: 'Bearer ' + gatewayToken } : {}),
            },
            body: JSON.stringify({
              channel: dev.pushChannel,
              deviceToken: dev.pushToken,
              notification: { title: payload.title, body: payload.body },
              data: {
                schemaVersion: 1,
                deepLink: (!state.service || state.legacyLinks) && !test ? payload.deepLink : deepLink,
              },
            }),
            signal: AbortSignal.timeout(5000),
          })
          ok = res.ok
          message = ok
            ? '网关已受理'
            : res.status === 429
              ? '服务限流，稍后测试'
              : res.status === 401 || res.status === 403
                ? '凭据失效，请在 Mac 更新'
                : '网关拒绝 · ' + res.status
        }
      } catch (e) {
        if (e instanceof WorkbenchError) message = e.message
      }
      if (this.mobileControl.findDevice(id)?.status !== 'active') continue
      const current = this.mobileControl.privateFor(id).push
      if (!current?.notices?.some((n) => n.handle === handle)) continue
      const update: PushState = {
        ...current,
        notices: current.notices.flatMap((n) =>
          n.handle !== handle ? [n] : ok ? [{ ...n, accepted: true }] : [],
        ),
      }
      if (invalid) {
        this.mobileControl.updateDevicePushRegistration(id, { pushChannel: 'none', pushToken: '' })
        Object.assign(update, {
          binding: undefined,
          invalidToken: current.tokenDigest,
          notices: [],
          test: undefined,
          openedAt: undefined,
        })
      }
      if (current.at === state.at) Object.assign(update, { gateway: message, apple })
      this.mobileControl.updatePrivate(id, { push: update })
      if (ok) deliveredDevices++
      else errors.push(message)
    }
    if (test || input.matterEnd || (input.stillRelevant && !input.stillRelevant())) return result()

    // 2. Optional WeCom (企业微信) zero-plaintext desensitized webhook alert with Deep Link
    if (bridge.wecomWebhookUrl) {
      try {
        const res = await this.fetcher(bridge.wecomWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            msgtype: 'markdown',
            markdown: {
              content: [
                `**${payload.title}**`,
                `> ${payload.body}`,
                `> [在 YSS Bot 移动应用中查看加密详情](${payload.deepLink})`,
                `> *(零明文脱敏提醒 · 请在已配对的 YSS Bot 移动应用内查看)*`,
              ].join('\n'),
            },
          }),
          signal: AbortSignal.timeout(5000),
        })
        if (res.ok) deliveredWecom = true
        else errors.push(`wecom: HTTP ${res.status}`)
      } catch (err) {
        errors.push(`wecom: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // 3. Optional Feishu (飞书) zero-plaintext desensitized webhook card with Deep Link
    if (bridge.feishuWebhookUrl) {
      try {
        const res = await this.fetcher(bridge.feishuWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            msg_type: 'interactive',
            card: {
              header: {
                title: { tag: 'plain_text', content: payload.title },
                template:
                  input.category === 'waitingInput' || input.category === 'suspended' ? 'orange' : 'blue',
              },
              elements: [
                { tag: 'div', text: { tag: 'plain_text', content: payload.body } },
                {
                  tag: 'action',
                  actions: [
                    {
                      tag: 'button',
                      text: { tag: 'plain_text', content: '打开 YSS Bot 移动应用查看' },
                      type: 'primary',
                      url: payload.deepLink,
                    },
                  ],
                },
                {
                  tag: 'note',
                  elements: [{ tag: 'plain_text', content: '零明文脱敏提醒 · 未配对设备无法查看任何正文' }],
                },
              ],
            },
          }),
          signal: AbortSignal.timeout(5000),
        })
        if (res.ok) deliveredFeishu = true
        else errors.push(`feishu: HTTP ${res.status}`)
      } catch (err) {
        errors.push(`feishu: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    return { payload, deliveredDevices, deliveredWecom, deliveredFeishu, errors }
  }
}
