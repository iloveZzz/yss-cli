import { discardUpload, uploadImages, type Upload } from './image-upload'
import { reactive } from 'vue'
import { randomHex, type MobileHostTunnelClient } from '@yss/mobile-e2ee'
import { secureStorageDelete, secureStorageGet, secureStorageSet } from '@/native/capacitor-bridge'
import { errorText, str, type Row } from './mobile-data'

type Intent = {
  body: Row
  id: string
  state: 'checking' | 'retry' | 'uploading'
  upload?: Upload
  path: string
  receipt: string
  draft: string
  draftKey?: string
  fullAccess: boolean
  deviceId?: string
  missing?: boolean
}
const storage = 'mobile_outbox_v1'
/** A call in flight owns its body, not the user's changing composer. */
export function useDispatch(hooks: {
  clients: Map<string, MobileHostTunnelClient>
  connected: (host: string, conversation: string) => boolean
  securityEpoch: () => number
  available: (host: string) => boolean
  segmented: (host: string) => boolean
  lookupSupported: (host: string) => boolean
  canRetry: (host: string, conversation: string, intent: Intent) => Promise<boolean>
  verify: (host: string, path: string, id: string, body: Row) => Promise<string | null>
  error: (s: string) => void
  interrupted: (host: string, conversation: string, item: Intent) => void
  accepted: (host: string, conversation: string, item: Intent, data: Row) => void
}) {
  const records = reactive<Record<string, Intent>>({})
  const busy = reactive(new Set<string>())
  let save = Promise.resolve()
  // Store large snapshots in the same protected, device-only attachment store
  // as the composer. Publish the new pointer only after a successful readback.
  let attachment = ''
  let retired: string[] = []
  const isAttachment = (value: unknown): value is string =>
    typeof value === 'string' && /^attachment_[0-9a-f]{32}$/.test(value)
  async function collectRetired() {
    for (const key of [...retired]) {
      if (key === attachment || !isAttachment(key)) continue
      try {
        await secureStorageDelete(key)
        retired = retired.filter((k) => k !== key)
      } catch {
        /* Retry from the durable list after the next unlock. */
      }
    }
  }
  function persist() {
    const json = JSON.stringify(records)
    save = save
      .catch(() => {})
      .then(async () => {
        const next = json.length > 8192 ? 'attachment_' + randomHex(16) : ''
        const cleanup = attachment ? [...retired, attachment] : retired
        try {
          if (next) {
            await secureStorageSet(next, json)
            if ((await secureStorageGet(next)) !== json) throw Error('无法核对图片原稿。')
          }
          await secureStorageSet(
            storage,
            JSON.stringify({
              format: 2,
              attachment: next,
              inline: next ? undefined : json,
              retired: cleanup,
            }),
          )
        } catch (error) {
          if (next) await secureStorageDelete(next).catch(() => {})
          throw error
        }
        attachment = next
        retired = cleanup
        await collectRetired()
      })
    return save
  }
  async function restore() {
    const saved = JSON.parse((await secureStorageGet(storage)) ?? '{}')
    if (saved.format !== 2) {
      Object.assign(records, saved)
      return
    }
    if (saved.attachment && !isAttachment(saved.attachment)) throw Error('原请求索引无效。')
    attachment = saved.attachment
    const body = attachment ? await secureStorageGet(attachment) : saved.inline
    if (!body) throw Error('原请求暂不可读，请解锁设备后重试。')
    Object.assign(records, JSON.parse(body))
    retired = saved.retired
    await collectRetired()
  }
  function purge(host: string) {
    for (const k of Object.keys(records)) if (k.startsWith(host + ':')) delete records[k]
    return persist()
  }
  const probed = new WeakSet<Intent>()
  async function cancel(key: string) {
    const intent = records[key]
    if (!intent || (intent.state !== 'uploading' && (intent.state !== 'retry' || busy.has(key)))) return
    delete records[key]
    await persist()
    if (intent.upload) await discardUpload(hooks.clients.get(key.split(':')[0]), intent.upload)
  }
  async function submit(
    host: string,
    conversation: string,
    mode: 'new' | 'retry' | 'check' | 'resume',
    request?: { body: Row; job?: string; fullAccess: boolean; draft: string; draftKey?: string },
    scope = request?.draftKey ?? conversation,
  ) {
    const key = host + ':' + scope,
      client = hooks.clients.get(host)
    const lookup = mode === 'check'
    const epoch = hooks.securityEpoch()
    let background = false
    const valid = () =>
      client === hooks.clients.get(host) &&
      (lookup || hooks.securityEpoch() === epoch) &&
      (lookup || background ? hooks.available(host) : hooks.connected(host, conversation))
    if (!client || busy.has(key) || !valid()) return
    let intent = records[key]
    if (mode === 'new') {
      if (intent || !request) return
      const id = randomHex(16)
      const prefix = '/api/bots/' + encodeURIComponent(conversation)
      const path = prefix + '/rounds' + (request.job ? '/' + encodeURIComponent(request.job) + '/guide' : '')
      intent = {
        id,
        deviceId: client.getProfile().deviceId,
        path,
        receipt: request.job ? path + '?receipt=1' : prefix + '/receipt/' + id,
        body: JSON.parse(JSON.stringify({ ...request.body, requestId: id })),
        state: 'checking',
        ...(request.body.mobileImage && hooks.segmented(host)
          ? { upload: { id: randomHex(16), received: 0, total: 0 } }
          : {}),
        draft: request.draft,
        draftKey: request.draftKey,
        fullAccess: request.fullAccess,
      }
    } else if (!intent || (mode === 'retry' && intent.state !== 'retry')) return
    if (intent.deviceId && intent.deviceId !== client.getProfile().deviceId) return
    if (mode === 'resume' && intent.state !== 'uploading') return
    if (mode === 'check' && intent.state === 'uploading') {
      if (!intent.upload?.started) return
      busy.add(key)
      try {
        const r = await client.request<Row>({
          method: 'GET',
          path: '/api/mobile/self/uploads/' + intent.upload.id,
        })
        if (!valid() || records[key] !== intent) return
        if (
          r.status === 200 &&
          r.body.requestId === intent.id &&
          r.body.id === intent.upload.id &&
          Array.isArray(r.body.received)
        ) {
          intent.upload.received = r.body.received.length
        } else if (r.status === 404) {
          intent.upload.started = false
          intent.upload.received = 0
          intent.upload.problem = '原暂存已过期。确认继续将重新上传原稿。'
        } else return
        probed.add(intent)
        await persist()
      } catch {
        /* Never resume a transfer automatically after restart. */
      } finally {
        busy.delete(key)
      }
      return
    }
    busy.add(key)
    try {
      if (
        (mode === 'retry' || mode === 'resume') &&
        (!(await hooks.canRetry(host, conversation, intent)) || !valid() || records[key] !== intent)
      )
        return
      let command = intent.body
      if (!lookup && intent.upload) {
        if (!hooks.segmented(host)) return hooks.error('主机不再支持分段，请核对原请求。')
        if (mode === 'retry') intent.upload = { id: randomHex(16), received: 0, total: 0 }
        records[key] = { ...intent, state: 'uploading', missing: false }
        intent = records[key]
        const upload = intent.upload!
        upload.problem = ''
        background = !intent.fullAccess
        try {
          await persist()
          command = await uploadImages(
            client,
            conversation,
            intent.body,
            upload,
            () => valid() && records[key] === intent,
            persist,
          )
        } catch (error) {
          if (records[key] === intent) {
            upload.problem =
              error instanceof Error && valid() ? error.message : '连接已变化，请在原会话继续上传。'
            await persist()
          } else await discardUpload(client, upload)
          return
        }
        if (!valid() || records[key] !== intent) return
      }
      const att =
        !lookup && intent.fullAccess ? await hooks.verify(host, intent.path, intent.id, command) : undefined
      if (att === null || !valid() || (intent.upload && records[key] !== intent)) return
      if (!lookup) {
        records[key] = { ...intent, state: 'checking', missing: false }
        try {
          await persist()
        } catch {
          if (records[key]?.id === intent.id) {
            if (mode === 'new') delete records[key]
            else records[key].state = 'retry'
          }
          return hooks.error('原请求未能安全保存，尚未提交。原稿已保留。')
        }
        if (!valid()) {
          if (records[key]?.id === intent.id) {
            if (mode === 'new') delete records[key]
            else records[key].state = 'retry'
            await persist()
          }
          return
        }
      }
      const guide = intent.path.endsWith('/guide')
      const res = await client.request<Row>({
        method: 'POST',
        path: lookup ? intent.receipt : intent.path,
        requestId: intent.id,
        body: lookup && !guide ? {} : command,
        ...(att ? { verifyLevel: 'L3', verifyMethod: 'biometric_l3_single', verifyAttestationId: att } : {}),
      })
      if (!valid() || records[key]?.id !== intent.id) return
      if (res.status >= 400) {
        const context = (res.body?.error as { context?: Row } | undefined)?.context
        if (guide && context?.phase1Stopped === 'true') {
          hooks.interrupted(host, conversation, intent)
          delete records[key]
        } else if (
          !lookup &&
          res.status < 500 &&
          res.status !== 408 &&
          res.status !== 409 &&
          context?.uncertain !== 'true'
        ) {
          records[key].state = 'retry'
          if (intent.upload) void discardUpload(client, intent.upload)
        } else if (lookup && context?.uncertain === 'true') records[key].missing = true
        if (!lookup || hooks.connected(host, conversation))
          hooks.error(errorText(res.body, '提交状态未确定，请核对原请求。'))
      } else if (lookup && res.body?.state === 'notAccepted' && hooks.lookupSupported(host)) {
        records[key].state = 'retry'
        records[key].missing = false
      } else if (lookup && ['notAccepted', 'missing'].includes(str(res.body?.state))) {
        records[key].missing = true
      } else if (
        (!lookup && (guide ? res.body?.ok === true : str(res.body?.id))) ||
        (lookup && res.body?.state === 'accepted') ||
        (lookup && guide && res.body?.ok === true && res.body.requestId === intent.id)
      ) {
        delete records[key]
        hooks.accepted(host, conversation, intent, res.body)
      } else if (!lookup) hooks.error('结果仍待核对，请稍后查询原请求。')
      await persist()
    } catch {
      if (!lookup || hooks.connected(host, conversation))
        hooks.error('未能确认结果，已保留原稿。请检查连接后核对原请求。')
    } finally {
      busy.delete(key)
    }
  }
  async function check(host: string) {
    for (const [key, intent] of Object.entries(records)) {
      if (!key.startsWith(host + ':') || !hooks.available(host)) continue
      if (
        intent.state !== 'checking' &&
        !(intent.state === 'uploading' && intent.upload?.started && !probed.has(intent))
      )
        continue
      const scope = key.slice(host.length + 1)
      await submit(host, scope.split(':matter:')[0], 'check', undefined, scope)
    }
  }
  return { records, busy, restore, purge, submit, check, cancel }
}
