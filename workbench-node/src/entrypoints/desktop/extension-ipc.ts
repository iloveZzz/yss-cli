import { dialog, type BrowserWindow } from 'electron'
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { z } from 'zod'
import { call } from '../../client.js'
import { opaqueId, type SessionInfo } from '../../protocol.js'

const id = z.enum(['claude-mem', 'cua-driver'])
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), refresh: z.boolean().optional() }),
  z.object({ action: z.literal('choose'), id }),
  z.object({ action: z.literal('import'), id, ticket: opaqueId }),
  z.object({ action: z.enum(['install', 'update', 'uninstall', 'rollback', 'cancel']), id, jobId: opaqueId.optional(), expectedVersion: z.string().max(32).optional() }),
])
const api = '/api/desktop/extensions'

const openPackage = (path: string) => open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
async function preview(path: string, expected: string) {
  const file = await openPackage(path)
  try {
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile() || stat.size > 321n * 1024n * 1024n) throw new Error()
    const buf = Buffer.alloc(16385)
    const { bytesRead } = await file.read(buf, 0, buf.length, 0)
    const end = buf.subarray(0, bytesRead).indexOf(10)
    if (end <= 0) throw new Error()
    const { payload } = JSON.parse(buf.subarray(0, end).toString())
    const meta = JSON.parse(Buffer.from(payload, 'base64').toString())
    if (meta.id !== expected || meta.platform !== 'darwin' || meta.arch !== 'arm64' ||
        typeof meta.version !== 'string' || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(meta.version)) throw new Error()
    return { version: meta.version as string, bytes: Number(stat.size), stat }
  } catch { throw new Error('请选择与该组件匹配的 macOS ARM64 扩展包。') }
  finally { await file.close() }
}

// A renderer has a local view grant, never the service owner credential. It may
// refer only to the last file chosen by the user in this workbench window.
export function registerExtensionIpc(win: BrowserWindow, authorize: (frame: Electron.WebFrameMain | null) => Promise<SessionInfo>) {
  let selection: {
    path: string, id: string, instance: string, ticket: string, expires: number,
    stat: Awaited<ReturnType<typeof preview>>['stat']
  } | undefined
  win.webContents.ipc.handle('yss:desktop-extensions', async (event, raw: unknown) => {
    const session = await authorize(event.senderFrame)
    const request = input.parse(raw)
    if (request.action === 'list') return call(session, api + (request.refresh ? '?refresh=1' : ''), undefined, 25000)
    if (request.action === 'choose') {
      selection = undefined
      const choice = await dialog.showOpenDialog(win, {
        title: '选择本地扩展包', properties: ['openFile'], filters: [{ name: 'YSS 扩展包', extensions: ['yssext'] }],
      })
      if (choice.canceled || !choice.filePaths[0]) return null
      const path = choice.filePaths[0]
      const { version, bytes, stat } = await preview(path, request.id)
      if ((await authorize(event.senderFrame)).instanceId !== session.instanceId) throw new Error('工作台已切换，请重新选择。')
      const ticket = randomBytes(16).toString('hex')
      selection = { path, stat, id: request.id, instance: session.instanceId, ticket, expires: Date.now() + 300000 }
      return { version, bytes, ticket }
    }
    if (request.action !== 'import') return call(session, api, request)
    const chosen = selection
    selection = undefined
    if (!chosen || chosen.instance !== session.instanceId || chosen.expires < Date.now() ||
        request.id !== chosen.id || chosen.ticket !== request.ticket) throw new Error('请重新选择扩展包。')
    const file = await openPackage(chosen.path)
    try {
      const stat = await file.stat({ bigint: true })
      if (!stat.isFile() || stat.ino !== chosen.stat.ino || stat.dev !== chosen.stat.dev ||
          stat.ctimeNs !== chosen.stat.ctimeNs || stat.size !== chosen.stat.size)
        throw new Error('扩展包已变化，请重新选择。')
      const options = {
        method: 'POST', headers: { Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/octet-stream' },
        // Node's stream/web and DOM lib types differ for BYOB readers.
        body: file.readableWebStream() as unknown as ReadableStream<Uint8Array>, duplex: 'half', redirect: 'error' as const, signal: AbortSignal.timeout(120000),
      }
      const response = await fetch(session.origin + api + '/import?id=' + chosen.id, options)
      const answer = await response.json() as { error?: { message?: string } }
      if (!response.ok) throw new Error(answer.error?.message || '导入扩展包失败。')
      return answer
    } finally { await file.close() }
  })
}
