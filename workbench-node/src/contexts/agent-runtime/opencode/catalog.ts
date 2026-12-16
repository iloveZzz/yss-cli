import { probeMcp } from '../shared/controlled-turn.js'
import { WorkbenchError } from '../../../protocol.js'
import type { AgentModelSpec, AgentProbeInput, AgentProbeResult } from '../types.js'
import { connect, option, select } from './acp.js'
import { catalog, changed, configDirectory, digest, executable, refreshModelCatalog, supported } from './profile.js'

type ProbeTask = { result: Promise<AgentProbeResult>, controller: AbortController, readers: number }
const pending = new Map<string, ProbeTask>()

// Share only concurrent reads of the same dedicated configuration. A refresh always launches
// a fresh ACP probe. No result survives completion and an aborted consumer cannot cancel its peers.
function snapshot({ dataDir, selectedModel }: AgentProbeInput) {
  const { targets, unauthorized } = catalog(dataDir)
  return digest([dataDir, executable(), selectedModel?.provider, selectedModel?.id,
    targets.map(t => t.model.provider), [...unauthorized]])
}

export async function probe(input: AgentProbeInput): Promise<AgentProbeResult> {
  const { signal } = input
  signal?.throwIfAborted()
  if (!supported()) return inspect(input)
  let discoveryWarning: string | null = null
  try { discoveryWarning = await refreshModelCatalog(input.dataDir, signal) } catch {
    signal?.throwIfAborted()
    return inspect(input)
  }
  let state: string
  try { state = snapshot(input) } catch { return inspect(input) }
  const key = digest([state, discoveryWarning])
  let task = input.force ? undefined : pending.get(key)
  if (!task) {
    const controller = new AbortController()
    const result = inspect({ ...input, signal: controller.signal }, discoveryWarning).finally(() => {
      if (pending.get(key)?.result === result) pending.delete(key)
    })
    task = { result, controller, readers: 0 }
    pending.set(key, task)
  }
  const shared = task
  shared.readers++
  let cancel: (() => void) | undefined
  try {
    const result = await (signal ? Promise.race([shared.result, new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason)
      signal.addEventListener('abort', cancel, { once: true })
    })]) : shared.result)
    signal?.throwIfAborted()
    if (snapshot(input) !== state) throw changed()
    return result
  } finally {
    if (cancel) signal?.removeEventListener('abort', cancel)
    if (--shared.readers === 0 && pending.get(key) === shared) {
      pending.delete(key)
      shared.controller.abort()
    }
  }
}

async function inspect({ dataDir, selectedModel, signal }: AgentProbeInput, discoveryWarning: string | null = null): Promise<AgentProbeResult> {
  signal?.throwIfAborted()
  const exe = supported() ? executable() : null
  let issue: string | null = null
  let message: string | null = null
  let version: string | null = null
  let controlledToolsReady = false
  let images = false
  let models: AgentModelSpec[] = []
  if (!supported()) {
    issue = 'platform_unsupported'
    message = '本工作台主机只能回看 OpenCode 历史。执行需要 Apple 芯片 Mac。'
  } else if (!exe) {
    issue = 'host_missing'
    message = '未检测到 OpenCode，请在工作台主机安装官方 2.5.1 后重新检测。'
  } else {
    try {
      issue = 'configuration'
      const { targets, unauthorized } = catalog(dataDir)
      issue = 'isolation'
      const chosen = targets.find(t => t.model.provider === selectedModel?.provider && t.model.id === selectedModel.id)
      // Verify dedicated model projection without exposing credentials or issuing a prompt.
      const conn = connect(exe, signal, chosen && !chosen.free
        ? { target: chosen, baseURL: 'http://127.0.0.1:1/v1', token: 'probe' } : undefined, !!chosen && !chosen.free)
      try {
        const caps = await conn.initialize()
        version = caps.version
        images = caps.images
        if (chosen && !chosen.free) {
          issue = 'configuration'
          controlledToolsReady = await probeMcp('opencode', async descriptor => {
            const session = await conn.rpc('session/new', { cwd: conn.cwd, mcpServers: [descriptor] })
            await select(conn, session, chosen)
            const efforts = option(session, 'effort').values
            if (chosen.model.levels?.some(level => !efforts.includes(level))) throw changed()
          })
        }
        let available: unknown[] = []
        if (targets.some(t => t.free && (!selectedModel || selectedModel.provider === t.model.provider))) {
          issue = 'catalog'
          try {
            const session = await conn.rpc('session/new', { cwd: conn.cwd, mcpServers: [] })
            available = option(session, 'model').values
          } catch {
            signal?.throwIfAborted()
            message = '暂时无法读取免登录目录，请重新检测。'
          }
        }
        models = targets.filter(t => !t.free || available.includes('opencode/' + t.model.id))
          .map(({ model }) => images ? model : { ...model, vision: 'unknown', input: ['text'] })
        if ((selectedModel && unauthorized.has(selectedModel.provider.split('@')[0])) || (!models.length && unauthorized.size)) {
          issue = 'credentials'
          message = '该服务需要在 OpenCode 专用 providers.json 中配置 API 密钥。个人终端登录不生效。'
        } else if (!models.length) {
          issue = message ? 'catalog' : 'no_models'
          message ??= '没有可选模型，请在专用配置中添加服务和模型后重新检测。'
        } else if (!selectedModel) {
          const warnings: string[] = []
          if (discoveryWarning) warnings.push(discoveryWarning)
          if (unauthorized.size) warnings.push('部分服务缺少专用 API 密钥，请核对 providers.json 并重检。')
          if (targets.some(t => t.free) && !models.some(m => m.provider.startsWith('OpenCode-Free@'))) {
            warnings.push(message ?? '暂未检测到兼容的免登录模型。')
          }
          issue = warnings.length ? 'partial_catalog' : 'model'
          message = warnings.join(' ') || '请选择接收任务的 OpenCode 服务和模型。'
        } else if (!models.some(m => m.provider === selectedModel.provider && m.id === selectedModel.id)) {
          issue = 'model'
          message ??= changed().message
        } else {
          issue = null
          message = null
        }
      } finally { await conn.close() }
    } catch (error) {
      signal?.throwIfAborted()
      message = error instanceof WorkbenchError ? error.message : '无法启动隔离环境，请检查 OpenCode 程序及主机权限。'
      if (issue === 'isolation' && message.includes('不兼容')) issue = 'incompatible'
      else if (issue === 'isolation') message = '无法启动 OpenCode 隔离环境，请检查主机权限和程序后重检。'
    }
  }
  const chosen = issue ? null : models.find(m => m.provider === selectedModel?.provider && m.id === selectedModel.id) ?? null
  return {
    status: {
      host: 'opencode', available: !!chosen, supportsUserImages: images, lifecycleState: chosen ? 'idle' : 'error',
      version, executable: exe, configDir: configDirectory(dataDir), legacyReadOnly: false,
      controlledToolsReady: !!chosen && controlledToolsReady,
      sandboxReady: false, sandboxMessage: 'OpenCode 不支持工作台要求的额外系统沙箱。', issue, message,
      model: chosen, thinkingLevels: chosen?.levels ?? [], thinkingLevel: null, contextWindow: chosen?.contextWindow,
      credentialsReady: issue === 'credentials' ? false : null,
      errorCategory: chosen ? null : issue === 'platform_unsupported' || issue === 'host_missing' ? issue : 'auth_or_connection_failed',
    }, models, runtimeIdentity: chosen ? digest([exe, version, chosen.provider, chosen.id]) : null,
  }
}
