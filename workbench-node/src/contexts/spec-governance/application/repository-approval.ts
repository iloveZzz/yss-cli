import { normalizeRelativePath } from '../../../kernel/paths.js'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { sha256 } from '../../../protocol.js'
import { resolveRenameChain, SPEC_LEDGER_DIR } from '../domain/spec-ledger-types.js'
import { readRepoLedger, type RepoLedgerSnapshot } from '../infrastructure/spec-ledger.js'
import { confirmationMatchesCaptured } from '../infrastructure/local-artifacts.js'
import { captureMaterials, specMetadata } from '../infrastructure/workbench.js'
import { fragments, verifiedScopeHead } from './spec-scope.js'
import { inspectQuestions } from './local-questions.js'

type Finding = {status:'done'|'todo'|'gap'|'waiting',reason:string}
const fileOnly: Finding = { status: 'gap', reason: '仅核对文件，未核实认可记录' }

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
      const meta = specMetadata(text)
      if (!meta || !meta.scope.trim() || text.split('<!-- yss-spec').length !== 2)
        return { status:'gap',reason:'主规格元数据待核实' }
      const chain = resolveRenameChain(sourcePath,ledger.renames,paths)
      const belongs = (e:{specPath:string})=>chain.paths.has(e.specPath)
      if (chain.ambiguous || ledger.anomalies.some(a=>!a.specPath || chain.paths.has(a.specPath)))
        return { status:'gap', reason:'账本或更名归属待核实' }
      const full = ledger.confirmations.filter(belongs).sort((a,b)=>a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).at(-1)
      const head = verifiedScopeHead((ledger.scopes ?? []).filter(belongs), full, false)
      const answers = ledger.decisions.filter(belongs).map(d=>({...d,kind:d.responseKind,_source:'ledger'}))
      const {scope,blockers} = inspectQuestions(meta.scope,meta.questions ?? [],answers)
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
        return {status:'gap',reason:intact ? '部分已确认 · '+[...ids].join('、') : '部分已确认，采用材料待核实'}
      }
      if (blockers.length) return {status:'gap',reason:'问题依据或回写待核实'}
      if (meta.contentStatus!=='ready') return {status:'todo',reason:full ? '当前稿有未采用变化' : '文稿尚未声明就绪'}
      if (!full) return {status:'gap',reason:'内容就绪，仓库未查到整稿确认'}
      const capture = captureMaterials(root,{sourcePath},{bytes,digest:sha256(bytes)},meta,scope,authorize)
      return confirmationMatchesCaptured({...full,ledgerFiles:full.files,_ledgerSpecPath:full.specPath},scope,capture,sourcePath)
        ? {status:'done',reason:'仓库已确认当前版本'}
        : {status:'gap',reason:'原采用版保留，当前材料有变化'}
    } catch (err) {
      if (err instanceof Error && err.message==='restricted') return fileOnly
      return {status:'gap',reason:'材料或决定无法完整核对'}
    }
  }
}
