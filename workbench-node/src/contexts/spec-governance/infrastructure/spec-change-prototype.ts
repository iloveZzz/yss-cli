import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { projectFile, readLocal } from '../../../kernel/app-paths.js'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { MAX_PROTOTYPE_INPUTS } from '../domain/spec-ledger-types.js'

const maxInputMiB = 64
const max = 16 * 1024 * 1024
function fail(reason: string): never {
  throw new WorkbenchError('RECOVERY_REQUIRED', reason, 409)
}
function directory(entry: string) {
  return /^(prototypes\/[^/]+)\/(?:dist\/)?index\.html$/.exec(entry)?.[1]
}
export function prototypeSource(entry: string, path: string) {
  const dir = directory(entry)
  return !!dir && path.startsWith(dir + '/src/') && /\.(?:vue|[cm]?[jt]sx?|css|scss|html|json)$/.test(path)
}

// Only a local installed Vite is run, in a disposable source tree. Never execute package lifecycle
// commands or let generated files replace an unrelated path. Unsupported bundles remain pending.
async function rebuild(root: string, dir: string, inputs: Map<string, Buffer>) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') fail('当前平台请在已授权的原型工程构建后再核对。')
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'yss-prototype-')))
  try {
    const base = realpathSync(projectFile(root, dir + '/package.json'))
    const modules = realpathSync(join(dirname(base), 'node_modules'))
    if (!modules.startsWith(root + '/')) fail('原型依赖不在登记工程中。')
    for (const [path, data] of inputs) {
      const target = join(scratch, path.slice(dir.length + 1))
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, data, { flag: 'wx' })
    }
    symlinkSync(modules, join(scratch, 'node_modules'), 'dir')
    const vite = realpathSync(join(modules, 'vite/bin/vite.js'))
    if (!vite.startsWith(root + '/')) fail('构建工具归属无法核实。')
    const node = realpathSync(process.execPath)
    const profile = [
      '(version 1)',
      '(deny default)',
      '(import "system.sb")',
      '(allow process-fork process-exec* sysctl-read file-read-metadata)',
      '(allow signal (target same-sandbox))',
      '(deny network*)',
      '(allow file-read* file-map-executable (subpath "/System") (subpath "/usr") (subpath "/Library/Apple")',
      '(subpath "/bin") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")',
      '(subpath ' +
        JSON.stringify(modules) +
        ') (literal ' +
        JSON.stringify(node) +
        ') (subpath ' +
        JSON.stringify(dirname(dirname(node)) + '/lib') +
        '))',
      '(allow file-read* file-write* file-map-executable (subpath ' + JSON.stringify(scratch) + '))',
      '(allow file-write-data (literal "/dev/null"))',
    ].join('\n')
    await promisify(execFile)(
      '/usr/bin/sandbox-exec',
      ['-p', profile, node, vite, 'build', '--configLoader', 'runner', '--outDir', 'dist'],
      {
        cwd: scratch,
        timeout: 60000,
        killSignal: 'SIGKILL',
        maxBuffer: 256 * 1024,
        env: {
          PATH: dirname(node) + ':/usr/bin:/bin',
          HOME: scratch,
          TMPDIR: scratch,
          NODE_ENV: 'production',
          ELECTRON_RUN_AS_NODE: '1',
        },
      },
    )
    const files = readdirSync(projectFile(scratch, 'dist'))
    if (files.length !== 1 || files[0] !== 'index.html') fail('构建结果包含外部资源，请通过已授权的原型工程完整构建后核对。')
    const result = readLocal(projectFile(scratch, 'dist/index.html'), max)
    if (
      !/<html\b/i.test(result.toString('utf8')) ||
      /(?:src|href)=["'](?:\.?\/)?(?:assets|src)\//i.test(result.toString('utf8'))
    )
      fail('生成结果不是可独立核验的 HTML。')
    return result
  } catch (err) {
    if (err instanceof WorkbenchError) throw err
    fail('原型隔离构建未完成，请核对本机 Vite、依赖和构建配置，保留先前采用结果。')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export async function prototypeMaterial(
  root: string,
  item: { path: string; inputs: string[] },
  bytes: Buffer,
  patches: Map<string, string>,
  preview: boolean,
  refresh = false,
) {
  const dir = directory(item.path)
  if (!dir) fail('原型缺少可核对的工程源码入口，请补齐后继续。')
  const files = new Map<string, Buffer>()
  let total = 0
  function collect(path: string, depth: number) {
    if (depth > 20) fail(`原型 ${dir} 的目录超过 20 层，请简化目录后重新核对。`)
    for (const entry of readdirSync(projectFile(root, path), { withFileTypes: true })) {
      const child = path + '/' + entry.name
      if (entry.isSymbolicLink()) fail('原型输入包含无法核对的链接。')
      if (entry.isDirectory() && (depth || ['src', 'public'].includes(entry.name))) collect(child, depth + 1)
      if (
        !entry.isFile() ||
        (!depth &&
          !/^(?:package\.json|.*lock.*|vite\.config\.[cm]?[jt]s|tsconfig(?:\..+)?\.json|index\.html)$/.test(entry.name))
      )
        continue
      if (files.size >= MAX_PROTOTYPE_INPUTS)
        fail(`原型 ${dir} 至少有 ${files.size + 1} 个输入文件，上限为 ${MAX_PROTOTYPE_INPUTS} 个。请拆分原型或移出无关文件后重新核对。`)
      const data = patches.has(child) ? Buffer.from(patches.get(child)!) : readLocal(projectFile(root, child), max)
      total += data.length
      files.set(child, data)
      if (total > maxInputMiB * 1024 * 1024)
        fail(`原型 ${dir} 已读取 ${total} 字节，超过 ${maxInputMiB} MiB 上限。请压缩资源或移出无关文件后重新核对。`)
    }
  }
  collect(dir, 0)
  const sources = [...files.keys()].filter((p) => prototypeSource(item.path, p))
  if (!sources.length || !files.has(dir + '/package.json') || !files.has(dir + '/index.html'))
    fail('原型只有产物或缺少可维护源码。')
  if (item.inputs.some((p) => !sources.includes(p))) fail('所选原型页面无法核实。')
  // A source edit is always rebuilt before accepting it. Preview never launches a compiler.
  const writing = refresh || sources.some((p) => patches.has(p))
  if (writing && item.path !== dir + '/dist/index.html') fail('原型输出只能更新已关联的 dist/index.html。')
  if (writing && !preview) {
    const output = await rebuild(root, dir, files)
    if (!output.equals(bytes)) patches.set(item.path, new TextDecoder('utf8', { fatal: true }).decode(output))
    bytes = output
  }
  const selected = new Set(item.inputs)
  const common = sources.filter((p) => !p.includes('/src/pages/') && !p.includes('/src/views/'))
  let precise =
    selected.size > 0 &&
    [...selected].every((p) => /\/src\/(?:pages|views)\//.test(p)) &&
    [...files.keys()].some((p) => /(?:pnpm-lock.yaml|package-lock.json|yarn.lock)$/.test(p))
  for (const p of [...selected, ...common]) {
    const text = files.get(p)!.toString('utf8')
    if (
      /import\.meta\.glob|import\s*\(|\brequire\s*\(|\.\.\/\.\.\/\.\.|(?:from|import)\s*['"][^'"]*(?:pages|views)\/|(?:from|import)\s*['"]\.\//.test(
        text,
      )
    )
      precise = false
  }
  const inputs = Array.from(files, ([path, data]) => ({ path, sha256: sha256(data) }))
    .filter((p) => !precise || !sources.includes(p.path) || common.includes(p.path) || selected.has(p.path))
    .sort((a, b) => a.path.localeCompare(b.path))
  const build = writing && !preview ? sha256(JSON.stringify([...files].map(([p, b]) => [p, sha256(b)]).sort())) : undefined
  return { path: item.path, size: bytes.length, sha256: sha256(bytes), inputs, ...(build ? { build } : {}) }
}
