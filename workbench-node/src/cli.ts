import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { parseArgs } from 'node:util'
import { isAbsolute, resolve } from 'node:path'
import { assertRemoteCapability, browserLink, call, connect } from './client.js'
import { defaultWorkbenchDirectory } from './kernel/app-paths.js'
import { errorBody, opaqueId, WorkbenchError } from './protocol.js'

const build = createRequire(import.meta.url)('../package.json') as { version: string }
const help = [
  'YSS Node.js 工作台候选',
  'serve [--data-dir <目录>] --assets <Vue 构建目录> [--port <端口>] [--initialize]',
  'daemon [--data-dir <目录>] --assets <Vue 构建目录> [--port <端口>] [--initialize] [--foreground]',
  'mobile-status [--data-dir <目录>]',
  'mobile-pair [--data-dir <目录>] [--ttl <30-120>]',
  'mobile-devices [--data-dir <目录>]',
  'mobile-grant-l3 [--data-dir <目录>] --device-id <设备 ID> [--revoke]',
  'mobile-revoke [--data-dir <目录>] --device-id <设备 ID> [--stop-in-flight] [--reason <原因>]',
  'mobile-config [--data-dir <目录>] [--host-alias <别名>] [--relay-url <wss://...>] [--relay-token <口令>] [--direct-url <ws://...>] [--direct-listen] [--wecom-webhook <URL>] [--feishu-webhook <URL>]',
  'team-serve --data-dir <私有目录> --team-config <私有 JSON> [--port <端口>]',
  'inspect [--data-dir <目录>]',
  'queue [--data-dir <目录>] [--project <规范化键>] [--include-terminal]',
  'mandates [--data-dir <目录>] --delivery-id <交付 ID>',
  'mandate [--data-dir <目录>] --mandate-id <Mandate ID>',
  'verifier-capability [--data-dir <目录>]',
  'verifier-credential [--data-dir <目录>] --credential-id <凭据 ID>',
  'delivery-frozen [--data-dir <目录>] --delivery-id <交付 ID> --version-id <冻结版本 ID>',
  'triage [--data-dir <目录>] --delivery-id <交付 ID>',
  'team-show [--data-dir <目录>] --spec-id <团队 Spec ID> [--round <轮次 ID>]',
  'team-pending [--data-dir <目录>] --project <项目 ID> --spec-id <团队 Spec ID>',
  'team-artifact [--data-dir <目录>] --project <项目 ID> --digest <SHA-256>',
  'team-submit [--data-dir <目录>] --project <项目 ID> --spec-id <团队 Spec ID> --operation-id <操作 ID>',
  'command [--data-dir <目录>]     从标准输入读取工作台命令 JSON',
  'adopt --data-dir <旧目录> --backup-dir <新备份目录> [--carry-recovery-required]',
  'storage-upgrade-wal --data-dir <目录> --cold-backup <冷备文件路径>',
  'storage-downgrade-delete --data-dir <目录>',
].join('\n')

function format(command: string, status: 'ok' | 'error', result: unknown, error: unknown): string {
  return JSON.stringify({ format: 'yss.output', formatVersion: 1, command, status, result, error })
}

async function inputBytes(limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > limit) throw new WorkbenchError('INVALID_INPUT', '工作台输入超过大小限制。')
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

async function readInput(): Promise<unknown> {
  const bytes = await inputBytes(256 * 1024)
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new WorkbenchError('UNSUPPORTED_FORMAT', '工作台 JSON 无效，原文件已保留。')
  }
}

async function run(command: string, args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      'data-dir': { type: 'string' }, assets: { type: 'string' }, port: { type: 'string' },
      'source-kind': { type: 'string' },
      'team-config': { type: 'string' }, 'backup-dir': { type: 'string' }, 'cold-backup': { type: 'string' },
      'carry-recovery-required': { type: 'boolean' }, 'parent-stream': { type: 'boolean' }, help: { type: 'boolean' },
      initialize: { type: 'boolean' }, 'expect-database': { type: 'string' },
      'expect-instance': { type: 'string' },
      root: { type: 'string' }, source: { type: 'string' }, 'spec-id': { type: 'string' },
      q: { type: 'string' }, project: { type: 'string' }, 'request-id': { type: 'string' }, 'dsh-session-id': { type: 'string' },
      'spec-digest': { type: 'string' }, 'checkout-digest': { type: 'string' },
      path: { type: 'string' }, authorization: { type: 'string' }, 'dry-run': { type: 'boolean' },
      'delivery-id': { type: 'string' }, 'mandate-id': { type: 'string' },
      'credential-id': { type: 'string' }, 'version-id': { type: 'string' },
      'include-terminal': { type: 'boolean' },
      'require-passed': { type: 'boolean' },
      'refresh-only': { type: 'boolean' },
      patch: { type: 'boolean' },
      round: { type: 'string' },
      digest: { type: 'string' },
      'operation-id': { type: 'string' },
      foreground: { type: 'boolean' },
      ttl: { type: 'string' },
      'device-id': { type: 'string' },
      revoke: { type: 'boolean' },
      'stop-in-flight': { type: 'boolean' },
      reason: { type: 'string' },
      'host-alias': { type: 'string' },
      'relay-url': { type: 'string' },
      'relay-token': { type: 'string' },
      'direct-url': { type: 'string' },
      'direct-listen': { type: 'boolean' },
      'direct-port': { type: 'string' },
      'wecom-webhook': { type: 'string' },
      'feishu-webhook': { type: 'string' },
    },
  })
  if (values.help || command === '--help' || command === 'help') return process.stdout.write(help + '\n')
  if (command === '--version') return process.stdout.write(build.version + '\n')
  const requestedDirectory = values['data-dir']
  if ((requestedDirectory !== undefined && !isAbsolute(requestedDirectory)) ||
      (['adopt', 'storage-upgrade-wal', 'storage-downgrade-delete'].includes(command) && requestedDirectory === undefined)) {
    throw new WorkbenchError('INVALID_INPUT', '请提供工作台数据目录的绝对路径。')
  }
  const dataDir = requestedDirectory ?? defaultWorkbenchDirectory()
  if (command === 'team-serve') {
    if (!requestedDirectory || !values['team-config']) {
      throw new WorkbenchError('INVALID_INPUT', '请提供团队服务的独立数据目录和私有配置文件。')
    }
    const port = Number(values.port ?? '0')
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new WorkbenchError('INVALID_INPUT', '端口必须为 0 到 65535。')
    const { startTeamServer } = await import('./entrypoints/team-server.js')
    const service = await startTeamServer(requestedDirectory, values['team-config'], port)
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, service.close)
    process.stdout.write(format('workbench.team-serve', 'ok', { origin: service.origin }, null) + '\n')
    return
  }
  if (command === 'daemon') {
    if (!values.assets) throw new WorkbenchError('INVALID_INPUT', '请提供已构建的 Vue 资源目录。')
    const port = Number(values.port ?? '0')
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new WorkbenchError('INVALID_INPUT', '端口必须为 0 到 65535。')
    if (values.foreground) {
      const expected = opaqueId.optional().parse(values['expect-database'])
      const { startServer } = await import('./entrypoints/server.js')
      const server = await startServer(dataDir, resolve(values.assets), port, values.initialize ?? false, expected, {
        sourceKind: 'cli',
        hostMode: 'daemon',
      })
      const { token: _credential, ...status } = server.session
      const stop = () => {
        void server.close().catch(() => { process.exitCode = 1 })
      }
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
      process.stdout.write(format('workbench.daemon', 'ok', { ...status, hostMode: 'daemon', foreground: true }, null) + '\n')
      return
    }
    const existingSession = await connect(dataDir)
    if (existingSession) {
      const { token: _cred, ...status } = existingSession
      process.stdout.write(format('workbench.daemon', 'ok', { ...status, hostMode: 'daemon', alreadyRunning: true }, null) + '\n')
      return
    }
    const childArgs = [
      process.argv[1]!,
      'daemon',
      '--foreground',
      '--data-dir', dataDir,
      '--assets', resolve(values.assets),
      '--port', String(port),
      ...(values.initialize ? ['--initialize'] : []),
      ...(values['expect-database'] ? ['--expect-database', values['expect-database']] : []),
    ]
    const child = spawn(process.execPath, childArgs, { detached: true, stdio: ['ignore', 'ignore', 'ignore'] })
    child.unref()
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150))
      const live = await connect(dataDir)
      if (live) {
        const { token: _cred, ...status } = live
        process.stdout.write(format('workbench.daemon', 'ok', { ...status, hostMode: 'daemon', detached: true }, null) + '\n')
        return
      }
    }
    throw new WorkbenchError('NOT_READY', '无头工作台常驻服务启动超时，请使用 --foreground 排查日志。', 503)
  }
  if (command === 'serve') {
    if (!values.assets) throw new WorkbenchError('INVALID_INPUT', '请提供已构建的 Vue 资源目录。')
    const port = Number(values.port ?? '0')
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new WorkbenchError('INVALID_INPUT', '端口必须为 0 到 65535。')
    const expected = opaqueId.optional().parse(values['expect-database'])
    const rawKind = (values['source-kind'] ?? process.env.YSS_WORKBENCH_SOURCE_KIND ?? 'manual').trim().toLowerCase()
    const sourceKind = rawKind === 'desktop' || rawKind === 'cli' ? rawKind : 'manual'
    const { startServer } = await import('./entrypoints/server.js')
    const manager = process.env.YSS_WORKBENCH_DESKTOP_MANAGER
    delete process.env.YSS_WORKBENCH_DESKTOP_MANAGER
    let attached = true
    let monitor: NodeJS.Timeout | undefined
    const initialParent = process.ppid
    const desktopOwner = process.platform === 'darwin' && sourceKind === 'desktop' && values['parent-stream']
      && manager && /^[a-f0-9]{64}$/.test(manager) ? {
        manager, parentPid: initialParent,
        onMode(mode: 'desktop' | 'daemon', parentPid: number) {
          if (mode === 'desktop') process.kill(parentPid, 0)
          clearInterval(monitor)
          attached = mode === 'desktop' && parentPid === initialParent && !process.stdin.readableEnded
          if (mode === 'desktop' && !attached) {
            // Reopened desktop explicitly took back responsibility after the original pipe closed.
            monitor = setInterval(() => {
              try { process.kill(parentPid, 0) } catch { clearInterval(monitor); stop() }
            }, 1500).unref()
          }
        },
      } : undefined
    const server = await startServer(dataDir, resolve(values.assets), port, values.initialize ?? false, expected, {
      sourceKind, desktopOwner,
    })
    const { token: _credential, ...status } = server.session
    const stop = () => {
      void server.close().catch(() => { process.exitCode = 1 })
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    if (values['parent-stream']) {
      process.stdin.once('end', () => { if (attached) stop() })
      if (desktopOwner) process.stdin.unref()
      process.stdin.resume()
    }
    process.stdout.write(format('workbench.serve', 'ok', status, null) + '\n')
    return
  }
  if (command === 'adopt') {
    if (!values['backup-dir']) throw new WorkbenchError('INVALID_INPUT', '请提供独立的旧数据备份目录。')
    const { adoptLegacy } = await import('./store.js')
    const state = await adoptLegacy(dataDir, values['backup-dir'], {
      carryRecoveryRequired: values['carry-recovery-required'] === true,
    })
    return process.stdout.write(format('workbench.adopt', 'ok', state, null) + '\n')
  }
  if (command === 'storage-upgrade-wal') {
    if (!values['cold-backup']) throw new WorkbenchError('INVALID_INPUT', '请提供升级前独立冷备文件路径。')
    const { upgradeToWal } = await import('./store.js')
    const state = await upgradeToWal(dataDir, values['cold-backup'])
    return process.stdout.write(format('workbench.storage-upgrade-wal', 'ok', state, null) + '\n')
  }
  if (command === 'storage-downgrade-delete') {
    const { downgradeToDelete } = await import('./store.js')
    const state = await downgradeToDelete(dataDir)
    return process.stdout.write(format('workbench.storage-downgrade-delete', 'ok', state, null) + '\n')
  }
  const session = await connect(dataDir)
  const expectedInstance = opaqueId.optional().parse(values['expect-instance'])
  if (expectedInstance !== undefined && session?.instanceId !== expectedInstance) {
    throw new WorkbenchError('RECOVERY_REQUIRED', '工作台实例在办理前发生变化，请重新核对连接。', 409)
  }
  if (!session && command === 'dsh-view') {
    return process.stdout.write(format('workbench.dsh-view', 'ok', { inactive: true }, null) + '\n')
  }
  if (!session) throw new WorkbenchError('NOT_READY', '未发现已核验的 Node.js 工作台服务。', 503)
  let result: unknown
  switch (command) {
    case 'dsh-view': {
      const input = await readInput() as {
        action?: string, bridge?: string, specId?: string, jobId?: string, notificationId?: string,
        after?: number, specDigest?: string, checkoutDigest?: string, sessionId?: string, readOnly?: boolean,
      } | null
      if (input?.action === 'take') {
        result = await call(session, '/api/dsh-view/take', { bridge: input.bridge }, 18000)
      } else if (input?.action === 'close') {
        result = await call(session, '/api/dsh-view/close', { bridge: input.bridge })
      } else if (input?.action === 'notices') {
        result = await call(session, '/api/dsh-view/notices', {
          after: input.after, notificationId: input.notificationId,
        })
      } else if (input?.action === 'draftLinks') {
        result = await call(session, '/api/dsh-view/draft-links', {
          specId: input.specId, specDigest: input.specDigest,
          checkoutDigest: input.checkoutDigest, sessionId: input.sessionId,
        })
      } else if (input?.action === 'grant') {
        result = await call(session, '/api/dsh-view/grant', {
          specId: input.specId, jobId: input.jobId, notificationId: input.notificationId,
          ...(input.readOnly !== undefined ? { readOnly: input.readOnly } : {}),
        })
      } else {
        throw new WorkbenchError('NOT_IMPLEMENTED', '这个 DSH 操作尚未迁移。', 501)
      }
      break
    }
    case 'spec-review':
      await assertRemoteCapability(session, 'dsh-review', 'Spec 只读办理')
      result = await call(session, '/api/spec-review', {
        specId: values['spec-id'],
        requestId: values['request-id'],
        specDigest: values['spec-digest'],
        checkoutDigest: values['checkout-digest'],
        dshSessionId: values['dsh-session-id'] ?? null,
      })
      break
    case 'dsh-proposal':
      await assertRemoteCapability(session, 'dsh-proposal', 'DSH 修改建议')
      result = await call(session, '/api/dsh-proposal', await readInput())
      break
    case 'command':
      result = await call(session, '/api/commands', await readInput())
      break
    case 'register':
      result = await call(session, '/api/register', {
        root: values.root,
        source: values.source,
        requestId: values['request-id'] || randomBytes(16).toString('hex'),
        ...(values['refresh-only'] ? { refreshOnly: true } : {}),
      })
      break
    case 'query':
      result = await call(session, '/api/work-items', await readInput())
      break
    case 'lifecycle':
    case 'lifecycle-status':
      if (!values['spec-id']) throw new WorkbenchError('INVALID_INPUT', '请选择已登记的规格。')
      result = await call(session, `/api/specs/${encodeURIComponent(values['spec-id'])}/lifecycle`)
      break
    case 'recommend-status':
      if (!values['spec-id']) throw new WorkbenchError('INVALID_INPUT', '请选择已登记的规格。')
      result = await call(session, `/api/specs/${encodeURIComponent(values['spec-id'])}/recommend-status`)
      break
    case 'request':
      if (!values['spec-id']) throw new WorkbenchError('INVALID_INPUT', '请选择已登记的规格。')
      result = await call(session, `/api/specs/${encodeURIComponent(values['spec-id'])}/request`)
      break
    case 'lifecycle-issue': {
      if (!values['spec-id']) throw new WorkbenchError('INVALID_INPUT', '请选择已登记的规格。')
      const qs = values.round ? `?round=${encodeURIComponent(values.round)}` : ''
      result = await call(session, `/api/specs/${encodeURIComponent(values['spec-id'])}/lifecycle-issue${qs}`)
      break
    }
    case 'url':
      result = { url: await browserLink(session) }
      break
    case 'inspect':
      result = await call(session, '/api/node-session')
      break
    case 'snapshot':
      result = await call(session, '/api/snapshot')
      break
    case 'list-specs': {
      const params = new URLSearchParams()
      if (values.q !== undefined) params.set('q', values.q)
      if (values.project !== undefined) params.set('project', values.project)
      result = await call(session, '/api/node-specs?' + params)
      break
    }
    case 'project-list':
      result = await call(session, '/api/projects')
      break
    case 'spec-runs': {
      if (!values['spec-id']) throw new WorkbenchError('INVALID_INPUT', '请选择已登记的规格。')
      const params = new URLSearchParams()
      if (values['request-id']) params.set('requestId', values['request-id'])
      if (values['dsh-session-id']) params.set('sessionId', values['dsh-session-id'])
      result = await call(session, `/api/specs/${encodeURIComponent(values['spec-id'])}/runs?${params}`)
      break
    }
    case 'spec-status':
    case 'spec-source':
    case 'spec-checkout':
      if (!values['spec-id']) throw new WorkbenchError('INVALID_INPUT', '请选择已登记的规格。')
      result = await call(session, `/api/specs/${encodeURIComponent(values['spec-id'])}/${command.slice('spec-'.length)}`)
      break
    case 'spec-edit': {
      await assertRemoteCapability(session, 'spec-file-edit', 'Spec 文件编辑')
      const bytes = await inputBytes(16 * 1024)
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } catch {
        throw new WorkbenchError('INVALID_INPUT', '新内容不是 UTF-8 文本。')
      }
      const request = {
        specId: values['spec-id'],
        path: values.path,
        text,
        ...(values['dsh-session-id'] ? { dshSessionId: values['dsh-session-id'] } : {}),
      }
      result = await call(session, '/api/spec-edit', values['dry-run']
        ? { action: 'preview', ...request }
        : { action: 'execute', ...request, requestId: values['request-id'], authorization: values.authorization })
      break
    }
    case 'spec-edit-resolve':
      await assertRemoteCapability(session, 'spec-file-edit', 'Spec 文件编辑核实')
      result = await call(session, '/api/spec-edit', {
        action: 'resolve',
        specId: values['spec-id'],
        requestId: values['request-id'],
        ...(values['dsh-session-id'] ? { dshSessionId: values['dsh-session-id'] } : {}),
      })
      break
    case 'queue': {
      const params = new URLSearchParams()
      if (values['include-terminal']) params.set('includeTerminal', '1')
      if (values.project) params.set('projectCanonicalKey', values.project)
      if (values['request-id']) params.set('requestId', values['request-id'])
      const qs = params.toString()
      result = await call(session, '/api/queue' + (qs ? `?${qs}` : ''))
      break
    }
    case 'delivery': {
      const did = opaqueId.parse(values['delivery-id'])
      result = await call(session, `/api/bots/deliveries/${did}`)
      break
    }
    case 'mandates': {
      const did = opaqueId.parse(values['delivery-id'])
      result = await call(session, `/api/bots/deliveries/${did}/mandates`)
      break
    }
    case 'mandate': {
      const mid = opaqueId.parse(values['mandate-id'])
      result = await call(session, `/api/mandates/${mid}`)
      break
    }
    case 'verifier-capability':
      result = await call(session, '/api/verifier/capability')
      break
    case 'verifier-credential': {
      const cid = opaqueId.parse(values['credential-id'])
      result = await call(session, `/api/verifiers/credentials/${cid}`)
      break
    }
    case 'delivery-frozen': {
      const did = opaqueId.parse(values['delivery-id'])
      const vid = opaqueId.parse(values['version-id'])
      const qs = values['require-passed'] ? '?requirePassed=1' : ''
      result = await call(
        session,
        values.patch
          ? `/api/bots/deliveries/${did}/frozen/${vid}/patch${qs}`
          : `/api/bots/deliveries/${did}/frozen/${vid}${qs}`,
      )
      break
    }
    case 'triage': {
      const did = opaqueId.parse(values['delivery-id'])
      result = await call(session, `/api/bots/deliveries/${did}/triage`)
      break
    }
    case 'team-show': {
      if (!values['spec-id']) throw new WorkbenchError('INVALID_INPUT', '请提供 --spec-id。')
      const qs = values.round ? `?round=${encodeURIComponent(values.round)}` : ''
      result = await call(session, `/api/team/specs/${encodeURIComponent(values['spec-id'])}${qs}`)
      break
    }
    case 'team-pending': {
      if (!values.project || !values['spec-id']) throw new WorkbenchError('INVALID_INPUT', '请提供 --project 与 --spec-id。')
      const params = new URLSearchParams({ project: values.project, spec: values['spec-id'] })
      result = await call(session, `/api/team/pending?${params}`)
      break
    }
    case 'team-artifact': {
      if (!values.project || !values.digest) throw new WorkbenchError('INVALID_INPUT', '请提供 --project 与 --digest。')
      result = await call(
        session,
        `/api/team/projects/${encodeURIComponent(values.project)}/artifacts/${encodeURIComponent(values.digest)}?format=json`,
      )
      break
    }
    case 'team-submit': {
      if (!values.project || !values['spec-id'] || !values['operation-id']) {
        throw new WorkbenchError('INVALID_INPUT', '请提供 --project、--spec-id 与 --operation-id。')
      }
      result = await call(session, '/api/team/report/submit', {
        project: values.project,
        spec: values['spec-id'],
        operation: values['operation-id'],
      })
      break
    }
    case 'mobile-status':
      result = await call(session, '/api/mobile/admin/status')
      break
    case 'mobile-devices': {
      const status = (await call(session, '/api/mobile/admin/status')) as Record<string, unknown>
      result = {
        hostId: status.hostId,
        hostAlias: status.hostAlias,
        activeDeviceCount: status.activeDeviceCount,
        maxDevices: status.maxDevices,
        devices: status.devices,
      }
      break
    }
    case 'mobile-pair': {
      const ttl = values.ttl ? Number(values.ttl) : undefined
      result = await call(session, '/api/mobile/admin/pairing-code', ttl !== undefined ? { ttlSeconds: ttl } : {})
      break
    }
    case 'mobile-grant-l3': {
      if (!values['device-id']) throw new WorkbenchError('INVALID_INPUT', '请提供 --device-id。')
      result = await call(
        session,
        `/api/mobile/admin/devices/${encodeURIComponent(values['device-id'])}/grant`,
        { highPrivilege: !values.revoke },
      )
      break
    }
    case 'mobile-revoke': {
      if (!values['device-id']) throw new WorkbenchError('INVALID_INPUT', '请提供 --device-id。')
      result = await call(
        session,
        `/api/mobile/admin/devices/${encodeURIComponent(values['device-id'])}/revoke`,
        {
          stopInFlightRounds: values['stop-in-flight'] === true,
          ...(values.reason ? { reason: values.reason } : {}),
        },
      )
      break
    }
    case 'mobile-config': {
      const patch: Record<string, unknown> = {}
      if (values['host-alias'] !== undefined) patch.hostAlias = values['host-alias']
      if (values['relay-url'] !== undefined) patch.relayUrl = values['relay-url']
      if (values['relay-token'] !== undefined) patch.relayToken = values['relay-token']
      if (values['direct-url'] !== undefined) patch.directUrl = values['direct-url']
      if (values['direct-listen'] !== undefined) patch.directListenEnabled = values['direct-listen']
      if (values['direct-port'] !== undefined) patch.directPort = Number(values['direct-port'])
      const pushBridge: Record<string, unknown> = {}
      if (values['wecom-webhook'] !== undefined) pushBridge.wecomWebhookUrl = values['wecom-webhook']
      if (values['feishu-webhook'] !== undefined) pushBridge.feishuWebhookUrl = values['feishu-webhook']
      if (Object.keys(pushBridge).length > 0) patch.pushBridge = pushBridge
      result = await call(session, '/api/mobile/admin/config', patch)
      break
    }
    default:
      throw new WorkbenchError('INVALID_INPUT', '工作台候选命令不存在。')
  }
  process.stdout.write(format(`workbench.${command}`, 'ok', result, null) + '\n')
}

const [command = 'help', ...args] = process.argv.slice(2)
void run(command, args).catch(error => {
  const value = (error as NodeJS.ErrnoException).code?.startsWith('ERR_PARSE_ARGS')
    ? new WorkbenchError('INVALID_INPUT', (error as Error).message)
    : error
  const details = errorBody(value).value.error
  process.stdout.write(format(`workbench.${command}`, 'error', null, { ...details, context: details.context ?? {} }) + '\n')
  process.exitCode = 1
})
