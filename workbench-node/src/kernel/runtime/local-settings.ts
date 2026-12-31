import { readFileSync } from 'node:fs'
import { command, toolPath } from './process-exec.js'
import { getDefaultAgentRuntimeRegistry } from '../../contexts/agent-runtime/index.js'
import type { WorkbenchStore } from '../../store.js'

export function buildIdentity() {
  try {
    return JSON.parse(readFileSync(new URL('../../build-identity.json', import.meta.url), 'utf8'))
  } catch {
    return { commit: null, state: 'node', snapshot: null }
  }
}

async function tool(name: 'git' | 'gh' | 'glab', signal: AbortSignal) {
  const path = toolPath(name)
  if (!path) return { name, available: false, message: '未找到本机工具。' }
  const result = await command(path, ['--version'], signal)
  const version = result.stdout.split(/\r?\n/, 1)[0]?.match(/\b\d+\.\d+\.\d+(?:[-+][\w.-]+)?\b/)?.[0]
  return result.code === 0 && version
    ? { name, available: true, path, version }
    : { name, available: false, path, message: '无法核对本机工具版本。' }
}

export async function localSystem(store: WorkbenchStore, version: string, signal: AbortSignal, force = false) {
  const registry = getDefaultAgentRuntimeRegistry()
  const [tools, probe] = await Promise.all([
    Promise.all([tool('git', signal), tool('gh', signal), tool('glab', signal)]),
    registry.probe(registry.resolveDefaultHost(), { dataDir: store.directory, force }),
  ])
  const { databaseBytes, storage } = store.storageUsage()
  return {
    version: { version, target: `${process.platform}-${process.arch} · Node.js ${process.versions.node}`,
      bundleDigest: null, source: buildIdentity() },
    channelCapabilities: getDefaultAgentRuntimeRegistry().channelCapabilities(),
    dataDir: store.directory, executable: process.execPath, databaseBytes, storage, tools,
    [probe.status.host]: probe.status,
  }
}
