import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, sep, isAbsolute, resolve } from 'node:path'
import { inside, isProtectedFileName } from '../../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { isPathInsideSensitiveHomeDir } from '../../../execution-sandbox/index.js'

export function rejectHome(reason: string): never {
  throw new WorkbenchError('CONFLICT', reason, 409)
}

export function directoryPin(path: string) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!stat) return ''
  if (!stat.isDirectory() || realpathSync(path) !== path)
    rejectHome('目标目录必须为真实目录，请检查符号链接或文件冲突。')
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':')
}

export class PathConflict extends WorkbenchError {
  constructor(
    readonly reason: 'PARENT_GIT' | 'SUBMODULE' | 'MISSING_PARENT',
    message: string,
    readonly ancestor?: string,
    readonly marker?: string,
  ) {
    super('CONFLICT', message, 409)
  }
}

export function safeProjectPath(raw: string, dataDir: string, channelGitRoot?: string, allowMissingProduct = false) {
  if (
    !isAbsolute(raw) ||
    raw.split(sep).some((n) => n === '..' || n.toLowerCase() === '.yss' || isProtectedFileName(n)) ||
    /[\r\n\u0000]/.test(raw)
  )
    rejectHome('请选择工程的绝对路径，不能使用受保护目录或上级路径。')
  const path = resolve(raw)
  if (
    path === dirname(path) ||
    path === homedir() ||
    inside(path, dataDir) ||
    inside(dataDir, path) ||
    isPathInsideSensitiveHomeDir(path, homedir())
  )
    rejectHome('不能把受保护目录或工作台数据目录作为工程。')
  if (!directoryPin(dirname(path)) && !(allowMissingProduct && !channelGitRoot && directoryPin(dirname(dirname(path)))))
    throw new PathConflict('MISSING_PARENT', '请选择已存在的父目录。')
  // Do not turn a subdirectory of an unrelated repository into an independent checkout.
  for (let ancestor = dirname(path); ancestor !== dirname(ancestor); ancestor = dirname(ancestor)) {
    const marker = (name: string) => lstatSync(join(ancestor, name), { throwIfNoEntry: false })
    const git = marker('.git')
    const registered = ancestor === dirname(path) && ancestor === channelGitRoot
    const modules = marker('.gitmodules')
    const bare = !git && marker('HEAD') && marker('objects') && marker('refs')
    if ((git && !registered) || modules || bare)
      throw new PathConflict(modules ? 'SUBMODULE' : 'PARENT_GIT',
        '目标位于其他 Git 仓库内，请选择独立检出目录。', ancestor, modules ? '.gitmodules' : git ? '.git' : 'bare')
    // Only a verified, standalone channel project can delimit a nested checkout.
    if (registered && git?.isDirectory()) break
  }
  return path
}

/** Only propose known locations. No directory scan or file creation during form setup. */
export function suggestedHomeParents(dataDir: string) {
  const home = homedir()
  const candidates = [
    join(home, 'Documents', '默认项目'),
    join(home, 'Projects'),
    join(home, 'Documents'),
    home,
  ]
  const parents: string[] = []
  for (const dir of candidates) {
    if (!dir || dir === dirname(dir) || parents.includes(dir)) continue
    try {
      safeProjectPath(join(dir, 'product-spec'), dataDir)
      parents.push(dir)
    } catch {
      /* Missing, protected and nested roots are not suggestions. */
    }
  }
  return parents
}

export function specDirectories(root: string, product = false) {
  return ['docs', 'docs/spec', 'docs/adr', 'prototypes', ...(product ? ['docs/test'] : [])].filter((dir) => !directoryPin(join(root, dir)))
}

export function prepareSpecDirectories(root: string, planned: string[]) {
  const pin = directoryPin(root)
  for (const dir of specDirectories(root, planned.includes('docs/test'))) {
    if (!pin || directoryPin(root) !== pin || !planned.includes(dir) || !directoryPin(dirname(join(root, dir))))
      rejectHome('规格目录已变化，请重新预览。')
    mkdirSync(join(root, dir))
  }
}

export function readReceipt(root: string, name: string) {
  const control = join(root, '.yss')
  if (!directoryPin(control)) return
  const path = join(control, name)
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return
  if (!info.isFile() || info.size > 8 * 1024 * 1024) rejectHome('工程接入收据不可用，请检查 .yss 目录。')
  const data = readFileSync(path)
  try {
    const value = JSON.parse(data.toString('utf8'))
    if (value && typeof value === 'object') return { value, pin: sha256(data) }
  } catch {
    /* A malformed receipt cannot authorize a new installation. */
  }
  rejectHome('无法读取工程收据，请检查 .yss 目录。')
}

const profiles = ['spec', 'backend', 'frontend', 'review', 'test', 'deploy', 'maintain']
export function receipts(root: string) {
  const project = readReceipt(root, 'project.json')
  const scaffold = readReceipt(root, 'scaffold.json')
  const architecture = scaffold?.value.architecture
  const expected = scaffold ? (architecture === 'frontend' ? 'frontend' : 'backend') : undefined
  if (
    (project &&
      (project.value.format !== 'yss.project' ||
        project.value.formatVersion !== 1 ||
        !profiles.includes(project.value.profile) ||
        !project.value.managed ||
        !['skills', 'project'].includes(project.value.installation))) ||
    (scaffold &&
      (scaffold.value.format !== 'yss.scaffold' ||
        scaffold.value.formatVersion !== 1 ||
        !['frontend', 'mvc', 'ddd', 'ddd7'].includes(architecture) ||
        !scaffold.value.files)) ||
    (project && expected && expected !== project.value.profile)
  )
    rejectHome('工程安装或脚手架收据异常，请核对 .yss。')
  return {
    project,
    scaffold,
    profile: (project?.value.profile ?? expected) as string | undefined,
    pin: project && scaffold ? sha256(scaffold.pin + project.pin) : (project?.pin ?? scaffold?.pin ?? ''),
  }
}

export function installedProfile(root: string, role: string) {
  const found = receipts(root)
  if (found.profile && found.profile !== role) rejectHome('工程收据与指定岗位不一致，请核对工程。')
  return found.pin
}

const metadata = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
export function directoryState(root: string, retainedRollback = false) {
  if (!directoryPin(root)) return { directory: 'missing' as const, digest: '', count: 0, hasGit: false }
  const names = readdirSync(root).sort()
  let system = false,
    populated = false,
    hasGit = false
  const items = names.map((name) => {
    const stat = lstatSync(join(root, name), { bigint: true })
    if (name === '.git' && stat.isDirectory()) hasGit = true
    else if (retainedRollback && name === '.yss' && stat.isDirectory()) system = true
    else if (metadata.has(name) && stat.isFile() && stat.nlink === 1n) system = true
    else populated = true
    return [
      name,
      String(stat.ino),
      String(stat.mode),
      ...(stat.isDirectory() ? [] : [String(stat.size), String(stat.mtimeNs)]),
    ]
  })
  const directory = populated ? ('populated' as const) : system ? ('metadata' as const) : ('empty' as const)
  return {
    directory,
    hasGit,
    count: names.length - Number(hasGit),
    digest: sha256(JSON.stringify([lstatSync(root).mode, items])),
  }
}

export interface GeneratedSnapshot {
  rootPath: string
  role: string
  pin: string
  receipt?: string
  bundleDigest: string
  expectedFiles?: Record<string, string>
  count: number
  skillCount?: number
  map?: { path: string; digest: string }
  directories?: string[]
}

// Attaching to user-owned code cannot require an empty working tree. Verify
// only the additions authorized by this preview, without traversing user files.
export function verifyAttachment(row: GeneratedSnapshot) {
  const { project } = receipts(row.rootPath)
  if (!project || project.value.bundleDigest !== row.bundleDigest || project.value.installation !== 'skills')
    rejectHome('接入收据与技能安装预览不一致。')
  for (const [file, hash] of Object.entries(row.expectedFiles ?? {})) {
    if (
      isAbsolute(file) ||
      file.split(/[\\/]/).some((n) => ['', '.', '..', '.git', '.yss'].includes(n)) ||
      project.value.managed[file]?.lastInstalled?.sha256 !== hash
    )
      rejectHome('接入清单与技能收据不符。')
    const path = join(row.rootPath, file)
    const entry = lstatSync(path)
    if (!entry.isFile() || entry.nlink !== 1 || realpathSync(path) !== path || sha256(readFileSync(path)) !== hash)
      rejectHome('接入的技能文件与预览不符。')
  }
}

// Read only regular, single-link outputs. Neither the private transaction journal
// nor local Home state can become part of the shared Git snapshot.
export function generatedSnapshot(row: GeneratedSnapshot) {
  const root = row.rootPath
  const { project, scaffold, pin, profile } = receipts(root)
  if (!pin || row.receipt !== pin || row.role !== profile) rejectHome('工程收据已变化，请重新核对。')
  const expected = new Map<string, string>()
  const dirs = new Set<string>(scaffold?.value.directories ?? [])
  for (const receipt of [scaffold, project]) {
    if (!receipt) continue
    if (receipt.value.bundleDigest !== row.bundleDigest) rejectHome('生成版本与预览不一致。')
    const files = receipt === project ? receipt.value.managed : receipt.value.files
    for (const [file, item] of Object.entries(files) as [
      string,
      { sha256?: string; lastInstalled?: { sha256: string } },
    ][]) {
      const hash = receipt === project ? item.lastInstalled?.sha256 : item.sha256
      if (
        !hash ||
        !/^[a-f0-9]{64}$/.test(hash) ||
        isAbsolute(file) ||
        file.split(/[\\/]/).some((n) => ['', '.', '..', '.git', '.yss'].includes(n)) ||
        (expected.has(file) && expected.get(file) !== hash)
      )
        rejectHome('生成清单包含冲突或异常路径。')
      expected.set(file, hash)
    }
    expected.set('.yss/' + (receipt === project ? 'project' : 'scaffold') + '.json', receipt.pin)
  }
  if (row.expectedFiles) {
    if (
      expected.size !== Object.keys(row.expectedFiles).length + Number(!!project) + Number(!!scaffold) ||
      Object.entries(row.expectedFiles).some(([file, hash]) => expected.get(file) !== hash)
    )
      rejectHome('生成文件与 CLI 预览摘要不一致。')
  } else if (expected.size !== row.count + (row.skillCount ?? 0)) rejectHome('生成文件数与预览不一致。')
  if (row.map) expected.set(row.map.path, row.map.digest)
  for (const d of row.directories ?? []) dirs.add(d)
  for (const file of expected.keys()) {
    for (let d = dirname(file); d !== '.' && d !== dirname(d); d = dirname(d)) dirs.add(d.split(sep).join('/'))
  }
  const valid = () => {
    if (!row.pin || directoryPin(root) !== row.pin) return false
    let checked = 0
    const walk = (relative: string): boolean => {
      for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
        const file = relative + entry.name
        if (entry.isDirectory() && ['.git', '.yss/transactions'].includes(file)) continue
        if (entry.isDirectory()) {
          if (!dirs.has(file) || !walk(file + '/')) return false
        } else {
          const path = join(root, file)
          if (!entry.isFile() || lstatSync(path).nlink !== 1) return false
          if (metadata.has(file) || ['.yss/lock', '.yss/home-local.json'].includes(file)) continue
          if (!expected.has(file) || expected.get(file) !== sha256(readFileSync(path))) return false
          checked++
        }
      }
      return true
    }
    return walk('') && expected.size === checked
  }
  if (!valid()) rejectHome('目录内容与生成清单不符，已保留文件，请核对后重试。')
  return { expected, valid }
}
