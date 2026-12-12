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
    })

    const errors: string[] = []
    let deliveredDevices = 0
    let deliveredWecom = false
    let deliveredFeishu = false

    const bridge = cfg.pushBridge
    if (bridge.enabledCategories[input.category] === false) {
      return { payload, deliveredDevices, deliveredWecom, deliveredFeishu, errors }
    }

    // 1. Native device push (iOS APNs / optional Android FCM gateway) — active devices only!
    const activeDevices = this.mobileControl.listActiveDevices()
    for (const dev of activeDevices) {
      if (!dev.pushToken || dev.pushChannel === 'none') continue
      if (dev.pushCategories[input.category] === false) continue
      const gatewayUrl = dev.pushChannel === 'apns' ? bridge.apnsGatewayUrl : bridge.fcmGatewayUrl
      const gatewayToken = dev.pushChannel === 'apns' ? bridge.apnsGatewayToken : bridge.fcmGatewayToken
      if (!gatewayUrl) continue
      try {
        const res = await this.fetcher(gatewayUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(gatewayToken ? { Authorization: `Bearer ${gatewayToken}` } : {}),
          },
          body: JSON.stringify({
            channel: dev.pushChannel,
            deviceToken: dev.pushToken,
            notification: {
              title: payload.title,
              body: payload.body,
            },
            data: {
              schemaVersion: payload.schemaVersion,
              hostId: payload.hostId,
              shortFingerprint: payload.shortFingerprint,
              category: payload.category,
              pendingCount: String(payload.pendingCount),
              deepLink: payload.deepLink,
            },
          }),
          signal: AbortSignal.timeout(5000),
        })
        if (res.ok) deliveredDevices += 1
        else errors.push(`${dev.pushChannel}(${dev.deviceId}): HTTP ${res.status}`)
      } catch (err) {
        errors.push(`${dev.pushChannel}(${dev.deviceId}): ${err instanceof Error ? err.message : String(err)}`)
      }
    }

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
                template: input.category === 'waitingInput' || input.category === 'suspended' ? 'orange' : 'blue',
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
                  elements: [
                    { tag: 'plain_text', content: '零明文脱敏提醒 · 未配对设备无法查看任何正文' },
                  ],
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
