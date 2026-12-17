import { execFile } from 'node:child_process'
import { accessSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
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

function gitAt(root: string, pinned = false) {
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
        env: { ...locations, HOME: homedir(), PATH: '/usr/bin:/bin', LANG: 'C', GIT_TERMINAL_PROMPT: '0',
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

function checkGitFiles(dir: string, branch: string) {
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
    'BISECT_LOG', 'index.lock', 'HEAD.lock', 'objects/info/alternates', 'commondir', 'worktrees', 'shallow'].some(n => stat(join(dir, n)))) return false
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

export function inspectProjectGit(root: string) {
  return probeProject(root)
}

async function probeProject(root: string, pendingCommit?: string): Promise<Probe> {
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
  if (top) {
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
      return result('ready', '工程已就绪', { repositoryKey, repositoryPath, worktreeKey, worktreePath: dir, head })
    }
    branch = await git(['symbolic-ref', '-q', 'HEAD'], true)
    if (!branch.startsWith('refs/heads/') || dir !== join(top, '.git') || common !== dir || !checkGitFiles(dir, branch) ||
        stat(join(dir, 'logs/HEAD')) ||
        await git(['rev-parse', '--verify', '--quiet', 'HEAD'], true) || await git(['for-each-ref', '--count=1']) ||
        await git(['remote']) || (top === root ? index : await git(['ls-files', '--stage', '-z', '--', '.']))) {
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
  if (root === homedir() || root === dirname(root) || root.split(sep).some(isProtectedFileName) ||
      isPathInsideSensitiveHomeDir(root, homedir())) return manual('受保护目录不能自动初始化。')
  if (!empty(root, top === root)) return manual('目录已有文件，请先在本地完成工程接入和首次提交。')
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
  if (parentRoot) return result('needs_independent_repo', '父仓库尚无提交。新建独立仓库后，父仓库可能识别到嵌套仓库。', { branch: 'refs/heads/main' })
  return result('needs_init', '目录为空，将初始化本地 Git 并建立首次空提交，不生成业务文件。', { branch })
}

interface InitializationAccess {
  claim: (key: string) => void
  guard: () => void
  authorize: () => Promise<void>
}

export async function initializeProjectGit(root: string, expected: Probe, { claim, guard, authorize }: InitializationAccess) {
  const changed = () => new WorkbenchError('PROJECT_CHANGED', '工程状态已变化，请重新检查。', 409)
  const git = gitAt(root, true)
  const dir = join(root, '.git')
  await authorize()
  let probe = await inspectProjectGit(root)
  if (!probe.canInitialize || probe.digest !== expected.digest) throw changed()
  guard()
  if (probe.status !== 'needs_initial_commit') {
    if (key(root, 'dir') !== expected.directoryKey || !empty(root, false) ||
        nearestMarker(root) !== (expected.parentRoot ?? '')) throw changed()
    // Exclusive creation prevents git init from reinitializing an existing or substituted .git.
    mkdirSync(dir, { mode: 0o700 })
    const created = key(dir, 'git')
    claim(created)
    await git(['init', '--template=', '--initial-branch=main', '--quiet'])
    probe = await inspectProjectGit(root)
    if (!probe.canInitialize) throw new WorkbenchError('PROJECT_GIT', probe.reason, 409)
    if (probe.repositoryKey !== created || probe.branch !== 'refs/heads/main') throw changed()
  }
  if (probe.status !== 'needs_initial_commit' || !probe.branch) throw changed()
  const branch = probe.branch
  const check = () => {
    guard()
    if (key(root, 'dir') !== expected.directoryKey || key(dir, 'git') !== probe.repositoryKey ||
        !empty(root, true) || !checkGitFiles(dir, branch)) throw changed()
  }
  check()
  // Never read the user's index to form a commit. Atomically create only a previously absent ref.
  const tree = await git(['mktree'], false, '')
  // The local session or team grant may have been revoked while preparing the repository.
  await authorize()
  check()
  const commit = await git(['commit-tree', tree, '-m', 'chore: initialize repository'])
  if (await git(['show', '-s', '--no-show-signature', '--format=%T:%P', commit]) !== tree + ':') throw changed()
  if ((await probeProject(root, commit)).digest !== probe.digest) throw changed()
  check()
  await git(['update-ref', '--no-deref', probe.branch, commit, '0'.repeat(commit.length)])
  check()
  const after = await inspectProjectGit(root)
  if (after.status !== 'ready' || after.head !== commit || after.parentRoot || after.repositoryKey !== probe.repositoryKey ||
      await git(['symbolic-ref', '-q', 'HEAD']) !== branch || await git(['ls-files', '--stage', '-z'])) throw changed()
  return after
}
