import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { isProtectedFileName } from '../../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { InitializationChoice, InitializationInput, InitializationRow } from '../../../../protocol/contracts/bot-initialization.js'
import { checkChannelChild } from '../../../execution-sandbox/index.js'
import { directoryPin, directoryState, receipts, rejectHome, safeProjectPath, specDirectories } from './channel-home-files.js'
import { changes, generationRequest, type Services } from './project-operations.js'

export type Target = InitializationRow & {
  before?: string
  receipt?: string
  bundle?: string
  previewId?: string
  pin?: string
}

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
export function problem(error: unknown) {
  if (!(error instanceof WorkbenchError)) return '文件或工程信息无法核实，请检查目录和本机 CLI。'
  const file = error.context?.path
  return file && !file.startsWith('/') && !file.split('/').some(isProtectedFileName)
    ? error.message + ' · ' + file.slice(0, 160) : error.message
}

export function checkPath(root: string, directory: string, dataDir: string) {
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,79}$/u.test(directory) || directory.endsWith('.'))
    rejectHome('请选择当前工程下的单层目录，不能包含路径分隔符或上级路径。')
  const path = safeProjectPath(join(root, directory), dataDir, root)
  directoryPin(path)
  if (stat(join(path, '.git')) || stat(join(path, '.gitmodules')) ||
      stat(join(path, 'HEAD')) && stat(join(path, 'objects')) && stat(join(path, 'refs')))
    rejectHome('目标有独立 Git 标记或子模块，请更换目录。')
  for (const child of ['docs', 'docs/spec', 'prototypes', '.agents', '.agents/skills']) {
    const folder = join(path, child)
    if (stat(folder)?.isSymbolicLink() || stat(folder)?.isDirectory() && stat(join(folder, '.git')))
      rejectHome('目标含独立仓库或链接，请核对 ' + child + '。')
  }
  return path
}

// The receipt alone does not establish that the scaffold still exists. Read
// tracked outputs only, never untracked application files or user documents.
function verifyScaffold(path: string, row: Target, scaffold: NonNullable<ReturnType<typeof receipts>['scaffold']>) {
  const { architecture, input, files } = scaffold.value
  const web = row.role === 'frontend'
  if (input?.projectName !== basename(path) || (web ? architecture !== 'frontend' : !['ddd7', 'ddd', 'mvc'].includes(architecture)))
    rejectHome('脚手架类型或工程名称不匹配，请更换目录。')
  const manifest = web ? 'package.json' : 'pom.xml'
  const sources = Object.keys(files).filter(file => web ? /^src\/.*\.vue$/.test(file) : /(?:^|\/)src\/main\/java\/.*\.java$/.test(file))
  if (!sources.length || !files[manifest]) rejectHome('生成记录缺少工程描述或源码。')
  for (const file of [manifest, ...sources]) {
    if (file.includes('\\') || file.split('/').some(part => ['', '.', '..', '.git', '.yss'].includes(part)))
      rejectHome('生成记录含异常路径。')
    const full = join(path, file)
    const info = stat(full)
    if (!info?.isFile() || info.nlink !== 1 || !info.size || realpathSync(full) !== full ||
        info.size !== files[file]?.size || sha256(readFileSync(full)) !== files[file]?.sha256)
      rejectHome('生成文件缺失或已修改，保留现状，请核对 ' + file)
  }
  return (web ? 'Vue 3' : architecture.toUpperCase() + ' · ' + input.basePackage + ' · ' + input.groupId) +
    ' · 已核验 ' + manifest + ' 和 ' + sources.length + ' 个源码文件'
}

const verified = z.object({ doctor: z.object({
  differences: z.array(z.unknown()).max(0), transactions: z.object({ pending: z.array(z.unknown()).max(0) }),
}) })

export async function verifyTarget(path: string, row: Target, services: Services, signal: AbortSignal) {
  const { project, scaffold, profile, pin } = receipts(path)
  if (!pin || profile !== row.role || row.receipt && row.receipt !== pin ||
      row.bundle && (row.role === 'spec' ? project : scaffold)?.value.bundleDigest !== row.bundle)
    rejectHome('实际收据与预览不一致，请核对工程类型和安装版本。')
  if (project || directoryPin(join(path, '.yss', 'transactions'))) {
    if (!verified.safeParse(await services.engineering.inspect(path, signal)).success)
      rejectHome('发现受管资料差异、未完成事务或无法核验安装，请先检查工程。')
    if (receipts(path).pin !== pin) rejectHome('核验期间安装记录已变化。')
  }
  if (row.role === 'spec') {
    const managed = Object.keys(project?.value.managed ?? {})
    const skills = managed.filter(file => /^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(file))
    if (project?.value.installation !== 'project' || !skills.length || !managed.includes('yss-project.yaml'))
      rejectHome('需要完整 Spec 项目资料与技能，不能自动升级现有安装。')
    row.detail = '已核验 Spec 项目资料与 ' + skills.length + ' 项技能'
  } else {
    if (!scaffold) rejectHome('仅有安装记录，缺少应用脚手架。')
    if (row.operation === 'scaffoldDdd7' && scaffold.value.architecture !== 'ddd7' ||
        row.operation === 'scaffoldDdd' && scaffold.value.architecture !== 'ddd' ||
        row.operation === 'scaffoldMvc' && scaffold.value.architecture !== 'mvc') rejectHome('后端分层方式与预览不一致。')
    row.detail = verifyScaffold(path, row, scaffold)
  }
  row.receipt = pin
}

export function snapshot(path: string, spec: boolean) {
  const state = directoryState(path)
  return sha256(JSON.stringify([directoryPin(path), state.digest, receipts(path).pin,
    ...(spec ? ['docs', 'docs/spec', 'prototypes'].map(name => directoryPin(join(path, name))) : [])]))
}

export async function planTarget(root: string, dataDir: string, choice: InitializationChoice,
  input: InitializationInput, services: Services, signal: AbortSignal) {
  const row: Target = { ...choice, operation: 'reuse', count: 0, directories: [] }
  const spec = row.role === 'spec'
  try {
    const path = checkPath(root, row.directory, dataDir)
    await checkChannelChild(path)
    const state = directoryState(path)
    row.pin = directoryPin(path)
    row.before = snapshot(path, spec)
    row.existing = state.count
    const installed = receipts(path).pin
    if (spec) {
      row.directories = specDirectories(path)
      if (state.count && !installed)
        row.retained = readdirSync(path).filter(name => !name.startsWith('.') && !isProtectedFileName(name)).slice(0, 12)
    }
    if (installed) {
      await verifyTarget(path, row, services, signal)
      if (row.directories.length) row.operation = 'directories'
      else {
        row.done = true
        if (spec) row.detail += ' · docs/spec/、prototypes/ 已核验'
      }
    } else {
      if (directoryPin(join(path, '.yss'))) rejectHome('存在未核实的 .yss 目录，请先检查收据及未完成事务。')
      if (!spec && state.directory === 'populated') rejectHome('非空应用目录缺少匹配的脚手架，请核对或换用空目录。')
      if (choice.role === 'backend' && (!input.basePackage || !input.groupId))
        rejectHome('请补充 Java 包名与 Group ID。')
      const request = await generationRequest({ ...input, name: basename(root), frontendVue: true, targets: [],
        setupSessionId: '', scenarioId: '' }, { ...choice, root: path, kind: 'new', entryId: choice.role },
        path, services.engineering, signal)
      const preview = await services.engineering.preview(request, signal, services.active)
      const { count, paths } = changes(preview, path)
      row.operation = request.operation
      row.previewId = preview.id
      row.bundle = preview.bundleDigest
      row.count = count
      if (spec) {
        const report = preview.report
        if (report.profile !== 'spec' || report.installation !== 'project' || !Array.isArray(report.changes) ||
            !report.changes.every(c => c.action === 'create' || c.action === 'record' && c.path === '.yss/project.json') ||
            !Array.isArray(report.preserved) || report.preserved.length)
          rejectHome('发现同名资料或非新增操作，请先处理差异或更换目录。')
        row.detail = 'Spec 项目资料与技能 · 不生成示例'
        row.additions = [...new Set(paths.map(file => file.split('/')[0]!)), '.yss/project.json']
      } else if ('backend' in request && request.backend) {
        const java = request.backend
        row.detail = [input.backend.toUpperCase(), java.basePackage, java.groupId, java.platformProfile,
          'Java ' + java.javaVersion, 'Spring Boot ' + java.springBootVersion].join(' · ')
      } else row.detail = 'Vue 3 + Vite'
    }
    if (row.before !== snapshot(path, spec)) rejectHome('核对期间目录已变化，请重新预览。')
  } catch (error) {
    signal.throwIfAborted()
    row.done = false
    row.issue = problem(error)
  }
  return row
}
