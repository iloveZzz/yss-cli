import { join } from 'node:path'
import { connectStdio } from '../shared/acp-stdio.js'
import { object, privateDir, unavailable } from './profile.js'

export function connect(exe: string, root: string, profile: string, signal?: AbortSignal, denyTools = false) {
  signal?.throwIfAborted()
  const cwd = privateDir(join(root, 'workspace'))
  const conn = connectStdio('MiniMax Code', exe, ['acp', '--no-ptc'], cwd, {
    HOME: privateDir(join(root, 'home')), TMPDIR: privateDir(join(root, 'tmp')),
    MINIMAX_DATA_DIR: profile, MCODE_OFFLINE: '1', DO_NOT_TRACK: '1', LANG: 'en_US.UTF-8',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
  }, signal, denyTools ? '零工具请求检测到工具或权限调用，已丢弃结果。' : undefined)
  async function initialize() {
    const init = await conn.rpc('initialize', { protocolVersion: 1, clientInfo: { name: 'yss', version: '1' }, clientCapabilities: { session: { compaction: {} } } })
    const info = object(init.agentInfo)
    const caps = object(init.agentCapabilities)
    const extensions = object(object(init._meta)['minimax-code/extensions']).methods
    // Native tool and permission policy semantics have been checked on this release.
    if (info.name !== 'minimax-code' || info.version !== '0.8.8' || init.protocolVersion !== 1 ||
        !object(caps.sessionCapabilities).resume || object(caps.mcpCapabilities).http !== true ||
        object(caps.promptCapabilities).image !== true) {
      throw unavailable('当前 MiniMax Code 版本或能力不兼容，仅已验证 0.8.8 的受控工具、图片与续聊。')
    }
    return { version: info.version, steer: Array.isArray(extensions) && extensions.includes('mcode/session/steer') }
  }
  return { ...conn, initialize }
}
