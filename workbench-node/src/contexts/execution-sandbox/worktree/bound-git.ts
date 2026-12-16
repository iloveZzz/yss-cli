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

import { blob, hash, indexEntry, isolate, type TopicWrite } from './topic-merge.js'
import { topicPush } from './topic-push.js'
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
  function disk(path: string) {
    const stat = lstatSync(join(root, path), { throwIfNoEntry: false })
    if (!stat) return null
    if (!stat.isFile() || stat.nlink !== 1) stop('文件类型或链接不允许提交。')
    return readLocal(projectFile(root, path), 16 * 1024 * 1024)
  }
  function prepare(writes: TopicWrite[], message: string) {
    writable()
    checked(message)
    const dir = mkdtempSync(join(tmpdir(), 'yss-local-commit-'))
    const index = join(dir, 'candidate')
    const cleanup = () => rmSync(dir, { recursive: true, force: true })
    try {
      run(['read-tree', head], index)
      const mixed: string[] = [],
        covered: string[] = []
      const consumed: string[] = []
      const skipped: { path: string; reason: string }[] = []
      const entries = new Map<string, { candidate: string; staged: string; snapshot: string | null }>()
      for (const write of writes) {
        const { path } = write
        try {
          if (!visible(path)) stop('文件受保护或已超出工程范围。')
          const full = pathInGit(path)
          if (git('ls-files', '--others', '--ignored', '--exclude-standard', '--', full))
            stop('文件已被 Git 忽略。')
          const attrs = split(git('check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', full))
          if (attrs.some((v, j) => j % 3 === 2 && !['unspecified', 'unset'].includes(v)))
            stop('文件需要特殊 Git 转换。')
          const original = blob(run, head, full),
            staged = blob(run, null, full)
          const data = disk(path)
          if (write.pair && !writes.some((w) => w.path === write.pair && w.pair === write.path))
            stop('重命名须同时核对原路径与新路径。')
          const result = isolate(run, dir, write, original.data, staged.data, data)
          if (result.unresolved)
            skipped.push({ path, reason: '只处理以最新 HEAD 为起点的修改，更早的写入存在证据间断。' })
          if (hash(result.candidate) === hash(original.data)) {
            consumed.push(...result.consumed)
            covered.push(path)
            continue
          }
          if (result.candidate && !scanManagedContent(path, result.candidate).clean) stop('文件含敏感内容。')
          if (hash(data) !== hash(result.candidate) || hash(original.data) !== hash(staged.data)) mixed.push(path)
          entries.set(path, {
            candidate: indexEntry(run, full, original.mode, result.candidate, head.length),
            staged: indexEntry(run, full, staged.mode, result.index, head.length),
            snapshot: hash(data),
          })
          consumed.push(...result.consumed)
        } catch (e) {
          skipped.push({ path, reason: e instanceof WorkbenchError ? e.message : '文件不可读或已变化。' })
        }
      }
      for (const write of writes) {
        if (write.pair && skipped.some((s) => s.path === write.pair) && entries.delete(write.path))
          skipped.push({ path: write.path, reason: '重命名另一端不可提交。' })
      }
      const paths = [...entries.keys()]
      const applyEntries = (target: string, key: 'candidate' | 'staged') => {
        if (paths.length)
          run(['update-index', '-z', '--index-info'], target, [...entries.values()].map((v) => v[key]).join(''))
      }
      applyEntries(index, 'candidate')
      const tree = run(['write-tree'], index).toString().trim()
      const changes = split(git('diff-tree', '--name-only', '--no-renames', '-z', '-r', head, tree))
      const files = paths.map(pathInGit)
      if (changes.length !== files.length || changes.some((path) => !files.includes(path)))
        stop('候选文件树与授权范围不符。')
      const excluded = status().filter(
        (s) => !writes.some((w) => w.path === s.path) || mixed.includes(s.path),
      ).length
      const patch = checked(git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', head, tree))
      const publish = (beforePublish: (sha: string, nextDigest: string) => void) => {
        const realIndex = join(baseline.gitDir, 'index')
        const lock = realIndex + '.lock'
        const next = join(dir, 'next')
        writeFileSync(lock, '', { flag: 'wx', mode: 0o600 })
        let locked = true
        try {
          writable()
          for (const [path, item] of entries) {
            if (hash(disk(path)) !== item.snapshot) stop('确认后目标内容发生变化。')
          }
          writeFileSync(next, readLocal(realIndex, 64 * 1024 * 1024))
          applyEntries(next, 'staged')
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
      const applied = new Set(
        writes
          .filter((w) => entries.has(w.path) || covered.includes(w.path))
          .flatMap((w) => w.edits.map((e) => e.id)),
      )
      return {
        paths,
        consumed: consumed.filter((id) => applied.has(id)),
        covered,
        skipped,
        excluded,
        mixed,
        patch,
        publish,
        cleanup,
      }
    } catch (error) {
      cleanup()
      throw error
    }
  }
  const push = topicPush({ run, gitRoot, visible, pathInGit, env, flags, checked, writable })
  return { status, diff, prepare, push, branch: baseline.branch, head }
}
