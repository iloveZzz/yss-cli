import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import {
  generateKeyPairSync,
  createPublicKey,
  randomBytes,
  createHmac,
  createCipheriv,
  createDecipheriv,
  diffieHellman,
  timingSafeEqual,
  createHash,
} from 'node:crypto'
import { provider } from './provider.mjs'

const id = (v) => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)
const hash = (s) => createHash('sha256').update(s).digest('hex')
const only = (value, keys) => Object.keys(value).sort().join(',') === keys.split(' ').sort().join(',')
const check = (condition, status = 400) => {
  if (!condition) throw status
}
const proof = (key, pub, data, actual) => {
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: pub }, format: 'jwk' })
  const secret = diffieHellman({ privateKey: key, publicKey })
  const expected = createHmac('sha256', secret).update(JSON.stringify(data)).digest()
  const received = Buffer.from(String(actual), 'base64url')
  check(received.length === 32 && timingSafeEqual(expected, received), 403)
}
export function createGateway({ dbPath, key, pilots, delivery }) {
  check(Buffer.isBuffer(key) && key.length === 32 && pilots && Object.keys(pilots).length > 0)
  const db = new DatabaseSync(dbPath)
  db.exec(`PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS bindings(scope TEXT, device TEXT, generation TEXT, secret BLOB, expires INTEGER, PRIMARY KEY(scope,device));
    CREATE TABLE IF NOT EXISTS retired(scope TEXT, generation TEXT, expires INTEGER, PRIMARY KEY(scope,generation));
    CREATE TABLE IF NOT EXISTS events(scope TEXT, generation TEXT, event TEXT, state TEXT, expires INTEGER, PRIMARY KEY(scope,generation,event));`)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  const get = (sql, ...args) => db.prepare(sql).get(...args)
  const challenges = new Map(),
    limits = new Map()
  const mode = delivery.mode
  let active = 0
  function clean() {
    const now = Date.now()
    for (const [k, v] of challenges) if (v.expires <= now) challenges.delete(k)
    for (const [k, v] of limits) if (v.until <= now) limits.delete(k)
    for (const table of ['events', 'bindings', 'retired'])
      run('DELETE FROM ' + table + ' WHERE expires<=?', now)
  }
  function limit(name, n) {
    const count = limits.get(name) ?? { until: Date.now() + 60000, n: 0 }
    limits.set(name, count)
    check(++count.n <= n, 429)
  }
  const timer = setInterval(clean, 30000).unref()
  function encrypt(token, aad) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(aad))
    return Buffer.concat([iv, cipher.update(token), cipher.final(), cipher.getAuthTag()])
  }
  function decrypt(data, aad) {
    const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
    cipher.setAAD(Buffer.from(aad))
    cipher.setAuthTag(data.subarray(-16))
    return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString()
  }
  async function handle(path, input) {
    const { host, challenge, mac, action, data } = input
    check(typeof host === 'string' && Object.hasOwn(pilots, host), 403)
    const pilot = pilots[host]
    const scope = hash(JSON.stringify([mode, 'com.yss.bot.mobile', host, pilot.key]))
    clean()
    if (path === '/challenge') {
      check(only(input, 'host'))
      limit(scope, 240)
      check(challenges.size < 256, 429)
      const pair = generateKeyPairSync('x25519')
      const challenge = randomBytes(16).toString('hex')
      challenges.set(challenge, { scope, key: pair.privateKey, expires: Date.now() + 30000 })
      return { challenge, ephemeral: pair.publicKey.export({ format: 'jwk' }).x, mode }
    }
    check(path === '/request' && only(input, 'host challenge mac action data') && id(challenge))
    const c = challenges.get(challenge)
    challenges.delete(challenge)
    check(c?.scope === scope && c.expires > Date.now(), 403)
    proof(c.key, pilot.key, ['yss-push-host-v1', challenge, host, mode, action, data], mac)
    const { generation, device, token, handle, hint, event, expires } = data
    check(id(generation))
    if (action === 'revoke') {
      check(only(data, 'generation'))
      run('INSERT OR REPLACE INTO retired VALUES(?,?,?)', scope, generation, Date.now() + 120000)
      run('DELETE FROM bindings WHERE scope=? AND generation=?', scope, generation)
      run('DELETE FROM events WHERE scope=? AND generation=?', scope, generation)
      return { state: 'revoked' }
    }
    if (action === 'bind') {
      check(
        only(data, 'generation device token signature') &&
          typeof token === 'string' &&
          /^(?:[0-9a-f]{2}){16,256}$/.test(token),
      )
      check(Array.isArray(pilot.devices) && pilot.devices.includes(device), 403)
      check(!get('SELECT 1 FROM retired WHERE scope=? AND generation=?', scope, generation), 409)
      proof(
        c.key,
        device,
        ['yss-push-device-v1', challenge, host, mode, generation, hash(token)],
        data.signature,
      )
      const slot = hash(device)
      const aad = scope + slot + generation
      run(
        'INSERT OR REPLACE INTO bindings VALUES(?,?,?,?,?)',
        scope,
        slot,
        generation,
        encrypt(token, aad),
        Date.now() + 30 * 86400000,
      )
      return { state: 'bound' }
    }
    const record = get('SELECT * FROM bindings WHERE scope=? AND generation=?', scope, generation)
    if (!record || !Array.isArray(pilot.devices) || !pilot.devices.some((pub) => hash(pub) === record.device))
      return { state: 'invalid' }
    if (action === 'status') {
      check(only(data, 'generation event') && id(event))
      return {
        state:
          get('SELECT state FROM events WHERE scope=? AND generation=? AND event=?', scope, generation, event)
            ?.state ?? 'unknown',
      }
    }
    check(
      action === 'deliver' &&
        only(data, 'generation handle hint event expires') &&
        id(handle) &&
        id(event) &&
        typeof hint === 'string' &&
        /^[a-f0-9]{24}$/.test(hint) &&
        Number.isSafeInteger(expires) &&
        expires > Date.now() &&
        expires <= Date.now() + 1800000,
    )
    const existing = get(
      'SELECT state FROM events WHERE scope=? AND generation=? AND event=?',
      scope,
      generation,
      event,
    )
    if (existing) return { state: existing.state }
    limit(scope + record.device, 30)
    limit(scope + 'deliver', 90)
    check(active < 12, 429)
    const target = decrypt(record.secret, scope + record.device + generation)
    run('INSERT INTO events VALUES(?,?,?,?,?)', scope, generation, event, 'unknown', expires)
    active++
    let state = 'unknown'
    try {
      state = await delivery.send(
        target,
        {
          aps: { alert: { title: 'YSS Bot', body: '有一项工作需要你查看。' }, sound: 'default' },
          deepLink: 'yssbot://open?notice=' + handle + '&hint=' + hint,
        },
        expires,
      )
    } finally {
      active--
    }
    if (state === 'invalid') run('DELETE FROM bindings WHERE scope=? AND generation=?', scope, generation)
    if (state === 'temporary' || state === 'limited')
      run('DELETE FROM events WHERE scope=? AND generation=? AND event=?', scope, generation, event)
    else
      run(
        'UPDATE events SET state=? WHERE scope=? AND generation=? AND event=?',
        state,
        scope,
        generation,
        event,
      )
    return { state }
  }
  const server = createServer({ requestTimeout: 6000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    try {
      check(req.method === 'POST' && req.headers['content-type'] === 'application/json')
      let body = ''
      for await (const part of req) {
        body += part
        check(body.length <= 4096, 413)
      }
      const result = await handle(req.url, JSON.parse(body))
      res.end(JSON.stringify({ ...result, mode }))
    } catch (e) {
      res.statusCode = typeof e === 'number' ? e : 400
      res.end(JSON.stringify({ state: res.statusCode === 429 ? 'limited' : 'rejected' }))
    }
  })
  server.on('close', () => {
    clearInterval(timer)
    db.close()
  })
  return server
}
if (import.meta.main) {
  process.umask(0o077)
  try {
    const env = process.env
    const server = createGateway({
      dbPath: env.YSS_PUSH_DB || 'pilot.sqlite',
      key: Buffer.from(env.YSS_PUSH_KEY || '', 'base64'),
      pilots: JSON.parse(env.YSS_PUSH_PILOTS || '{}'),
      delivery: provider(env),
    })
    server.listen(Number(env.PORT || 8794), '127.0.0.1')
  } catch {
    console.error('隔离推送网关启动失败，请核对配置与密钥。')
    process.exitCode = 1
  }
}
