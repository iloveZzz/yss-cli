import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { WorkbenchError } from '../../../protocol.js'
import type { AgentModelSpec, AgentProbeInput, AgentProbeResult } from '../types.js'
import { connect } from './acp.js'
import { controlledProfileReady, changed, digest, executable, object, prepareProfile, privateDir, sources, type Source } from './profile.js'

export interface ModelChoice extends AgentModelSpec {
  readonly levels: string[]
}
export function modelsFor(session: Record<string, unknown>, src: Source): ModelChoice[] {
  const list = object(session.models).availableModels
  const out: ModelChoice[] = []
  if (!Array.isArray(list)) return out
  for (const row of list) {
    const meta = object(object(row?._meta)['minimax-code/model'])
    if (meta.providerId !== src.native || typeof row.modelId !== 'string' ||
        !row.modelId.startsWith(src.native + '/')) continue
    const id = row.modelId.slice(src.native.length + 1)
    if (!id || id.length > 128 || (src.models && !src.models.has(id))) continue
    const effort = object(meta.thinking).effortOptions
    const levels = Array.isArray(effort) ? effort.filter((x): x is string => typeof x === 'string') : []
    // Never infer custom vision from a familiar-looking model name.
    const image = src.models ? src.models.get(id) : /^MiniMax-M(?:3(?:\.1-Flash)?|4)(?:#|$)/.test(id) || undefined
    out.push({
      provider: src.provider, id, displayName: src.label + ' · ' + id, custom: !!src.models,
      reasoning: levels.length > 0, levels, input: image ? ['text', 'image'] : ['text'],
      inputLimits: { images: { minEdge: 8, maxAspectRatio: 200 } },
      vision: image === true ? 'supported' : image === false ? 'text_only' : 'unknown',
      contextWindow: typeof meta.contextLimit === 'number' ? meta.contextLimit : undefined,
    })
  }
  return out
}

export async function probe(input: AgentProbeInput): Promise<AgentProbeResult> {
  const { dataDir, selectedModel, signal } = input
  signal?.throwIfAborted()
  const supported = process.platform === 'darwin' && process.arch === 'arm64'
  const exe = supported ? executable() : null
  const configDir = join(dataDir, 'minimax-code')
  let version: string | null = null
  let controlledToolsReady = false
  let issue: string | null = null
  let message: string | null = null
  const models: ModelChoice[] = []
  if (!supported) {
    issue = 'platform_unsupported'
    message = '此工作台主机暂不支持运行 MiniMax Code，仅支持 Apple 芯片 Mac。原会话仍可查看。'
  } else if (!exe) {
    issue = 'host_missing'
    message = '尚未检测到 MiniMax Code，请安装官方程序后重新检测。'
  } else {
    try {
      const all = sources(dataDir)
      const targets = selectedModel ? all.filter(item => item.provider === selectedModel.provider) : all
      if (selectedModel && !targets.length && all.length) throw changed()
      // The probe never sends session/prompt. A failed source cannot grant or
      // withhold access to another provider.
      for (const src of targets.length ? targets : [undefined]) {
        signal?.throwIfAborted()
        const root = mkdtempSync(join(privateDir(join(dataDir, 'tmp')), 'mcode-probe-'))
        try {
          const first = src?.models?.keys().next().value
          const profile = prepareProfile(join(root, 'data'), src, src && first ? src.native + '/' + first : undefined)
          const conn = connect(exe, root, profile, signal)
          try {
            version = (await conn.initialize()).version
            if (!src) continue
            const session = await conn.rpc('session/new', { cwd: conn.cwd, mcpServers: [] })
            const choices = modelsFor(session, src)
            if (selectedModel && !src.oauthDir && choices.some(m => m.id === selectedModel.id)) {
              const native = src.native + '/' + selectedModel.id
              const selected = await conn.rpc('session/set_model', { sessionId: session.sessionId, modelId: native })
              controlledToolsReady = object(selected.models).currentModelId === native && Array.isArray(selected.configOptions) &&
                selected.configOptions.some(x => x.id === 'permissionMode' && x.currentValue === 'default') &&
                controlledProfileReady(profile)
            }
            models.push(...choices)
          } finally { await conn.close() }
        } catch (e) {
          signal?.throwIfAborted()
          message = e instanceof WorkbenchError ? e.message : '无法读取所选服务的模型，请核对专用配置。'
        } finally { rmSync(root, { recursive: true, force: true }) }
      }
      if (!models.length) {
        issue = !version ? 'incompatible' : 'credentials'
        message ??= '未检测到可用模型。使用 Magpie 时，请确认已为 MiniMax Code 启用本机模型并重新检测。第三方模型无需登录 MiniMax 官方账号。'
      }
    } catch (e) {
      signal?.throwIfAborted()
      issue = 'configuration'
      message = e instanceof WorkbenchError ? e.message : 'MiniMax Code 专用配置无法读取，请核对配置文件。'
    }
  }
  const chosen = models.find(m => m.id === selectedModel?.id && m.provider === selectedModel.provider)
  if (!issue && !chosen) {
    issue = 'model'
    message = selectedModel ? changed().message : '请选择要接收任务的服务商和模型。'
  }
  const runtimeIdentity = chosen ? digest([exe, version, chosen.provider, chosen.id]) : null
  return {
    status: {
      host: 'mcode', available: !!chosen, supportsUserImages: true,
      lifecycleState: chosen ? 'idle' : 'error', version, executable: exe, configDir,
      errorCategory: chosen ? null : issue === 'platform_unsupported' ? 'platform_unsupported'
        : issue === 'host_missing' ? 'host_missing' : 'auth_or_connection_failed',
      controlledToolsReady: !!chosen && controlledToolsReady,
      sandboxReady: false, sandboxMessage: 'MiniMax Code 仅支持 YSS 受控工具，无法满足额外的系统沙箱要求。',
      legacyReadOnly: false, model: chosen ?? null,
      thinkingLevels: chosen?.levels ?? [], thinkingLevel: null, credentialsReady: models.length > 0,
      contextWindow: chosen?.contextWindow, issue, message: chosen ? null : message,
    }, models, runtimeIdentity,
  }
}
