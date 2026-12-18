import { execFile } from 'node:child_process'
import { accessSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { closeSync, mkdtempSync, openSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { inside, isProtectedFileName } from '../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import type { ProjectReadiness } from '../../../protocol/contracts/bot-project-readiness.js'
import { isPathInsideSensitiveHomeDir } from '../domain/gui-control-policy.js'

const run = promisify(execFile)
const metadata = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
const gitHookNames = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'reference-transaction', 'post-index-change']
const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false })
function key(path: string, kind: 'git' | 'dir') {
  const s = lstatSync(path)
  if (!s.isDirectory() || realpathSync(path) !== path) throw new WorkbenchError('UNSAFE_PATH', '工程路径已变化，请重新核对。', 409)
  return kind + ':' + s.dev + ':' + s.ino
}

// Respect Git's user/system policy locations without inheriting repository, index or identity overrides.
const configLocations = ['XDG_CONFIG_HOME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM'] as const

function gitAt(root: string, pinned = false, temporaryIndex?: string) {
  const locations = Object.fromEntries(configLocations.flatMap(name => {
    const path = process.env[name]
    return path && isAbsolute(path) ? [[name, path]] : []
  }))
  const flags = ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'submodule.recurse=false']
  if (pinned) flags.push('--git-dir=' + join(root, '.git'), '--work-tree=' + root)
  return async (args: string[], optional = false, input?: string) => {
    try {
      const command = run('/usr/bin/git', [...flags, ...args], {
        cwd: root, timeout: 10000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
        env: { ...locations, ...(temporaryIndex ? {GIT_INDEX_FILE: temporaryIndex} : {}), HOME: homedir(), PATH: '/usr/bin:/bin', LANG: 'C', GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' },
      })
      command.child.stdin?.end(input)
      const { stdout, stderr } = await command
      if (/^(warning: (ignoring broken ref|ignoring dangling symref)|error:|fatal:)/m.test(stderr)) throw new Error()
      return stdout.replace(/\n$/, '')
    } catch (cause) {
      const e = cause as { code?: number | string, stderr?: string }
      if (optional && e.code === 1 && !e.stderr) return ''
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel' &&
          e.code === 128 && e.stderr?.startsWith('fatal: not a git repository')) return ''
      throw new WorkbenchError('PROJECT_GIT', e.code === 'ENOENT' ? '请检查本机 Git 和工程目录。' :
        'Git 核对失败，请检查仓库完整性、锁和目录权限。', 409, { detail: 'git ' + args[0] + ' · ' + (e.code ?? 'invalid') })
    }
  }
}

function empty(root: string, hasGit: boolean) {
  return readdirSync(root, { withFileTypes: true }).every(entry =>
    (entry.isFile() && metadata.has(entry.name)) || (hasGit && entry.isDirectory() && entry.name === '.git'))
}

// A broken .git marker can make discovery skip the checkout and find an unrelated ancestor.
function nearestMarker(root: string) {
  for (let path = root; ; path = dirname(path)) {
    if (stat(join(path, '.git'))) return path
    if (dirname(path) === path) return ''
  }
}

function checkGitFiles(dir: string, branch: string, ownLock = false) {
  const head = join(dir, 'HEAD')
  const info = stat(head)
  if (!info?.isFile() || info.size > 8192 || readFileSync(head, 'utf8').trim() !== 'ref: ' + branch) return false
  // Reject indirection even below refs/heads (branch names may contain slashes).
  for (const prefix of [dir, join(dir, 'logs')]) {
    let path = prefix
    for (const part of branch.split('/')) {
      path = join(path, part)
      if (stat(path)?.isSymbolicLink() || stat(path + '.lock')) return false
    }
  }
  for (const name of ['HEAD', 'config', 'index', 'objects', 'objects/info', 'objects/pack', 'refs', 'refs/heads', 'logs', 'logs/refs', 'packed-refs', 'hooks']) {
    const file = join(dir, name)
    if (stat(file)?.isSymbolicLink()) return false
  }
  if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer',
    'BISECT_LOG', ...(ownLock ? [] : ['index.lock']), 'HEAD.lock', 'objects/info/alternates', 'commondir', 'worktrees', 'shallow'].some(n => stat(join(dir, n)))) return false
  return !readdirSync(join(dir, 'objects'), { withFileTypes: true }).some(entry => entry.isSymbolicLink())
}

type Probe = Pick<ProjectReadiness, 'status' | 'reason' | 'digest' | 'canInitialize' | 'parentRoot'> & {
  directoryKey: string
  repositoryKey?: string
  repositoryPath?: string
  worktreeKey?: string
  worktreePath?: string
  branch?: string
  head?: string
}

// Recheck all pins synchronously after the last asynchronous checkout of a multi-project request.
export function projectIdentityMatches(root: string, probe: Probe) {
  return key(root, 'dir') === probe.directoryKey &&
    (!probe.repositoryPath || key(probe.repositoryPath, 'git') === probe.repositoryKey) &&
    (!probe.worktreePath || key(probe.worktreePath, 'git') === probe.worktreeKey)
}

// Include staged entries and names removed from the index but still present in HEAD.
async function trackedChild(git: ReturnType<typeof gitAt>, name: string, head: string) {
  const index = await git(['ls-files', '--stage', '-z', '--', ':(icase,literal)' + name])
  if (index.split('\0').some(item => item.startsWith('160000 '))) return 'SUBMODULE'
  if (!head) return index ? 'TRACKED' : undefined
  const tree = await git(['ls-tree', '-z', head])
  const key = name.normalize().toLowerCase()
  const entry = tree.split('\0').find(item => item.slice(item.indexOf('\t') + 1).normalize().toLowerCase() === key)
  if (entry?.startsWith('160000 ')) return 'SUBMODULE'
  if (index || entry) return 'TRACKED'
}

// A shared checkout is fine for an existing channel, but its working tree is
// not a grant to create nested repositories. Only the selected root can host them.
export async function inspectChannelProject(parent: string) {
  const probe = await inspectProjectGit(parent)
  if (probe.parentRoot)
    throw new WorkbenchError('PROJECT_GIT', '频道登记工程共用父仓，不能在此创建三仓。请选择仓库外的存放位置。', 409)
  if (probe.status !== 'ready' || !probe.head)
    throw new WorkbenchError('PROJECT_CHANGED', '频道登记工程没有可用的 Git 提交。请核对工程或更改存放位置。', 409)
  if (nearestMarker(dirname(parent))) {
    const outer = gitAt(dirname(parent))
    const head = await outer(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], true)
    if (await trackedChild(outer, basename(parent), head))
      throw new WorkbenchError('PROJECT_GIT', '频道登记工程已由外层仓库跟踪，请选择独立的存放位置。', 409)
  }
  return { gitRoot: parent, digest: probe.digest, head: probe.head }
}

// A monorepo may already track ordinary files here. A gitlink must never be
// populated as an ordinary directory, even when its checkout is absent.
export async function checkChannelChild(root: string) {
  const git = gitAt(dirname(root))
  const name = basename(root).normalize('NFC').toLowerCase()
  for (const args of [['ls-files', '--stage', '-z'], ['ls-tree', '-rz', 'HEAD']]) {
    const paths = await git(args)
    if (paths.split('\0').some(entry => entry.startsWith('160000 ') &&
        entry.slice(entry.indexOf('\t') + 1).split('/')[0]!.normalize('NFC').toLowerCase() === name))
      throw new WorkbenchError('PROJECT_GIT', '目标含 Git 子模块，请更换目录。', 409)
  }
}

// Only called for a real ancestor already matched by the local path guard.
export async function inspectAncestorHead(root: string): Promise<'commit' | 'unborn' | 'unknown'> {
  if (!stat(join(root, '.git'))?.isDirectory()) return 'unknown'
  const git = gitAt(root, true)
  try {
    if (await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], true)) return 'commit'
    const branch = await git(['symbolic-ref', '-q', 'HEAD'], true)
    if (branch.startsWith('refs/heads/') && !(await git(['rev-parse', '--verify', '--quiet', 'HEAD'], true)))
      return 'unborn'
  } catch { /* Unreadable or inconsistent metadata is not evidence of an empty repository. */ }
  return 'unknown'
}

export async function inspectChannelParent(root: string, inspection?: Awaited<ReturnType<typeof inspectChannelProject>>) {
  const { gitRoot, digest, head } = inspection ?? await inspectChannelProject(dirname(root))
  if (gitRoot !== dirname(root)) throw new WorkbenchError('PROJECT_CHANGED', '频道登记工程已变化。', 409)
  const reason = await trackedChild(gitAt(gitRoot), basename(root), head)
  if (reason) throw new WorkbenchError('PROJECT_GIT', '目标目录已由频道登记工程跟踪，请选择其他目录。', 409, { reason })
  return { gitRoot, digest }
}

export async function inspectProjectGit(root: string, pinRemotes = false, generated?: () => boolean, channelGitRoot?: string) {
  const probe = await probeProject(root, undefined, generated, channelGitRoot)
  if (!pinRemotes || probe.status !== 'ready') return probe
  const git = gitAt(root)
  const remotes = await git(['remote', '-v'])
  const config = await git(['config', '--null', '--list'])
  return {...probe, digest: sha256(JSON.stringify([probe.digest, remotes, config]))}
}

async function probeProject(root: string, pendingCommit?: string, generated?: () => boolean, channelGitRoot?: string): Promise<Probe> {
  const directoryKey = key(root, 'dir')
  const git = gitAt(root)
  const top = await git(['rev-parse', '--show-toplevel'])
  const parentRoot = top && top !== root ? top : undefined
  const facts: string[] = [root, directoryKey, top]
  const result = (status: Probe['status'], reason: string, more: Partial<Probe> = {}): Probe => ({
    directoryKey, status, reason, digest: sha256(JSON.stringify([status, ...facts])),
    canInitialize: status.startsWith('needs_'), parentRoot, ...more,
  })
  const manual = (reason: string) => result('manual_required', reason)
  if (nearestMarker(root) !== top || (top && (!inside(top, root) || realpathSync(top) !== top)))
    return result('unavailable', '仓库位置异常，请检查 .git 和工程目录。')
  let branch = 'refs/heads/main'
  let repositoryKey: string | undefined
  let repositoryPath: string | undefined
  // Before the child has its own .git, discovery returns the channel checkout.
  // Never use its HEAD, repository key, index or local config for the child.
  if (top && !(parentRoot && parentRoot === channelGitRoot)) {
    const dir = resolve(root, await git(['rev-parse', '--absolute-git-dir']))
    const common = resolve(root, await git(['rev-parse', '--git-common-dir']))
    repositoryPath = common
    repositoryKey = key(common, 'git')
    const worktreeKey = key(dir, 'git')
    facts.push(worktreeKey, repositoryKey)
    const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], true)
    const index = await git(['ls-files', '--stage', '-z', '--full-name', ':/'])
    facts.push(sha256(index))
    if (head) {
      facts.push(head, await git(['symbolic-ref', '-q', 'HEAD'], true))
      // An empty, untracked folder has no checkout of its own. A commit in an
      // ancestor must not silently turn that ancestor into the selected project.
      if (!parentRoot || !empty(root, false))
        return result('ready', '工程已就绪', { repositoryKey, repositoryPath, worktreeKey, worktreePath: dir, head })
    }
    if (parentRoot && (stat(join(parentRoot, '.gitmodules')) ||
        await trackedChild(gitAt(dirname(root)), basename(root), head)))
      return manual('工程位于含子模块的父仓或已由父仓跟踪，请选择独立工程。')
    if (!head) {
      branch = await git(['symbolic-ref', '-q', 'HEAD'], true)
      if (!branch.startsWith('refs/heads/') || dir !== join(top, '.git') || common !== dir || !checkGitFiles(dir, branch) ||
          stat(join(dir, 'logs/HEAD')) ||
          await git(['rev-parse', '--verify', '--quiet', 'HEAD'], true) || await git(['for-each-ref', '--count=1']) ||
          await git(['remote']) || (top === root && index)) {
        return manual('未找到有效提交，仓库已有引用、暂存内容、远程或特殊配置，请先在本地核对。')
      }
      await git(['check-ref-format', branch])
      const objects = await git(['fsck', '--connectivity-only', '--no-reflogs', '--unreachable'])
      if (objects.split('\n').some(line => /^(dangling|unreachable) commit /.test(line) && line.split(' ')[2] !== pendingCommit))
        return manual('仓库中存在失去引用的提交，请先在本地核对历史。')
      const config = await git(['config', '--null', '--list'])
      if (config.split('\0').some(entry => /^(branch\..+\.(remote|pushremote|merge)|remote\.pushdefault)(\n|$)/i.test(entry)))
        return manual('仓库已有分支跟踪或推送配置，请先核对远程归属。')
      facts.push(branch, sha256(config))
    }
  }
  if (root === homedir() || root === dirname(root) || root.split(sep).some(isProtectedFileName) ||
      isPathInsideSensitiveHomeDir(root, homedir())) return manual('受保护目录不能自动初始化。')
  if (!(generated ? generated() : empty(root, top === root))) return manual('目录已有文件，请先在本地完成工程接入和首次提交。')
  accessSync(root, constants.W_OK | constants.X_OK)
  if (top === root) accessSync(join(root, '.git'), constants.W_OK | constants.X_OK)
  // Host credential helpers and HTTP options are unrelated to local commits. Never pass them to Git.
  const policyKey = /\b(?:commit\.gpgsign|hook\.|core\.hookspath|init\.templatedir|include(?:if)?\.|user\.|author\.|committer\.)/i
  if (configLocations.some(name => process.env[name] && !isAbsolute(process.env[name]!)) ||
      Object.keys(process.env).some(key => /^GIT_CONFIG_KEY_\d+$/.test(key) && policyKey.test(process.env[key] ?? '')) ||
      policyKey.test(process.env.GIT_CONFIG_PARAMETERS ?? ''))
    return manual('无法核实当前 Git 配置来源，请在本地完成首次提交。')
  // A new standalone repository must never borrow the parent repository's local identity.
  const config = await gitAt(root, true)(['config', '--null', '--list'])
  const settings = config.split('\0')
  facts.push(sha256(config))
  const value = (name: string) => settings.findLast(entry => entry.startsWith(name + '\n'))?.slice(name.length + 1).trim()
  const missing = ['name', 'email'].filter(name => !value('user.' + name))
  if (missing.length) return manual('请先配置 Git ' + missing.map(n => n === 'name' ? '姓名（user.name）' : '邮箱（user.email）').join('和') + '，然后重新检查。')
  if (settings.some(v => /^commit\.gpgsign(?:\n|$)/i.test(v) && !/\n(false|off|no|0)$/i.test(v)))
    return manual('Git 要求签名，请在本地完成首次提交。')
  if (top !== root && value('init.templatedir')) return manual('Git 配有自定义初始化模板，请先在本地初始化。')
  // Git also supports hooks configured with hook.<name>.event, without files in .git/hooks.
  if (settings.some(entry => /^hook\..+\.event\n/i.test(entry) && gitHookNames.includes(entry.split('\n')[1]!.trim())))
    return manual('Git 配置了提交或引用变更钩子，请在本地完成首次提交。')
  const hooks = top === root ? resolve(root, await git(['rev-parse', '--git-path', 'hooks'])) : value('core.hookspath')
  if (hooks && (top !== root || gitHookNames.some(name => {
    const file = join(hooks, name)
    return stat(file) && (statSync(file).mode & 0o111) !== 0
  }))) return manual('仓库配置了提交钩子，请在本地完成首次提交。')
  if (top === root) return result('needs_initial_commit', '仓库尚无提交，将在当前分支建立首次空提交。', { branch, repositoryKey, repositoryPath })
  if (parentRoot && parentRoot === channelGitRoot)
    return result('needs_independent_repo', '将在频道登记工程内建立独立 Git 仓库。', { branch: 'refs/heads/main' })
  if (parentRoot) return result('needs_independent_repo', '仅在当前空目录初始化 Git，父仓库可能将其显示为未跟踪目录。不会在父仓库暂存或提交。', { branch: 'refs/heads/main' })
  return result('needs_init', '目录为空，将初始化本地 Git 并建立首次空提交，不生成业务文件。', { branch })
}

interface InitializationAccess {
  claim: (key: string) => void
  guard: () => void
  authorize: () => Promise<void>
}

export async function initializeProjectGit(root: string, expected: Probe, { claim, guard, authorize }: InitializationAccess) {
  return initialize(root, expected, { claim, guard, authorize })
}

// Only a *completed* local generation job may authorize the non-empty case.
// Do not stage generated files. The initial tree must still be empty.
export async function initializeGeneratedGit(root: string, access: InitializationAccess, generated: () => boolean,
  repositoryKey?: string, channelGitRoot?: string) {
  const expected = await probeProject(root, undefined, generated, channelGitRoot)
  if ((expected.parentRoot && expected.parentRoot !== channelGitRoot) || !expected.canInitialize) throw new WorkbenchError('PROJECT_GIT', expected.reason, 409)
  if (expected.repositoryKey !== repositoryKey) throw new WorkbenchError('PROJECT_CHANGED', 'Git 目录已变化，请重新检查。', 409)
  return initialize(root, expected, access, generated, channelGitRoot)
}

async function initialize(root: string, expected: Probe, { claim, guard, authorize }: InitializationAccess,
  generated?: () => boolean, channelGitRoot?: string) {
  const changed = () => new WorkbenchError('PROJECT_CHANGED', '工程状态已变化，请重新检查。', 409)
  const git = gitAt(root, true)
  const dir = join(root, '.git')
  await authorize()
  let probe = await probeProject(root, undefined, generated, channelGitRoot)
  if (!probe.canInitialize || probe.digest !== expected.digest) throw changed()
  guard()
  if (probe.status !== 'needs_initial_commit') {
    if (key(root, 'dir') !== expected.directoryKey || !(generated ? generated() : empty(root, false)) ||
        nearestMarker(root) !== (expected.parentRoot ?? '')) throw changed()
    // Exclusive creation prevents git init from reinitializing an existing or substituted .git.
    mkdirSync(dir, { mode: 0o700 })
    const created = key(dir, 'git')
    claim(created)
    await git(['init', '--template=', '--initial-branch=main', '--quiet'])
    probe = await probeProject(root, undefined, generated)
    if (!probe.canInitialize) throw new WorkbenchError('PROJECT_GIT', probe.reason, 409)
    if (probe.repositoryKey !== created || probe.branch !== 'refs/heads/main') throw changed()
  }
  if (probe.status !== 'needs_initial_commit' || !probe.branch) throw changed()
  const branch = probe.branch
  const check = () => {
    guard()
    if (key(root, 'dir') !== expected.directoryKey || key(dir, 'git') !== probe.repositoryKey ||
        !(generated ? generated() : empty(root, true)) || !checkGitFiles(dir, branch)) throw changed()
  }
  check()
  // Never read the user's index to form a commit. Atomically create only a previously absent ref.
  const tree = await git(['mktree'], false, '')
  // The local session or team grant may have been revoked while preparing the repository.
  await authorize()
  check()
  const commit = await git(['commit-tree', tree, '-m', 'chore: initialize repository'])
  if (await git(['show', '-s', '--no-show-signature', '--format=%T:%P', commit]) !== tree + ':') throw changed()
  if ((await probeProject(root, commit, generated)).digest !== probe.digest) throw changed()
  check()
  await git(['update-ref', '--no-deref', probe.branch, commit, '0'.repeat(commit.length)])
  check()
  const after = await inspectProjectGit(root)
  if (after.status !== 'ready' || after.head !== commit || after.parentRoot || after.repositoryKey !== probe.repositoryKey ||
      await git(['symbolic-ref', '-q', 'HEAD']) !== branch || await git(['ls-files', '--stage', '-z'])) throw changed()
  return after
}

// An empty working tree after removing tracked files is never a fresh repository.
export async function inspectEmptyBaseline(root: string, ownLock = false) {
  const git = gitAt(root, true)
  const dir = join(root, '.git')
  const branch = await git(['symbolic-ref', '-q', 'HEAD'], true)
  if (!branch.startsWith('refs/heads/') || !checkGitFiles(dir, branch, ownLock)) return
  const head = await git(['rev-parse', '--verify', 'HEAD^{commit}'])
  if (await git(['for-each-ref', '--format=%(refname)']) !== branch ||
      await git(['rev-list', '--count', 'HEAD']) !== '1' || await git(['ls-tree', 'HEAD']) ||
      await git(['ls-files', '--stage', '-z']) || await git(['remote']) ||
      (await git(['rev-list', '--all', '--reflog', '--count'])) !== '1') return
  if (!ownLock && /^(dangling|unreachable) commit /m.test(
    await git(['fsck', '--connectivity-only', '--no-reflogs', '--unreachable']))) return
  const config = await git(['config', '--list', '--null'])
  if (config.split('\0').some(line=>/^(branch\..+\.(remote|merge|pushremote)|remote\.|hook\..+\.event|core\.hookspath|core\.sparsecheckout|extensions\.worktreeconfig|core\.worktree|extensions\.partialclone|core\.alternaterefscommand)/i.test(line))) return
  const hooks = join(dir,'hooks')
  if (gitHookNames.some(name => (stat(join(hooks,name))?.mode ?? 0) & 0o111)) return
  return { head, branch, config: sha256(config), signed: /(?:^|\0)commit\.gpgsign\n(?:true|yes|1|on)\0/i.test(config) }
}

function unsafeSnapshot(): never {
  throw new WorkbenchError('PROJECT_CHANGED','本地基线、生成文件或暂存区已变化，请重新核对。',409)
}

// The index used to form the commit is private. Install it only when the original
// index is still empty and locked, so the new HEAD does not stage mass deletions.
export async function commitGeneratedFiles(root:string, expectedHead:string, files:ReadonlyMap<string,string>,
  guard:()=>void, authorize:()=>Promise<void>, record:(commit:string)=>void) {
  const original=await inspectEmptyBaseline(root)
  if (!original || original.head!==expectedHead || !files.size) unsafeSnapshot()
  if (original.signed) throw new WorkbenchError('PROJECT_GIT','仓库要求签名，请在本机完成文件提交。',409)
  const scratch=mkdtempSync(join(tmpdir(),'yss-index-'))
  const index=join(scratch,'index')
  const lock=join(root,'.git/index.lock')
  const git=gitAt(root,true,index)
  const published=gitAt(root,true)
  let owned=''
  try {
    const names=[...files.keys()]
    if (names.some(n=>!n || isAbsolute(n) || /(?:^|\/)(?:\.env(?:\..*)?|[^/]+\.(?:p12|pem|key|pfx)|credentials(?:\.json)?)$/i.test(n) || /[\r\n\0]/.test(n) || n.split('/').some(s=>['','.','..','.git'].includes(s)) ||
      (n.startsWith('.yss/') && !['.yss/project.json','.yss/scaffold.json'].includes(n)))) unsafeSnapshot()
    const paths=names.join('\0')+'\0'
    await authorize()
    guard()
    const attributes=(await git(['check-attr','-z','--stdin','filter'],false,paths)).split('\0')
    if (attributes.some((v,i)=>i%3===2 && !['unspecified','unset'].includes(v))) unsafeSnapshot()
    await git(['read-tree', '--empty'])
    await git(['--literal-pathspecs','add','--pathspec-from-file=-','--pathspec-file-nul'],false,paths)
    const staged=(await git(['ls-files','--stage','-z'])).split('\0').filter(Boolean)
    if (staged.length!==files.size) unsafeSnapshot()
    for (const entry of staged) {
      const match=/^100(?:644|755) ([a-f0-9]+) 0\t(.+)$/u.exec(entry)
      if (!match || !files.has(match[2])) unsafeSnapshot()
      const data=readFileSync(join(root,match[2]))
      const hash=createHash(expectedHead.length===64?'sha256':'sha1').update('blob '+data.length+'\0').update(data).digest('hex')
      if (sha256(data)!==files.get(match[2]) || hash!==match[1]) unsafeSnapshot()
    }
    const tree=await git(['write-tree'])
    const commit=await git(['commit-tree',tree,'-p',expectedHead,'-m','chore: initialize project files'])
    if (await git(['show','-s','--format=%T:%P',commit])!==tree+':'+expectedHead) unsafeSnapshot()
    await authorize()
    guard()
    const fd=openSync(lock,'wx',0o600)
    try {
      owned=String(statSync(lock).ino)
      writeFileSync(fd,readFileSync(index))
    } finally { closeSync(fd) }
    if (JSON.stringify(await inspectEmptyBaseline(root,true))!==JSON.stringify(original)) unsafeSnapshot()
    if (String(stat(lock)?.ino)!==owned || !readFileSync(lock).equals(readFileSync(index))) unsafeSnapshot()
    guard()
    record(commit)
    await published(['update-ref','--no-deref',original.branch,commit,expectedHead])
    if (String(stat(lock)?.ino)!==owned) unsafeSnapshot()
    renameSync(lock,join(root,'.git/index'))
    owned=''
    if (await published(['rev-parse','HEAD'])!==commit || await published(['diff','--cached','--name-only','HEAD'])) unsafeSnapshot()
    return commit
  } finally {
    if (owned && String(stat(lock)?.ino)===owned) unlinkSync(lock)
    rmSync(scratch,{recursive:true,force:true})
  }
}

// Check at dispatch, since a user may have committed the generated files since setup.
// A skills-only attachment on an existing checkout does not require a new baseline.
export async function assertGeneratedBaseline(root: string, head: string) {
  if (!stat(join(root, '.yss'))?.isDirectory()) return
  const git = gitAt(root)
  for (const name of ['scaffold', 'project']) {
    const receipt = join(root, '.yss', name + '.json')
    const info = stat(receipt)
    if (!info?.isFile() || info.size > 8 * 1024 * 1024) continue
    let value
    try { value = JSON.parse(readFileSync(receipt, 'utf8')) } catch { continue }
    if (value?.format !== 'yss.' + name || (name === 'project' && value.installation !== 'project')) continue
    const paths = Object.keys(name === 'scaffold' ? value.files ?? {} : value.managed ?? {})
    const tracked = new Set((await git(['ls-tree', '-r', '-z', '--name-only', head, '--', '.'])).split('\0'))
    if (paths.some(path => !tracked.has(path) && !isAbsolute(path) && !path.split('/').includes('..') &&
        stat(join(root, path))?.isFile()))
      throw new WorkbenchError('PROJECT_CHANGED', '隔离任务使用的 Git 提交尚未包含本机生成的工程文件。请先在本地核对并提交，再发起任务。', 409)
  }
}

// An ignore rule alone does not protect an already tracked personal file.
// Reuse requires an existing tracked subtree. A parent's HEAD never authorizes a new child checkout.
export async function trackedProjectPath(root:string, top:string) {
  const subpath=relative(top,root).split(sep).join('/')
  if(!inside(top,root) || !/^[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*$/u.test(subpath) ||
    !stat(join(top,'.git'))?.isDirectory() || stat(join(top,'.gitmodules')) || nearestMarker(root)!==top ||
    nearestMarker(dirname(top)) || realpathSync(root)!==root || realpathSync(top)!==top)
    throw new WorkbenchError('PROJECT_GIT','复用需要已跟踪的普通工程子目录。',409)
  const git=gitAt(top)
  const path=':(literal)'+subpath
  const index=await git(['ls-files','--stage','-z','--',path])
  const tree=await git(['ls-tree','-rz','HEAD','--',path])
  if(!index || !tree || [index,tree].some(text=>text.split('\0').some(line=>line.startsWith('160000 '))))
    throw new WorkbenchError('PROJECT_GIT','目录尚未纳入版本管理或包含子模块，不能作为普通工程接入。',409)
  return subpath
}

export async function checkPrivateBinding(root: string, top=root) {
  const git = gitAt(root)
  const path = '.yss/home-local.json'
  if ((await git(['rev-parse', '--show-toplevel'])) !== top ||
      await git(['ls-files', '--cached', '-z', '--', path]) ||
      await git(['ls-tree', '-z', 'HEAD', '--', path]) ||
      await git(['check-ignore', '--', path], true) !== path)
    throw new WorkbenchError('CONFLICT', '本机缓存待处理。请核对 .yss/home-local.json 已被 Git 忽略且未跟踪，再继续。', 409)
}

export async function checkoutIdentity(root: string, top=root) {
  const git = gitAt(root)
  if ((await git(['rev-parse', '--show-toplevel'])) !== top)
    throw new WorkbenchError('PROJECT_CHANGED', '需要独立 Git 根目录。', 409)
  const names = (await git(['remote'])).split('\n').filter(Boolean)
  if (!names.length) return { localOnly:true, remoteUrl:'' }
  const remoteName = names.includes('origin') ? 'origin' : names.length === 1 ? names[0] : ''
  if (/^[\w][\w.-]*$/.test(remoteName)) {
    const raw = await git(['remote','get-url',remoteName])
    const address = raw.replace(/^(?:git@)?([\w.-]+):([\w./-]+)$/, 'ssh://$1/$2')
    if (/^(?:https?|ssh|git):\/\//.test(address)) {
      const url = URL.parse(address)
      if (url && !url.search && !url.hash && /^\/[\w./-]+$/.test(url.pathname)) {
        return { remoteName, remoteUrl: url.protocol+'//'+url.host+url.pathname }
      }
    }
  }
  throw new WorkbenchError('CONFLICT', '无法安全核实不含凭据的远端身份，请核对本机绑定。', 409)
}

export async function projectGitFacts(root:string, top=root) {
  const git=gitAt(root)
  const current=await inspectProjectGit(root,true)
  if (current.status!=='ready'||(current.parentRoot??root)!==top||!current.head) throw new Error('unavailable')
  const first=await git(['rev-list','--max-parents=0','--max-count=1','HEAD'])
  const baseline=!!first && !(await git(['ls-tree',first]))
  const dirty=!!await git(['status','--porcelain','--no-renames','--ignore-submodules=all','--untracked-files=normal','--','.'])
  return {repositoryKey:current.repositoryKey,head:current.head.slice(0,10),baseline:baseline?'首次空提交':'已有历史',
    dirty:dirty?'有未提交文件':'工作区干净',remote:(await git(['remote']))?'已配置远端':'无远程'}
}
