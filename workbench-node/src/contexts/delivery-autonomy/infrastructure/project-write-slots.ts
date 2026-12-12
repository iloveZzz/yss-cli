import { realpathSync, statSync } from 'node:fs'
import { probeGitBaseline } from '../../execution-sandbox/index.js'
import { WorkbenchError } from '../../../protocol.js'
import { newId } from '../../../store.js'

/**
 * Normalize a registered project directory into a canonical project identity key.
 * Collapses symlinks, path aliases, and linked worktrees of the same Git repository into one lock key (AC-08).
 */
export async function resolveCanonicalProjectKey(rootPath: string): Promise<string> {
  try {
    const probed = await probeGitBaseline(rootPath)
    return `git:${probed.baseline.commonDirIdentity.volume}:${probed.baseline.commonDirIdentity.index}`
  } catch {
    const real = realpathSync(rootPath)
    const st = statSync(real)
    return `dir:${st.dev}:${st.ino}`
  }
}

export class DelegationSlots {
  private readonly claims = new Map<string,{ key:string; tree:string; title:string }>()
  constructor(private readonly onRelease:()=>void) {}

  values() { return this.claims.values() }

  restore(key:string, tree:string, title:string) {
    const id = newId()
    this.claims.set(id,{key,tree,title})
    return { canonicalKey:key, release:()=> {
      if (this.claims.delete(id)) this.onRelease()
    } }
  }

  acquire(key:string, tree:string, title:string) {
    if (!key.startsWith('git:')) throw new WorkbenchError('CONFLICT', '无法核实 Git 仓库，未创建工作树。', 409)
    const claims = [...this.values()]
    if (claims.some(c => c.tree === tree)) throw new WorkbenchError('LOCKED', '等待原成果写入者退出', 409)
    if (claims.filter(c => c.key === key).length >= 2) throw new WorkbenchError('LOCKED', '同仓写委派已占用 2/2，等待名额', 409)
    if (claims.length >= 4) throw new WorkbenchError('LOCKED', '全工作台写委派已占用 4/4，等待名额', 409)
    return this.restore(key,tree,title)
  }
}
