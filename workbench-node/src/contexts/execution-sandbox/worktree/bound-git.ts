import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { normalizeRelativePath, projectFile, readLocal } from '../../../kernel/paths.js'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { probeGitBaseline } from './delivery-worktree.js'

type Write = { path: string; before: string | null; after: string }
function stop(reason: string): never {
  throw new WorkbenchError('CONFLICT', reason, 409)
}
function safe(path: string) {
  try {
    return (
      normalizeRelativePath(path) === path &&
      !/[:\x00-\x1f\x7f\ufffd]/.test(path) &&
      scanManagedContent('path', path).clean
    )
  } catch {
    return false
  }
}
function checked(text: string) {
  if (!scanManagedContent('git', text).clean) stop('Git 内容包含敏感信息，已停止。')
  return text
}
const split = (text: string) => text.split('\0').filter(Boolean)

// No shell, user-supplied flags, network transport or repository-provided executables.
export async function boundGit(root: string, head: string, digest: string, allowed: (path: string) => boolean) {
  const { gitRoot, prefix, baseline } = await probeGitBaseline(root)
  if (baseline.head !== head || baseline.indexDigest !== digest) stop('工程基线已变化，请核对检出。')
  const pathInGit = (path: string) => (prefix ? prefix + '/' + path : path)
  const visible = (path: string) => safe(path) && allowed(path)
  const env = {
    HOME: process.env.HOME,
    PATH: '/usr/bin:/bin',
    LANG: 'C',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_ALLOW_PROTOCOL: '',
  }
  const flags = ['-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', '-c', 'core.untrackedCache=false']
  const run = (args: string[], index?: string, input?: Buffer | string) => {
    try {
      return execFileSync('/usr/bin/git', [...flags, ...args], {
        cwd: gitRoot,
        timeout: 8000,
        maxBuffer: 16 * 1024 * 1024,
        env: index ? { ...env, GIT_INDEX_FILE: index } : env,
        input,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch {
      return stop('Git 核验或执行失败（' + args[0] + '）。请检查仓库状态、提交身份及内容大小。')
    }
  }
  const git = (...args: string[]) => run(args).toString('utf8')
  const config = split(git('config', '--null', '--list')).map((line) => line.split('\n', 2))
  for (const [key] of config) {
    if (/^filter\..+\.(clean|process|required)$/i.test(key!))
      flags.push('-c', key + (key!.endsWith('.required') ? '=false' : '='))
  }
  const configDigest = () => sha256(run(['config', '--null', '--list']))
  const expectedConfig = configDigest()
  if (baseline.branch) checked(baseline.branch)
  const stages = (index?: string) => run(['ls-files', '--stage', '-z'], index)
  const status = () => {
    const rows = split(
      git(
        'status',
        '--porcelain=v1',
        '--no-renames',
        '-z',
        '--untracked-files=all',
        '--ignore-submodules=all',
        '--',
        prefix || '.',
      ),
    )
    return rows.flatMap((row) => {
      const path = row.slice(3 + (prefix ? prefix.length + 1 : 0))
      return visible(path) ? [{ path, state: row.slice(0, 2) }] : []
    })
  }
  const diff = (path: string, staged: boolean) => {
    if (!visible(path)) stop('差异目标不在当前工程可读范围。')
    const full = pathInGit(path)
    if (!staged && existsSync(join(root, path))) {
      const info = lstatSync(projectFile(root, path))
      if (!info.isFile() || info.nlink !== 1) stop('仅提供普通文件差异。')
    }
    const names = split(
      git(
        'diff',
        '--name-only',
        '-z',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--ignore-submodules=all',
        ...(staged ? ['--cached'] : []),
        '--',
        full,
      ),
    )
    if (names.some((item) => item !== full)) stop('只允许读取指定普通文件的差异。')
    if (!names.length) {
      if (staged || git('ls-files', '--others', '--exclude-standard', '-z', '--', full) !== full + '\0') return ''
      const bytes = readLocal(projectFile(root, path), 20 * 1024 * 1024)
      if (bytes.includes(0)) stop('不提供二进制文件差异。')
      const lines = new TextDecoder('utf8', { fatal: true }).decode(bytes).split('\n')
      if (lines.at(-1) === '') lines.pop()
      return checked(['--- /dev/null', '+++ b/' + full, ...lines.map((line) => '+' + line)].join('\n'))
    }
    const text = git(
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--no-color',
      '--ignore-submodules=all',
      ...(staged ? ['--cached'] : []),
      '--',
      pathInGit(path),
    )
    if (
      text.includes('Subproject commit ') ||
      /(?:^|\n)(?:old mode|new mode|new file mode|deleted file mode) 120000|^index [0-9a-f.]+ 120000$/m.test(text)
    )
      stop('不提供子模块或符号链接差异。')
    return checked(text)
  }
  function writable() {
    if (
      !baseline.branch ||
      git('symbolic-ref', 'HEAD').trim() !== 'refs/heads/' + baseline.branch ||
      git('rev-parse', 'HEAD').trim() !== head ||
      sha256(stages()) !== digest
    )
      stop('分支、HEAD 或暂存区已变化，停止提交。')
    if (
      [
        'MERGE_HEAD',
        'CHERRY_PICK_HEAD',
        'REVERT_HEAD',
        'rebase-apply',
        'rebase-merge',
        'sequencer',
        'BISECT_LOG',
      ].some((name) => existsSync(join(baseline.gitDir, name))) ||
      git('ls-files', '-u')
    )
      stop('仓库正在合并、变基或处理冲突。')
    const hooks = resolve(gitRoot, git('rev-parse', '--git-path', 'hooks').trim())
    if (
      [
        'pre-commit',
        'prepare-commit-msg',
        'commit-msg',
        'post-commit',
        'reference-transaction',
        'post-index-change',
      ].some((name) => {
        const file = join(hooks, name)
        return existsSync(file) && (statSync(file).mode & 0o111) !== 0
      })
    )
      stop('仓库启用了提交钩子，当前受控环境无法执行，请保留改动并在本地完成提交。')
    if (configDigest() !== expectedConfig) stop('确认期间 Git 配置已变化，停止提交。')
    if (config.some(([key, v]) => key === 'commit.gpgsign' && !/^(?:false|off|no|0)$/i.test(v ?? '')))
      stop('仓库要求签名，当前受控环境无法完成签名。')
  }
  function prepare(writes: Write[], message: string) {
    writable()
    checked(message)
    if (!writes.length || writes.length > 160) stop('提交文件为空或超过 160 个。')
    const files = writes.map(({ path }) => {
      if (!visible(path)) stop('存在越界或受保护的文件。')
      return pathInGit(path)
    })
    if (
      git(
        'diff',
        '--cached',
        '--name-only',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        head,
        '--',
        ...files,
      )
    )
      stop('目标文件已有暂存内容，保留原状并暂停整次提交。')
    if (git('ls-files', '--others', '--ignored', '--exclude-standard', '--', ...files))
      stop('不能提交被忽略的文件。')
    const dir = mkdtempSync(join(tmpdir(), 'yss-local-commit-'))
    const index = join(dir, 'candidate')
    const cleanup = () => rmSync(dir, { recursive: true, force: true })
    try {
      run(['read-tree', head], index)
      const mixed: string[] = []
      const entries = writes
        .map(({ path, before, after }, i) => {
          const full = files[i]!
          const location = projectFile(root, path)
          const bytes = readLocal(location, 20 * 1024 * 1024)
          if (sha256(bytes) !== after) stop('写入后文件发生变化，未提交 · ' + path)
          if (!scanManagedContent(path, bytes).clean) stop('文件含敏感内容，未提交。')
          const entry = git('ls-tree', '-z', head, '--', full)
          if (entry && (!/^100(644|755) blob /.test(entry) || entry.split('\t')[1] !== full + '\0'))
            stop('目标不是普通工程文件。')
          const attrs = split(git('check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', full))
          if (attrs.some((value, j) => j % 3 === 2 && !['unspecified', 'unset'].includes(value)))
            stop('目标依赖特殊 Git 转换，已停止提交。')
          const original = entry ? run(['cat-file', 'blob', entry.split(' ')[2]!.split('\t')[0]!]) : null
          const mode = lstatSync(location).mode & 0o111 ? '100755' : '100644'
          if ((original ? sha256(original) : null) !== before || (entry && !entry.startsWith(mode)))
            mixed.push(path)
          const oid = run(['hash-object', '-w', '--stdin', '--path=' + full], undefined, bytes)
            .toString()
            .trim()
          return mode + ' ' + oid + '\t' + full + '\0'
        })
        .join('')
      const applyEntries = (target: string) => run(['update-index', '-z', '--index-info'], target, entries)
      applyEntries(index)
      const tree = run(['write-tree'], index).toString().trim()
      const changes = split(git('diff-tree', '--name-only', '--no-renames', '-z', '-r', head, tree))
      if (!changes.length) stop('没有实际差异，未创建空提交。')
      if (changes.some((path) => !files.includes(path))) stop('候选树包含未授权文件。')
      const paths = writes.filter((_, i) => changes.includes(files[i]!)).map((w) => w.path)
      const patch = checked(
        git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', head, tree),
      )
      const publish = (beforePublish: (sha: string, nextDigest: string) => void) => {
        const realIndex = join(baseline.gitDir, 'index')
        const lock = realIndex + '.lock'
        const next = join(dir, 'next')
        writeFileSync(lock, '', { flag: 'wx', mode: 0o600 })
        let locked = true
        try {
          writable()
          for (const w of writes) {
            const file = projectFile(root, w.path)
            const mode = lstatSync(file).mode & 0o111 ? '100755' : '100644'
            if (
              sha256(readLocal(file, 20 * 1024 * 1024)) !== w.after ||
              !run(['ls-files', '--stage', '-z', '--', pathInGit(w.path)], index)
                .toString()
                .startsWith(mode)
            )
              stop('确认后目标内容或权限发生变化。')
          }
          writeFileSync(next, readLocal(realIndex, 64 * 1024 * 1024))
          applyEntries(next)
          const nextDigest = sha256(stages(next))
          writeFileSync(lock, readLocal(next, 64 * 1024 * 1024))
          const sha = run(['commit-tree', tree, '-p', head, '-F', '-'], index, message + '\n')
            .toString()
            .trim()
          if (git('show', '-s', '--no-show-signature', '--format=%P %T', sha).trim() !== head + ' ' + tree)
            stop('提交父节点或文件树校验失败。')
          beforePublish(sha, nextDigest)
          run(['update-ref', '-m', 'YSS local commit', 'refs/heads/' + baseline.branch, sha, head])
          renameSync(lock, realIndex)
          locked = false
          return { sha, nextDigest }
        } finally {
          if (locked) unlinkSync(lock)
        }
      }
      return { paths, mixed, patch, publish, cleanup }
    } catch (error) {
      cleanup()
      throw error
    }
  }
  return { status, diff, prepare, branch: baseline.branch, head }
}
