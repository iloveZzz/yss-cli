import { normalizeRelativePath } from '../../../kernel/paths.js'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { sha256 } from '../../../protocol.js'
import { resolveRenameChain, SPEC_LEDGER_DIR } from '../domain/spec-ledger-types.js'
import { readRepoLedger, type RepoLedgerSnapshot } from '../infrastructure/spec-ledger.js'
import { fragments, verifiedScopeHead } from './spec-scope.js'
type Finding = { reason: string }
const fileOnly: Finding = { reason: '仅核对主文件，未核实原决定' }

// One immutable ledger observation per inventory. Do not use the owner's DB,
// git history, or artifacts outside this conversation's readable paths.
export function repositoryApproval(root:string, paths:Set<string>, allowRead:(path:string)=>boolean) {
  const allowed = (path:string) => normalizeRelativePath(path) === path && allowRead(path)
  const authorize = (path:string) => { if (!allowed(path)) throw new Error('restricted') }
  let ledger: RepoLedgerSnapshot | undefined
  try {
    if (allowed(SPEC_LEDGER_DIR)) ledger = readRepoLedger(root,allowed)
  } catch { /* File-only access cannot prove an approval or a missing action. */ }
  return (sourcePath:string, text:string, bytes:Buffer): Finding => {
    if (!ledger) return fileOnly
    try {
      const chain = resolveRenameChain(sourcePath,ledger.renames,paths)
      const belongs = (e:{specPath:string})=>chain.paths.has(e.specPath)
      if (chain.ambiguous || ledger.anomalies.some(a=>!a.specPath || chain.paths.has(a.specPath)))
        return { reason:'原决定的归属无法核实' }
      const full = ledger.confirmations.filter(belongs).sort((a,b)=>a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).at(-1)
      const head = verifiedScopeHead((ledger.scopes ?? []).filter(belongs), full, false)
      if (head) {
        const current = fragments(text).parts
        const ids = new Set(head.parts.map(p=>p.id))
        const matches = (p:{path:string,sha256:string}) => {
          authorize(p.path)
          return sha256(readLocal(projectFile(root,p.path),32*1024*1024))===p.sha256
        }
        const intact = head.parts.every(p=>current.has(p.id) && sha256(current.get(p.id)!.text)===p.hash &&
          p.refs.every(id=>ids.has(id)) && p.materials.every(key=>head.materials.some(m=>m.key===key))) &&
          head.materials.every(m=>matches(m)&&m.inputs.every(matches))
        return { reason: '原条款记录 ' + head.id + ' · ' + head.version + ' · ' + [...ids].join('、') +
          (intact ? ' · 所列条款与材料相符' : ' · 与当前材料的关系无法核实') }
      }
      if (!full || ledger.tamperedIds.has(full.id)) return fileOnly
      const primary = full.files.find(file => file.path === full.specPath)
      if (!primary || !allowed(primary.path)) return fileOnly
      return { reason: '原决定 ' + full.id + ' · ' + primary.sha256 +
        (sha256(bytes) === primary.sha256 ? ' · 仅核对了正文一致' : ' · 原决定对应其他正文版本') }
    } catch (err) {
      if (err instanceof Error && err.message==='restricted') return fileOnly
      return { reason: '材料或决定无法完整核对' }
    }
  }
}
