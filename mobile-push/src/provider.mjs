import { connect } from 'node:http2'
import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'

const b64 = (data) => Buffer.from(JSON.stringify(data)).toString('base64url')
export function provider(env) {
  const mode = env.YSS_PUSH_ENV || 'mock'
  if (mode === 'mock') return { mode, send: async () => 'simulated' }
  const team = env.APNS_TEAM_ID,
    kid = env.APNS_KEY_ID
  if (
    !['sandbox', 'production'].includes(mode) ||
    !/^[A-Z0-9]{10}$/.test(team || '') ||
    !/^[A-Z0-9]{10}$/.test(kid || '')
  )
    throw Error('提供方环境或身份无效')
  const key = createPrivateKey(readFileSync(env.APNS_KEY_FILE))
  if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw Error('提供方密钥不匹配')
  let issued = 0,
    jwt = ''
  function token() {
    const now = Math.floor(Date.now() / 1000)
    if (now - issued > 2400) {
      const head = b64({ alg: 'ES256', kid }) + '.' + b64({ iss: team, iat: now })
      jwt =
        head +
        '.' +
        sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
      issued = now
    }
    return jwt
  }
  return {
    mode,
    send: (device, payload, expires) =>
      new Promise((resolve) => {
        const client = connect(
          mode === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com',
        )
        const finish = (state) => {
          clearTimeout(timer)
          client.destroy()
          resolve(state)
        }
        const timer = setTimeout(() => finish('unknown'), 4000)
        client.on('error', () => finish('unknown'))
        const req = client.request({
          ':method': 'POST',
          ':path': '/3/device/' + device,
          authorization: 'bearer ' + token(),
          'apns-topic': 'com.yss.bot.mobile',
          'apns-push-type': 'alert',
          'apns-expiration': String(Math.floor(expires / 1000)),
        })
        let status,
          text = ''
        req.on('response', (h) => (status = h[':status']))
        req.on('error', () => finish('unknown'))
        req.on('data', (d) => {
          if (text.length < 1024) text += d
        })
        req.on('end', () => {
          let reason
          try {
            reason = JSON.parse(text).reason
          } catch {}
          finish(
            status === 200
              ? 'apple'
              : status === 410 || ['BadDeviceToken', 'DeviceTokenNotForTopic'].includes(reason)
                ? 'invalid'
                : status === 403
                  ? 'credentials'
                  : status === 429
                    ? 'limited'
                    : status >= 500
                      ? 'temporary'
                      : 'rejected',
          )
        })
        req.end(JSON.stringify(payload))
      }),
  }
}
