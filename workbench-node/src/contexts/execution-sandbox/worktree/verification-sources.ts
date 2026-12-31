import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isRepoFactFile, normalizeRelativePath } from '../../../kernel/paths.js'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { WorkbenchError } from '../../../protocol.js'
import { diskImage, refuse, sameImage, type Image } from './delegation-worktree.js'

const maxFile = 1024 * 1024
const maxBytes = 12 * maxFile
const maxEntries = 4096
const flags = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'submodule.recurse=false']
const env = {
  PATH: '/usr/bin:/bin', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
  GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1',
}

// Only read the local object store. Neither a pathspec, revision nor a checkout
// root is passed in from the review form. Never log Git's stderr or source data.
function read(root: string, args: string[], input?: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const fail = () => reject(new WorkbenchError('CONFLICT', '无法安全读取版本，工程不可用或材料超限。', 409))
    const proc = execFile('/usr/bin/git', [...flags, ...args], {
      cwd: root, env, timeout: 15_000, maxBuffer: maxBytes + maxFile, encoding: 'buffer',
    }, (err, stdout) => err ? fail() : resolve(stdout))
    proc.stdin?.on('error', fail)
    proc.stdin?.end(input)
  })
}

const rows = (data: Buffer) => data.toString('utf8').split('\0').filter(Boolean)
const mode = /^(?:100644|100755)$/
const objectId = /^[a-f0-9]{40,64}$/
const key = (path: string) => path.normalize('NFC').toLowerCase()

export function safePath(path: string) {
  try {
    if (!path || path.length > 256 || normalizeRelativePath(path) !== path || isRepoFactFile(path) ||
        /[\x00-\x1f\x7f\ufffd\u202a-\u202e\u2066-\u2069]/u.test(path)) return false
    if (path.split('/').some(p => p.startsWith('.') || p.endsWith('.') || p.trim() !== p ||
        /^(?:node_modules|vendor|target|dist|build|coverage|logs?|private|backups?|secrets?|credentials?)(?:\.|$)/i.test(p))) return false
    if (/(?:^|\/)(?:id_(?:rsa|dsa|ed25519|ecdsa)|.*(?:password|credential|private[-_]?key|secret|access[-_]?token).*)$|\.(?:jks|keystore|crt|cer|p8|der|kdbx|sqlite3?|db|log|bak)$/i.test(path)) return false
    return scanManagedContent('受测文件名', path).clean
  } catch {
    return false
  }
}

export function safeText(text: string) {
  return Buffer.byteLength(text) <= maxFile && !text.includes('\0') && !text.includes('\ufffd') &&
    !/^version https:\/\/git-lfs\.github\.com\/spec\//.test(text) && scanManagedContent('受测文本', text).clean
}

type Entry = { path: string; oid: string; executable: boolean }
async function blobs(root: string, selected: Entry[], strict: boolean) {
  const result = new Map<string, Image>()
  if (!selected.length) return result
  if (selected.length > maxEntries || selected.some(row => !objectId.test(row.oid)))
    refuse('受测仓库超出文件数量限制或存在无效对象。')
  const data = await read(root, ['cat-file', '--batch'], selected.map(e => e.oid + '\n').join(''))
  let offset = 0
  for (const e of selected) {
    const end = data.indexOf(10, offset)
    const [oid, type, size] = data.toString('ascii', offset, end).split(' ')
    const next = end + 1 + Number(size)
    if (end < 0 || oid !== e.oid || type !== 'blob' || !/^\d+$/.test(size) || data[next] !== 10)
      refuse('快照中的 Git 对象不完整。')
    const text = data.toString('utf8', end + 1, next)
    if (!safeText(text)) {
      if (strict) refuse('受测源码包含敏感内容、二进制或超出大小限制。')
    } else result.set(e.path, { text, executable: e.executable })
    offset = next + 1
  }
  if (offset !== data.length) refuse('Git 快照内容不一致。')
  return result
}

async function tree(root: string, head: string) {
  if (!objectId.test(head)) refuse('缺少可核验的提交。')
  return rows(await read(root, ['ls-tree', '-rzl', head, '--', '.'])).map(line => {
    const path = line.slice(line.indexOf('\t') + 1)
    const [kind, type, oid, size] = line.slice(0, line.indexOf('\t')).split(/ +/)
    return { path, oid, executable: kind === '100755', regular: mode.test(kind) && type === 'blob', bytes: Number(size) }
  })
}

// Export ordinary application source only. The verifier gets neither a raw
// archive nor Git metadata, local configuration, hidden files or working copies.
export async function committed(root: string, head: string, include: (path: string) => boolean) {
  const selected: Entry[] = []
  const names = new Set<string>()
  let bytes = 0
  for (const row of await tree(root, head)) {
    if (!include(row.path)) continue
    if (!row.regular || !safePath(row.path) || names.has(key(row.path)))
      refuse('受测源码包含链接、子模块、受保护文件或路径别名。')
    if (!Number.isSafeInteger(row.bytes) || row.bytes > maxFile || (bytes += row.bytes) > maxBytes)
      refuse('单个受测文件不能超过 1 MiB，单仓材料不能超过 12 MiB。')
    selected.push(row)
    names.add(key(row.path))
  }
  return blobs(root, selected, true)
}

// Include staged and unstaged edits and untracked sources without persisting
// file contents. Ignored build output and dependency caches aren't source edits.
export async function currentTree(root: string, head: string, include: (path:string)=>boolean = () => true) {
  const [entries, dirty, untracked] = await Promise.all([
    read(root, ['ls-files','--stage','-z','--','.']),
    read(root, ['diff','--relative','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',head,'--','.']),
    read(root, ['ls-files','--others','--exclude-standard','-z','--','.']),
  ])
  // File names can suggest a focused recheck. Reuse object ids and the
  // existing dirty-file reads. A preview never opens additional files.
  const tests = new Map<string,string>()
  const named = /(?:^|\/)[^/]*\b(?:AC-[A-Z0-9-]+|AV-AC\d+)[^/]*(?:\.(?:test|spec)\.[cm]?[jt]sx?|Tests?\.java)$/i
  const index = rows(entries)
  const edits: (readonly [string, number | null, string?])[] = []
  const files = index.map(line => {
    const path = line.slice(line.indexOf('\t')+1)
    if (named.test(path)) tests.set(path,line)
    return path
  })
  const changed = [...new Set([...rows(dirty), ...rows(untracked)].filter(include))].sort()
  const digest = createHash('sha256').update(head).update(entries)
  if (changed.length > 20000) refuse('本机改动过多，无法可靠核对受测版本。')
  let remaining = 512 * 1024 * 1024
  for (let i=0; i<changed.length; i+=12) {
    const part = await Promise.all(changed.slice(i,i+12).map(async path => {
      if (path.includes('\ufffd') || path.split('/').some(p => !p || p==='..' || p==='.')) refuse('工程文件名不可核对。')
      const full = join(root,path)
      const stat = await lstat(full).catch(err => {
        if (err.code !== 'ENOENT') throw err
      })
      if (!stat) { tests.delete(path); return [path,null] as const }
      if (!stat.isFile() || (remaining -= stat.size) < 0 || await realpath(full) !== full)
        refuse('改动含链接、子模块或超大文件，未将其当作已核实的源码。')
      const file = await open(full,'r')
      try {
        const meta = await file.stat()
        if (meta.dev !== stat.dev || meta.ino !== stat.ino) refuse('核对期间文件已替换。')
        const content = createHash('sha256')
        for await (const chunk of file.createReadStream({autoClose:false})) content.update(chunk)
        const stamp = content.digest('hex')
        if (named.test(path)) tests.set(path,stamp)
        return [path,meta.mode,stamp] as const
      } finally { await file.close() }
    }))
    digest.update(JSON.stringify(part))
    edits.push(...part)
  }
  // The acceptance claim always uses the full snapshot above. Derive a
  // separate identity for a *running copy* from its actual inputs, without
  // re-reading the checkout or weakening the claim when a test changes.
  function inputs(used:(path:string)=>boolean) {
    const lines=index.filter((_,i)=>used(files[i]))
    return createHash('sha256').update(JSON.stringify([lines,edits.filter(([file])=>used(file))])).digest('hex')
  }
  return { snapshot:digest.digest('hex'), inputs, files: [...new Set([...files,...rows(untracked)].filter(include))], tests }
}

// One bounded, read-only inventory per checkout, shared by every AC in this
// request. A missing entry is unknown, never a clean diff. Only a named branch
// at the repository root can attest to a forward change of regular files.
export async function reviewChanges(root: string, head: string, branch: string | null, bases: Set<string>, history = false) {
  if (!branch || !objectId.test(head)) return
  const atHead = async () => (await read(root, ['rev-parse', '--show-prefix', 'HEAD', '--symbolic-full-name', 'HEAD']))
    .toString() === '\n' + head + '\nrefs/heads/' + branch + '\n'
  try {
    if (!await atHead()) return
    const status = rows(await read(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none']))
    if (status.length > maxEntries || status.some(row => row.includes('\ufffd'))) return
    const changes = new Map<string, string[]>()
    for (const base of [...bases].slice(0, 8)) {
      if (head === base || !objectId.test(base) || head.length !== base.length) continue
      try {
        await read(root, ['merge-base', '--is-ancestor', base, head])
        const diff = rows(await read(root, ['diff-tree', '-r', '--no-commit-id', '--raw', '--no-renames', '-z',
          '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', base, head, '--']))
        if (diff.length > 2 * maxEntries || diff.length % 2) continue
        const paths: string[] = []
        for (let i = 0; i < diff.length; i += 2) {
          const [before, after, , , action] = diff[i].slice(1).split(' ')
          const path = diff[i + 1]
          if (!mode.test(after) || !(action === 'M' && mode.test(before) || action === 'A' && before === '000000') ||
              /[\x00-\x1f\ufffd]/.test(path)) break
          paths.push(path)
        }
        if (paths.length * 2 === diff.length) changes.set(base, paths)
      } catch { /* Divergence, missing objects or a limit invalidate this base. */ }
    }
    // A generated worktree snapshot can predate the published API commit.
    // Read a bounded local lineage, never pass a reported revision to Git.
    const recent = history ? await read(root, ['rev-list', '--max-count=128', head])
      .then(data => new Set(data.toString().trim().split('\n').filter(id => objectId.test(id))))
      .catch(() => undefined) : undefined
    if (await atHead()) return { status, changes, recent }
  } catch { /* Retain the existing exact-checkout comparison only. */ }
}

export type LocalChange = { path: string; base: Image; index: Image; working: Image }

// Treat the index and the working file as separate snapshots. A partially
// staged file must never quietly add the unstaged edits to a selected blob.
export async function localChanges(root: string, head: string, include: (path: string) => boolean) {
  const prefix = (await read(root, ['rev-parse', '--show-prefix'])).toString().replace(/\n$/, '')
  const status = rows(await read(root, ['status', '--porcelain=v1', '--no-renames', '--untracked-files=all',
    '--ignore-submodules=all', '-z', '--', '.']))
  const pending = new Set<string>()
  const rejected = new Set<string>()
  const canonical = new Map<string, string>()
  for (const line of status) {
    const full = line.slice(3)
    if (!full.startsWith(prefix)) continue
    const path = full.slice(prefix.length)
    if (!include(path) || !safePath(path) || !/^(?:\?\?|[ MAD][ MAD]) /.test(line)) { rejected.add(path); continue }
    const other = canonical.get(key(path))
    if (other) { rejected.add(path); rejected.add(other); continue }
    canonical.set(key(path), path)
    pending.add(path)
  }
  if (pending.size > 200) refuse('本机待核对文件超过 200 个，请缩小范围。')
  const changes: LocalChange[] = []
  if (pending.size) {
    const before = (await tree(root, head)).filter(row => pending.has(row.path))
    const staged = rows(await read(root, ['ls-files', '--stage', '-z', '--', '.'])).flatMap(line => {
      const path = line.slice(line.indexOf('\t') + 1)
      if (!pending.has(path)) return []
      const [kind, oid, stage] = line.slice(0, line.indexOf('\t')).split(' ')
      if (stage !== '0' || !mode.test(kind)) { rejected.add(path); return [] }
      return [{ path, oid, executable: kind === '100755' }]
    })
    for (const row of before) if (!row.regular || row.bytes > maxFile) rejected.add(row.path)
    const base = await blobs(root, before.filter(row => !rejected.has(row.path)), false)
    const index = await blobs(root, staged.filter(row => !rejected.has(row.path)), false)
    for (const row of before) if (!base.has(row.path)) rejected.add(row.path)
    for (const row of staged) if (!index.has(row.path)) rejected.add(row.path)
    let bytes = 0
    for (const path of pending) {
      if (rejected.has(path)) continue
      let working: Image
      try { working = diskImage(root, path) } catch { rejected.add(path); continue }
      if (working && !safeText(working.text)) { rejected.add(path); continue }
      if (working && (bytes += Buffer.byteLength(working.text)) > maxBytes) refuse('本机待核对改动超过 12 MiB。')
      const row = { path, base: base.get(path) ?? null, index: index.get(path) ?? null, working }
      if (!sameImage(row.base, row.index) || !sameImage(row.index, working)) changes.push(row)
    }
  }
  return { changes, excluded: rejected.size }
}
