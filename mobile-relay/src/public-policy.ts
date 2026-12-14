import {
  createHash,
  createHmac,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

export const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_.:-]{4,128}$/.test(value)

export function sameToken(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string') return false
  const a = Buffer.from(expected)
  const b = Buffer.from(actual)
  return a.length === b.length && timingSafeEqual(a, b)
}

function key32(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9_-]{43}$/.test(value) &&
    Buffer.from(value, 'base64url').toString('base64url') === value
  )
}

export function challengeHost({ hostId, hostPubKey, grantKey }: Record<string, unknown>) {
  if (!validId(hostId) || !key32(hostPubKey) || !key32(grantKey)) return
  const raw = Buffer.from(hostPubKey, 'base64url')
  // Reject alternate Montgomery encodings, including the top bit discarded by X25519.
  if (BigInt('0x' + Buffer.from(raw).reverse().toString('hex')) >= (1n << 255n) - 19n) return
  try {
    const hostKey = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: hostPubKey }, format: 'jwk' })
    const { privateKey, publicKey } = generateKeyPairSync('x25519')
    const secret = diffieHellman({ privateKey, publicKey: hostKey })
    if (secret.equals(Buffer.alloc(32))) return
    const ephemeralPubKey = publicKey.export({ format: 'jwk' }).x!
    const nonce = randomBytes(32).toString('base64url')
    const proof = createHmac('sha256', secret)
      .update(JSON.stringify(['yss-relay-host-v1', hostId, hostPubKey, grantKey, ephemeralPubKey, nonce]))
      .digest('base64url')
    secret.fill(0)
    return {
      hostId,
      grantKey,
      proof,
      fingerprint: createHash('sha256').update(raw).digest('base64url'),
      challenge: { type: 'host_challenge', hostId, ephemeralPubKey, nonce },
    }
  } catch {
    // OpenSSL rejects low-order points.
    return
  }
}

/** Sliding window shared across sockets. Fail closed instead of evicting an active bucket. */
export class RequestLimits {
  private readonly windows = new Map<string, number[]>()
  allow(key: string, limit: number, now = Date.now()) {
    const times = this.windows.get(key) ?? []
    while (times.length && times[0] <= now - 60_000) times.shift()
    if (times.length >= limit || (!times.length && this.windows.size >= 8192)) return false
    times.push(now)
    this.windows.set(key, times)
    return true
  }
  sweep(now: number) {
    for (const [key, times] of this.windows) if (times[times.length - 1] <= now - 60_000) this.windows.delete(key)
  }
}

const monthAt = (now: number) => new Date(now + 8 * 3600_000).toISOString().slice(0, 7)

/** One process owns this file. No grant key, temporary session or application data enters it. */
export class PublicLedger {
  private month = ''
  private forwarded = 0
  private warning = 0

  static async open(path: string, quotaBytes = 50 * 1024 ** 3) {
    if (!path || !Number.isSafeInteger(quotaBytes) || quotaBytes <= 0) throw new Error('invalid_public_relay_config')
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(path)
    try {
      db.exec(`
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS hosts(host_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS traffic(month TEXT PRIMARY KEY, bytes INTEGER NOT NULL CHECK(bytes >= 0)) STRICT;
      `)
      return new PublicLedger(db, quotaBytes)
    } catch (error) {
      db.close()
      throw error
    }
  }

  private constructor(
    private readonly db: DatabaseSync,
    private readonly quotaBytes: number,
  ) {
    this.refresh()
  }

  // The binding is only written after a valid proof, with a second conflict check at commit.
  bind(hostId: string, fingerprint: string, allowNew: () => boolean) {
    const existing = this.db.prepare('SELECT fingerprint FROM hosts WHERE host_id=?').get(hostId)
    if (existing) return existing.fingerprint === fingerprint
    if (!allowNew()) return null
    this.db.prepare('INSERT OR IGNORE INTO hosts(host_id,fingerprint) VALUES(?,?)').run(hostId, fingerprint)
    return this.db.prepare('SELECT fingerprint FROM hosts WHERE host_id=?').get(hostId)?.fingerprint === fingerprint
  }

  private refresh() {
    const month = monthAt(Date.now())
    if (month === this.month) return
    this.forwarded = Number(this.db.prepare('SELECT bytes FROM traffic WHERE month=?').get(month)?.bytes ?? 0)
    this.month = month
    this.warning = 0
    this.report()
  }

  private report() {
    const next = [100, 95, 80].find((p) => this.forwarded * 100 >= p * this.quotaBytes) ?? 0
    if (next > this.warning) {
      this.warning = next
      console.warn(JSON.stringify({ event: 'relay_quota', month: this.month, percent: next }))
    }
  }

  remaining() {
    this.refresh()
    return Math.max(0, this.quotaBytes - this.forwarded)
  }

  /** Charge each dispatched payload fragment, never a queued or dropped frame. */
  charge(bytes: number) {
    if (bytes > this.remaining()) return false
    this.db
      .prepare(
        'INSERT INTO traffic(month,bytes) VALUES(?,?) ON CONFLICT(month) DO UPDATE SET bytes=bytes+excluded.bytes',
      )
      .run(this.month, bytes)
    this.forwarded += bytes
    this.report()
    return true
  }

  stats() {
    const remainingBytes = this.remaining()
    return {
      month: this.month,
      forwardedBytes: this.forwarded,
      monthlyLimitBytes: this.quotaBytes,
      remainingBytes,
      warningPercent: this.warning,
    }
  }

  close() {
    this.db.close()
  }
}
