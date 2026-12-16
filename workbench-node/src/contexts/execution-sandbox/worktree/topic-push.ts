import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { blob, conflict, hash, indexEntry, merge, type GitRun } from './topic-merge.js'

type Source = { sha: string; parent: string; files: string[]; pairs: Record<string, string> }
type Published = { target: string; branch: string; sha: string; base: string; keys: string[]; files: string[] }
type Controls = {
  run: GitRun
  gitRoot: string
  visible: (path: string) => boolean
  pathInGit: (path: string) => string
  env: NodeJS.ProcessEnv
  flags: string[]
  checked: (text: string) => string
  writable: () => void
}
const oid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/
export function topicPush({ run, gitRoot, visible, pathInGit, env, flags, checked, writable }: Controls) {
  return async function preparePush(
    topic: string,
    sources: Source[],
    prior: Published | undefined,
    pending: Published | undefined,
    signal: AbortSignal,
  ) {
    writable()
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(topic)) conflict('话题标识不合法。')
    const branch = 'codex/topic-' + topic
    const ref = 'refs/heads/' + branch
    const git = (...args: string[]) => run(args).toString().trim()
    const local = git('symbolic-ref', '--short', 'HEAD')
    const config = run(['config', '--null', '--list'])
      .toString()
      .split('\0')
      .map((line) => line.split('\n', 2))
    const get = (key: string) => config.filter(([k]) => k === key).at(-1)?.[1]
    const remote = get('branch.' + local + '.remote') ?? 'origin'
    const targetRef = get('branch.' + local + '.merge') ?? 'refs/heads/' + local
    if (
      !/^[\w][\w.-]*$/.test(remote) ||
      !targetRef.startsWith('refs/heads/') ||
      targetRef === ref ||
      get('remote.' + remote + '.mirror') ||
      get('remote.' + remote + '.receivepack') ||
      get('remote.' + remote + '.uploadpack')
    )
      conflict('请配置普通 Git 上游分支和非镜像远端。')
    git('check-ref-format', targetRef)
    const url = git('remote', 'get-url', '--push', '--all', remote)
    if (
      !url ||
      /[\s\x00-\x1f]/.test(url) ||
      git('remote', 'get-url', '--all', remote) !== url ||
      !/^(?:https?:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:|\/|file:\/\/\/)/.test(url)
    )
      conflict('远端必须具有唯一且一致的拉取与推送地址。')
    const hook = resolve(gitRoot, git('rev-parse', '--git-path', 'hooks/pre-push'))
    if (existsSync(hook) && statSync(hook).mode & 0o111) conflict('仓库要求运行 pre-push 钩子，保留本地提交。')
    const target = sha256(JSON.stringify([url, targetRef]))
    if ([prior, pending].some((p) => p && (p.target !== target || p.branch !== branch)))
      conflict('话题绑定的远端或目标分支已变化。')
    // No model supplied remote, options or refspec. Never return raw stderr (URLs can contain tokens).
    const transport = async (...args: string[]) => {
      try {
        const result = await promisify(execFile)(
          '/usr/bin/git',
          [
            ...flags,
            '-c',
            'push.followTags=false',
            '-c',
            'fetch.writeCommitGraph=false',
            '-c',
            'core.fsmonitor=false',
            ...args,
          ],
          {
            cwd: gitRoot,
            timeout: 60000,
            signal,
            maxBuffer: 1024 * 1024,
            env: { ...env, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK, GIT_ALLOW_PROTOCOL: 'file:https:http:ssh' },
          },
        )
        return result.stdout
      } catch {
        return conflict('Git ' + args[0] + ' 失败，请检查网络、远端权限和分支限制。本地提交已保留。')
      }
    }
    const heads = async () =>
      new Map(
        (await transport('ls-remote', '--heads', remote, targetRef, ref))
          .trim()
          .split('\n')
          .map((line) => {
            const [sha, name] = line.split('\t')
            return [name, sha] as const
          }),
      )
    const initial = await heads()
    const upstream = initial.get(targetRef)
    const previous = initial.get(ref)
    if (!upstream || !oid.test(upstream)) conflict('找不到远端上游分支。')
    if (pending && previous === pending.sha) return { recovered: pending }
    if (prior && previous === prior.sha && !sources.length)
      return { recovered: { ...prior, keys: [], files: [], skipped: [], alreadyPushed: true } }
    if (previous !== prior?.sha) conflict('远端话题分支与已核验记录不一致，未覆盖远端。')
    const base = previous ?? upstream
    await transport(
      'fetch',
      '--no-tags',
      '--no-write-fetch-head',
      '--no-recurse-submodules',
      '--no-auto-maintenance',
      '--refmap=',
      remote,
      previous ? ref : targetRef,
    )
    git('cat-file', '-e', base + '^{commit}')
    const dir = mkdtempSync(join(tmpdir(), 'yss-topic-'))
    const index = join(dir, 'index')
    try {
      let tip = base
      const keys: string[] = [],
        files = new Set<string>(),
        skipped: { path: string; reason: string }[] = []
      const blocked = new Set<string>()
      for (const source of sources) {
        if (
          !oid.test(source.sha) ||
          !oid.test(source.parent) ||
          git('show', '-s', '--no-show-signature', '--format=%P', source.sha) !== source.parent
        )
          conflict('本地提交父节点与话题回执不一致。')
        run(['merge-base', '--is-ancestor', source.sha, 'HEAD'])
        run(['read-tree', tip], index)
        const entries: string[] = [],
          changed: string[] = []
        const candidates = new Map<string, string | null>()
        for (const path of source.files) {
          try {
            const pair = source.pairs[path]
            if (pair && !source.files.includes(pair)) conflict('重命名需同时推送原路径与新路径。')
            if (!visible(path) || blocked.has(path)) conflict('文件已超出范围或有尚未解决的前序冲突。')
            const full = pathInGit(path)
            const before = blob(run, source.parent, full),
              after = blob(run, source.sha, full),
              current = blob(run, tip, full)
            if (hash(before.data) === hash(after.data)) conflict('提交不包含该文件的差异。')
            const data = merge(run, dir, current.data, before.data, after.data)
            candidates.set(
              path,
              hash(data) === hash(current.data)
                ? null
                : indexEntry(run, full, current.data ? current.mode : after.mode, data, tip.length),
            )
          } catch (err) {
            if (!blocked.has(path))
              skipped.push({ path, reason: err instanceof WorkbenchError ? err.message : '无法重放。' })
            blocked.add(path)
          }
        }
        for (const [path, entry] of candidates) {
          if (source.pairs[path] && !candidates.has(source.pairs[path]!)) {
            skipped.push({ path, reason: '重命名另一端存在冲突。' })
            blocked.add(path)
            continue
          }
          if (entry) {
            entries.push(entry)
            changed.push(pathInGit(path))
            files.add(path)
          }
          keys.push(source.sha + ':' + path)
        }
        if (!entries.length) continue
        run(['update-index', '-z', '--index-info'], index, entries.join(''))
        const tree = run(['write-tree'], index).toString().trim()
        const names = run(['diff-tree', '--name-only', '--no-renames', '-z', '-r', tip, tree])
          .toString()
          .split('\0')
          .filter(Boolean)
        if (names.length !== changed.length || names.some((n) => !changed.includes(n)))
          conflict('远端候选树校验失败。')
        const sha = run(['commit-tree', tree, '-p', tip, '-F', '-'], index, 'YSS topic ' + topic + '\n')
          .toString()
          .trim()
        if (git('show', '-s', '--no-show-signature', '--format=%P %T', sha) !== tip + ' ' + tree)
          conflict('候选提交历史校验失败。')
        tip = sha
      }
      if (!keys.length)
        conflict(skipped.map((s) => s.path + ' · ' + s.reason).join('\n') || '没有可推送的话题提交。')
      const receipt = { target, remote, branch, base, sha: tip, files: [...files], keys, skipped }
      const patch = checked(git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', base, tip))
      const publish = async (authorize: () => Promise<void>) => {
        const live = await heads()
        if (live.get(ref) !== previous || (!previous && live.get(targetRef) !== upstream))
          conflict('远端已更新，请重新推送。')
        await authorize()
        writable()
        signal.throwIfAborted()
        await transport('push', '--no-follow-tags', '--recurse-submodules=no', remote, tip + ':' + ref)
        if ((await heads()).get(ref) !== tip) conflict('远端 SHA 尚未核实，请稍后重试。')
        return receipt
      }
      return { receipt, patch, publish }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
