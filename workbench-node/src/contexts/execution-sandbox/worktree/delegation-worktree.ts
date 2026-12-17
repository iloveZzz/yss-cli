import { assertGeneratedBaseline } from './project-initialization.js'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { isRepoFactFile, normalizeRelativePath } from '../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { probeGitBaseline } from './delivery-worktree.js'

export interface TreeBinding {
  id: string
  root: string
  base: string
  branch: string | null
  prefix: string
  original: string
  owner: string
  repository: string
  treeIdentity: string
  gitIdentity: string
}
export interface FileImage { text: string; executable: boolean }
export type Image = FileImage | null
export interface TreeChange { path: string; before: Image; after: Image }
export function refuse(message: string): never {
  throw new WorkbenchError('CONFLICT', message, 409)
}

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
const options = { encoding: 'utf8' as const, maxBuffer: 8 * 1024 * 1024, timeout: 15000,
  env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1' } }
const flags = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false']
function git(cwd: string, ...args: string[]): string {
  try {
    return execFileSync('/usr/bin/git', [...flags, ...args], { ...options, cwd, stdio: ['ignore','pipe','pipe'] })
  } catch { return refuse('Git 核对失败或内容超限，已停止。请检查工程、版本和目录归属。') }
}
const names = (data: string) => data.split('\0').filter(Boolean)
const identity = (path: string) => {
  const info = lstatSync(path, { bigint: true })
  if (info.isSymbolicLink()) refuse('目录指向已变化，不能使用符号链接。')
  return info.dev + ':' + info.ino
}
function assertPath(path: string) {
  if (normalizeRelativePath(path) !== path || isRepoFactFile(path) || /[\x00-\x1f\x7f\ufffd]/.test(path)) {
    refuse('含不支持或受保护的文件，无法安全采用。')
  }
}
function checkedPath(root: string, path: string) {
  assertPath(path)
  let full = root
  for (const part of path.split('/')) {
    full = join(full, part)
    const stat = lstatSync(full, { throwIfNoEntry: false })
    if (stat && (stat.isSymbolicLink() || stat.nlink > 1 && stat.isFile() ||
        (full !== join(root, path) ? !stat.isDirectory() : !stat.isFile()))) {
      refuse('拒绝覆盖链接、目录或特殊文件 · ' + path)
    }
  }
  return full
}
function textOnly(text: string) {
  if (text.includes('\0') || text.includes('\ufffd') || Buffer.byteLength(text) > 1024 * 1024)
    refuse('发现二进制、编码不明或超过 1 MiB 的文件。请先人工核对，原件已保留。')
  return text
}
export function diskImage(root: string, path: string): Image {
  const full = checkedPath(root, path)
  const info = lstatSync(full, { throwIfNoEntry: false })
  if (!info) return null
  if (info.size > 1024 * 1024) refuse('文件超过 1 MiB，保留原件。')
  return { text: textOnly(readFileSync(full, 'utf8')), executable: !!(info.mode & 0o111) }
}
// Keep path names out of the batch protocol. Only object IDs go over stdin.
export function committedFiles(root:string,ref:string,paths:string[]) {
  const result = new Map<string,Image>()
  if (!paths.length) return result
  paths.forEach(assertPath)
  const rows = names(git(root,'ls-tree','-z',ref,'--',...paths)).map(line=>{
    const match = /^(100644|100755) blob ([a-f0-9]{40,64})\t(.+)$/.exec(line)
    if (!match || !paths.includes(match[3])) return refuse('不能采用链接、子模块、目录或路径别名。')
    return {path:match[3],oid:match[2],executable:match[1]==='100755'}
  })
  if (!rows.length) return result
  const data = execFileSync('/usr/bin/git',[...flags,'cat-file','--batch'],{...options,encoding:null,cwd:root,
    input:rows.map(r=>r.oid+'\n').join('')})
  let offset = 0
  for (const r of rows) {
    const end = data.indexOf(10,offset)
    const [oid,type,size] = data.toString('ascii',offset,end).split(' ')
    if (end<0 || oid!==r.oid || type!=='blob' || !/^\d+$/.test(size) || data[end+1+Number(size)]!==10)
      refuse('读取 Git 对象失败。')
    result.set(r.path,{text:textOnly(data.toString('utf8',end+1,end+1+Number(size))),executable:r.executable})
    offset = end+2+Number(size)
  }
  return result
}
export function stagedPaths(project:string,paths:string[]) {
  return paths.length ? names(git(project,'diff','--cached','--relative','--no-renames','--name-only','-z','HEAD','--',...paths)) : []
}
export function assertUnstagedMany(project:string,paths:string[]) {
  const staged=stagedPaths(project,paths)
  if (staged.length) refuse('原工程包含同文件暂存改动 · '+staged[0])
}
export function isIgnoredReport(directory:string,path:string) {
  assertPath(path)
  return names(git(directory,'ls-files','-z','--others','--ignored','--exclude-standard','--',path))[0]===path
}
export function assertAncestor(root:string,before:string,after:string) {
  if (before!==after) git(root,'merge-base','--is-ancestor',before,after)
}
export const sameImage = (a: Image, b: Image) => a === b || (!!a && !!b && a.text === b.text && a.executable === b.executable)
export const imageHash = (a: Image) => sha256(JSON.stringify(a))
export async function addTree(directory: string, id: string, project: string, head: string): Promise<TreeBinding> {
  const { gitRoot, prefix, baseline } = await probeGitBaseline(project)
  if (baseline.head !== head || !/^[0-9a-f]{40,64}$/.test(head) || !/^[0-9a-f]{32}$/.test(id))
    refuse('基线已变化，请重新核对原委派。')
  await assertGeneratedBaseline(project, head)
  const home = join(realpathSync(directory), 'delegation-worktrees')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  if (realpathSync(home) !== home || !relative(gitRoot,home).startsWith('..')) refuse('工作树目录必须独立于原仓库。')
  const root = join(home, id)
  if (lstatSync(root, { throwIfNoEntry: false })) refuse('隔离目录已存在，不能接管或覆盖。')
  const owner = identity(gitRoot) + '/' + identity(baseline.gitDir)
  const repository = identity(baseline.commonDir)
  try {
    await promisify(execFile)('/usr/bin/git', [...flags,'worktree','add','--detach',root,head],
      { ...options, cwd: gitRoot, timeout: 120000 })
  } catch { return refuse('创建工作树失败，未改用原检出。请核对磁盘空间和 Git 状态。') }
  const binding = { id, root, base: head, branch: baseline.branch, prefix, original: gitRoot, owner, repository,
    treeIdentity: identity(root), gitIdentity: identity(join(root, '.git')) }
  verifyTree(binding, directory)
  return binding
}
export function verifyTree(t: TreeBinding, directory: string) {
  if (!/^[0-9a-f]{32}$/.test(t.id) || t.root !== join(realpathSync(directory),'delegation-worktrees',t.id)
      || !existsSync(t.root) || realpathSync(t.root) !== t.root || identity(t.root) !== t.treeIdentity ||
      identity(join(t.root, '.git')) !== t.gitIdentity || realpathSync(join(t.root,t.prefix)) !== join(t.root,t.prefix))
    refuse('工作树失联或目录已被替换，禁止继续。')
  const admin = git(t.root,'rev-parse','--absolute-git-dir').trim()
  if (identity(resolve(t.root,git(t.root,'rev-parse','--git-common-dir').trim())) !== t.repository ||
      realpathSync(readFileSync(join(admin,'gitdir'),'utf8').trim()) !== join(t.root,'.git') ||
      git(t.root,'rev-parse','HEAD').trim() !== t.base || git(t.root,'branch','--show-current').trim())
    refuse('工作树归属、分支或版本发生变化，保留现场待核对。')
}
export function verifyTarget(t: TreeBinding, project: string) {
  if (realpathSync(project) !== join(t.original,t.prefix) ||
      t.owner !== identity(t.original) + '/' + identity(git(t.original,'rev-parse','--absolute-git-dir').trim()) ||
      identity(resolve(t.original,git(t.original,'rev-parse','--git-common-dir').trim())) !== t.repository ||
      (git(t.original,'branch','--show-current').trim() || null) !== t.branch)
    refuse('原检出或分支已切换，停止写回。')
  const head = git(t.original,'rev-parse','HEAD').trim()
  if (t.base !== head) {
    if (!t.branch) refuse('原检出已变化，请重新核对。')
    git(t.original,'merge-base','--is-ancestor',t.base,head)
  }
  return head
}
export function changes(t: TreeBinding, includeIgnored = false): TreeChange[] {
  const paths = new Set([
    ...names(git(t.root, 'diff','--no-ext-diff','--no-renames','--name-only','-z',t.base,'--')),
    ...names(git(t.root,'ls-files','-z','--others',...(includeIgnored ? [] : ['--exclude-standard']))),
  ])
  if (paths.size > 160 || git(t.root,'diff','--cached','--name-only','-z',t.base,'--')) refuse('文件过多或工作树有暂存内容，保留待核对。')
  const committed = committedFiles(t.root,t.base,[...paths])
  let bytes = 0
  return [...paths].sort().map(full => {
    if (t.prefix && !full.startsWith(t.prefix+'/')) refuse('存在超出工程的变更。')
    const path = t.prefix ? full.slice(t.prefix.length+1) : full
    assertPath(path)
    const before = committed.get(full) ?? null
    const after = diskImage(t.root,full)
    bytes += (before?.text.length ?? 0) + (after?.text.length ?? 0)
    if (bytes > 4*1024*1024) refuse('组合差异过大，请缩小委派范围。')
    return {path,before,after}
  })
}
export function mergeImage(path: string, base: Image, ours: Image, next: Image): Image {
  if (sameImage(ours,base) || sameImage(ours,next)) return next
  if (sameImage(base,next)) return ours
  if (!base || !ours || !next || base.executable !== next.executable || base.executable !== ours.executable)
    return refuse('文件新增、删除或模式冲突 · '+path)
  const dir = mkdtempSync(join(tmpdir(),'yss-combine-'))
  try {
    for (const [file, image] of Object.entries({base,ours,next})) writeFileSync(join(dir,file),image.text,{mode:0o600})
    return { text: textOnly(git(dir,'merge-file','-p','ours','base','next')), executable: ours.executable }
  } catch { return refuse('候选或目标版本冲突，请单选或协调后重试 · '+path) }
  finally { rmSync(dir,{force:true,recursive:true}) }
}
export function writeChange(project: string, change: TreeChange) {
  const {path,before,after} = change
  const full = checkedPath(project,path)
  if (!sameImage(before,diskImage(project,path))) refuse('文件已经变化，停止写入 · '+path)
  if (!after) {
    if (before) rmSync(full)
    return
  }
  mkdirSync(resolve(full,'..'), {recursive:true})
  checkedPath(project,path)
  if (!before) {
    writeFileSync(full,after.text,{flag:'wx',mode:after.executable?0o755:0o644})
    return
  }
  const staging = mkdtempSync(join(resolve(full,'..'),'.yss-apply-'))
  try {
    const file = join(staging,'new')
    writeFileSync(file,after.text,{flag:'wx'})
    const mode = lstatSync(full).mode & 0o777
    chmodSync(file,after.executable ? mode | 0o100 : mode & ~0o111)
    if (!sameImage(before,diskImage(project,path))) refuse('写入前文件已变化 · '+path)
    renameSync(file,full)
  } finally { rmSync(staging,{recursive:true,force:true}) }
}
export function removeTree(t: TreeBinding, directory: string, expected: string) {
  verifyTree(t,directory)
  if (inventory(t).stamp !== expected) refuse('回收前出现新内容，原确认已失效。')
  git(t.original,'worktree','remove','--force','--',t.root)
}

// Cleanup counts ignored outputs too. Stream each file instead of decoding it as a candidate.
export function inventory(t:TreeBinding) {
  const tracked = names(git(t.root,'diff','--no-ext-diff','--no-renames','--name-only','-z',t.base,'--'))
  const others = names(git(t.root,'ls-files','-z','--others'))
  if (git(t.root,'diff','--cached','--name-only','-z',t.base,'--')) refuse('存在暂存内容，保留原树。')
  const paths:string[] = []
  const hash = createHash('sha256')
  const buf = Buffer.allocUnsafe(65536)
  let bytes = 0
  for (const full of [...new Set([...tracked,...others])].sort()) {
    if (t.prefix && !full.startsWith(t.prefix+'/')) refuse('存在工程外变更，保留原树。')
    const path = t.prefix ? full.slice(t.prefix.length+1) : full
    const file = checkedPath(t.root,full)
    const stat = lstatSync(file,{throwIfNoEntry:false})
    paths.push(path)
    hash.update(JSON.stringify([path,stat?.mode,stat?.size]))
    if (stat) {
      const fd = openSync(file,'r')
      try {
        for (;;) {
          const n = readSync(fd,buf,0,buf.length,null)
          if (!n) break
          bytes += n
          hash.update(buf.subarray(0,n))
        }
      } finally { closeSync(fd) }
    }
  }
  return {paths,bytes,stamp:hash.digest('hex')}
}
