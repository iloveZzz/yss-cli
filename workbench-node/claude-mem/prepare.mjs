// Build time only. No installers, hooks, personal settings or network access in the runtime.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync, renameSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

const root = dirname(fileURLToPath(import.meta.url))
const target = resolve(root, '../runtime/claude-mem')
const version = '17.4.1'
const model = 'Xenova/multilingual-e5-small'
const rev = '761b726dd34fb83930e26aab4e9ac3899aa1fa78'
const files = {
  'config.json': 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1',
  'tokenizer_config.json': 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
  'tokenizer.json': '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
  'onnx/model_quantized.onnx': 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
}
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const cache = process.env.YSS_CLAUDE_MEM_BUILD_CACHE || join(tmpdir(), 'yss-mem-build-' + process.getuid?.())
function fetchPinned(url, sha) {
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  const path = join(cache, sha)
  if (!existsSync(path) || hash(path) !== sha) {
    const part = path + '.' + process.pid
    execFileSync('curl', ['-fsSL', '--proto', '=https', '--retry', '4', '--retry-all-errors',
      '--connect-timeout', '15', '--max-time', '900', '-o', part, url], { stdio: 'inherit' })
    if (hash(part) !== sha) throw new Error('Resource checksum mismatch: ' + url)
    renameSync(part, path)
  }
  return path
}

// Compile the upstream embedder and retrieval strategy, with explicit host ports
// replacing logging (includes queries) and personal settings (reads ~/.claude-mem).
function compile(source, dir) {
  const modules = ['services/vector/LocalEmbedder', 'services/vector/models',
    'services/worker/search/strategies/ChromaSearchStrategy', 'services/worker/search/types',
    'services/worker/search/project-where-filter', 'services/worker/search/scope-row-ids',
    'services/sqlite/project-read-keys', 'shared/project-list', 'shared/platform-source',
    'shared/search-settings', 'shared/date-bounds', 'ui/epoch-ms']
  for (const file of modules) {
    const out = join(dir, file + '.js')
    mkdirSync(dirname(out), { recursive: true })
    const code = readFileSync(join(source, 'src', file + '.ts'), 'utf8')
      .replace(/^import \{ logger \} from .*;$/m, 'const logger = {debug() {}}')
      .replace(/^import \{ getChromaSearchBudgetMs \} from .*;$/m, 'const getChromaSearchBudgetMs = () => 5000')
      .replace(/^import \{ AppError \} from .*;$/m, 'const AppError = Error')
    const js = ts.transpileModule(code, { compilerOptions: {
      module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023,
    } }).outputText
    writeFileSync(out, '// Claude-Mem v' + version + ' adapted by YSS for offline retrieval. See NOTICE.\n' + js)
  }
  for (const name of ['LICENSE','NOTICE']) copyFileSync(join(source, name), join(dir, name))
}

export default function prepare(context) {
  if (context && context.electronPlatformName !== 'darwin') return
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('macOS arm64 build host required')
  const build = createHash('sha256')
  for (const file of ['prepare.mjs','package.json','package-lock.json','worker.mjs','E5-LICENSE'])
    build.update(readFileSync(join(root,file)))
  const key = build.digest('hex')
  const verify = dir => execFileSync(process.execPath, [join(dir,'worker.mjs'), '--verify'], { stdio: 'inherit', env: {} })
  const marker = join(target, 'build-key')
  if (existsSync(marker) && readFileSync(marker,'utf8') === key) {
    try { verify(target); return } catch { /* rebuild damaged staging area */ }
  }
  mkdirSync(dirname(target), {recursive:true})
  const stage = mkdtempSync(target + '.stage-')
  try {
    const dir = join(stage, 'bundle')
    const source = join(stage, 'source')
    mkdirSync(dir); mkdirSync(source)
    const archive = fetchPinned('https://codeload.github.com/thedotmack/claude-mem/tar.gz/refs/tags/v' + version,
      '6bb2c6454e34806855695e96c3d718b397e786af546d0edf10e8db79cb51e052')
    execFileSync('tar', ['-xf',archive,'-C',source,'--strip-components=1'])
    compile(source,dir)
    for (const [name, sha] of Object.entries(files)) {
      const dst = join(dir, model, name)
      mkdirSync(dirname(dst),{recursive:true})
      copyFileSync(fetchPinned('https://huggingface.co/' + model + '/resolve/' + rev + '/' + name, sha), dst)
    }
    writeFileSync(join(dir,'assets.json'),JSON.stringify({model,rev,files,version}))
    for (const file of ['package.json','package-lock.json','worker.mjs','E5-LICENSE'])
      copyFileSync(join(root,file), join(dir,file))
    execFileSync('npm', ['ci','--ignore-scripts','--no-audit','--no-fund','--prefer-offline'], {cwd:dir,stdio:'inherit'})
    const binaries = join(dir,'node_modules/onnxruntime-node/bin/napi-v6')
    for (const platform of readdirSync(binaries)) {
      if (platform !== 'darwin') rmSync(join(binaries,platform),{recursive:true})
    }
    rmSync(join(binaries,'darwin','x64'),{recursive:true,force:true})
    verify(dir)
    writeFileSync(join(dir,'build-key'),key)
    if (existsSync(target)) renameSync(target,join(stage,'previous'))
    renameSync(dir,target)
  } finally { rmSync(stage,{recursive:true,force:true}) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) prepare()
