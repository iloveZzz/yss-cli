import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { sha256 } from '../../../../protocol.js'
import { directoryPin, rejectHome } from './channel-home-files.js'
import type { PreparationInput } from '../../../../protocol/contracts/bot-project-preparation.js'
import type { ProjectEntry, Addition } from './project-progress.js'

// Only inspect known, bounded entry files. Never follow an intermediate link or nested Git checkout.
export function projectText(root: string, file: string) {
  const parts = file.split('/')
  let dir = root
  for (const segment of parts.slice(0, -1)) {
    if (!segment || segment === '.' || segment === '..') rejectHome('资料路径不合法。')
    dir = join(dir, segment)
    if (!directoryPin(dir)) return
    if (lstatSync(join(dir, '.git'), { throwIfNoEntry: false })) rejectHome('资料位于其他仓库，已停止。')
  }
  const path = join(root, file)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024 || realpathSync(path) !== path)
    rejectHome('入口文件过大或不是独立普通文件，请核对 ' + file)
  return readFileSync(path, 'utf8')
}
export function applicationAt(root: string) {
  const pom = projectText(root, 'pom.xml')?.replace(/<!--[\s\S]*?-->/g, '')
  if (pom) {
    const modules = pom.split('<profiles>')[0]?.match(/<modules>([\s\S]*?)<\/modules>/)?.[1] ?? ''
    const names = [...modules.matchAll(/<module>\s*([\w.-]+)\s*<\/module>/g)].map((m) => m[1])
    const has = (part: string) =>
      names.some((name) => (name === part || name.endsWith('-' + part)) && projectText(root, name + '/pom.xml'))
    if (['client', 'domain', 'application', 'infrastructure', 'adapter', 'bootstrap'].every(has)) {
      if (has('acl') && names.length === 7) return 'ddd7'
      if (names.length === 6) return 'ddd'
    }
    if (names.length === 3 && ['server', 'service', 'repository'].every(has)) return 'mvc'
    return 'other'
  }
  const pkg = projectText(root, 'package.json')
  if (pkg) {
    if (
      /"vue"\s*:\s*"[~^]?3\./.test(pkg) &&
      projectText(root, 'index.html') &&
      (projectText(root, 'src/main.ts') || projectText(root, 'src/main.js'))
    )
      return 'vue'
    return 'other'
  }
  return ['src', 'build.gradle', 'Cargo.toml', 'go.mod'].some((path) =>
    lstatSync(join(root, path), { throwIfNoEntry: false }),
  )
    ? 'other'
    : 'none'
}
export const appLabel = {
  ddd7: '七模块 DDD',
  ddd: '六模块 DDD',
  mvc: '分层 MVC',
  vue: 'Vue 3',
  other: '有工程文件，结构待核实',
  none: '未发现应用入口',
}

export function planMaterials(
  row: ProjectEntry,
  name: string,
  home: string,
  map: string,
  fill: boolean,
  product?: PreparationInput,
) {
  if (row.mode !== 'reuse') return
  if (row.role !== 'spec') row.current = appLabel[applicationAt(row.rootPath)]
  if (!fill) return
  const docs: Addition[] = []
  const add = (path: string, text: string) => {
    if (projectText(row.rootPath, path) === undefined) docs.push({ path, text })
  }
  const readme = projectText(row.rootPath, 'README.md')
  const title = '# ' + name
  const upstream =
    '上游 Home 标识 `' + home + '`，通过工作台或本机绑定定位 `' + map + '`、`wiki/scope.md` 和 `docs/spec/`。\n'
  if (readme === undefined)
    add(
      'README.md',
      title +
        '\n\n' +
        (row.role === 'spec' ? '[知识索引](wiki/index.md) · [工程地图](' + map + ')\n' : upstream),
    )
  else if (/^# __YSS_PROJECT_NAME__\r?(?:\n|$)/.test(readme))
    docs.push({
      path: 'README.md',
      before: sha256(readme),
      after: sha256(readme.replace(/^# __YSS_PROJECT_NAME__/, () => title)),
      text: title,
    })
  if (row.role === 'spec') {
    const goal = product?.productScope
      ? product.productScope + '\n\n依据：补齐项目资料时用户提供，尚未确认为业务规格。'
      : '待定义'
    if (product?.projectKey) {
      const path = 'yss-project.yaml'
      const prior = projectText(row.rootPath, path)
      // Extend only the exact minimal legacy header. Existing custom YAML remains user-owned.
      if (
        prior === undefined ||
        /^schema_version: 2\r?\nrepository_mode: project-instance(?:\r?\n)?$/.test(prior)
      ) {
        const text = [
          'schema_version: 2',
          'repository_mode: project-instance',
          '',
          'product_name: ' + JSON.stringify(name),
          'project_key: ' + JSON.stringify(product.projectKey),
          'home_role: spec',
          'business_domain: ' + JSON.stringify(product.businessDomain ?? '待补充'),
          'team_size: ' + JSON.stringify(product.teamSize ?? '待补充'),
          'repositories: ' + JSON.stringify(map),
          'wiki: wiki/index.md',
          'scope: wiki/scope.md',
          'glossary: CONTEXT.md',
          'specifications: docs/spec/',
          'prototypes: prototypes/',
          'decisions: docs/adr/',
          '',
        ].join(prior?.includes('\r\n') ? '\r\n' : '\n')
        docs.push({
          path,
          text,
          ...(prior === undefined ? {} : { before: sha256(prior), after: sha256(text) }),
        })
      }
    }
    add(
      'wiki/index.md',
      '# ' +
        name +
        ' · 知识索引\n\n[产品范围](scope.md) · [业务词汇](../CONTEXT.md) · [规格](../docs/spec/) · [工程地图](../' +
        map +
        ')\n',
    )
    add(
      'wiki/scope.md',
      '# ' +
        name +
        ' · 范围说明\n\n## 产品目标\n\n' +
        goal +
        '\n\n## 范围内\n\n待定义\n\n## 范围外\n\n待定义\n\n## 待澄清\n\n待定义\n',
    )
    add('CONTEXT.md', '# ' + name + ' · 业务词汇\n')
  } else if (readme !== undefined && !/上游|REPOSITORIES\.md|\bHome\b/i.test(readme))
    add('UPSTREAM.md', '# ' + name + '\n\n' + upstream)
  row.materials = docs
  row.additions = docs.map((d) =>
    !d.before
      ? '新增 ' + d.path
      : d.path === 'README.md'
        ? 'README 标题 · __YSS_PROJECT_NAME__ → ' + name
        : '补齐 yss-project.yaml 产品身份与资料入口',
  )
}
export function applyMaterials(row: ProjectEntry, guard: () => void) {
  for (const doc of row.materials ?? []) {
    guard()
    const root = row.rootPath
    if (directoryPin(root) !== row.pin) rejectHome('工程检出已变化。')
    const path = join(root, doc.path)
    const original = projectText(root, doc.path)
    if (doc.before ? original !== undefined && sha256(original) === doc.after : original === doc.text) continue
    if (doc.before === undefined) {
      if (original !== undefined) rejectHome('已出现同名资料，请重新预览 ' + doc.path)
      const dir = dirname(path)
      if (!directoryPin(dir)) {
        if (relative(root, dir).split(sep).length !== 1) rejectHome('资料目录已变化。')
        mkdirSync(dir)
      }
      writeFileSync(path, doc.text, { flag: 'wx' })
    } else {
      if (original === undefined || sha256(original) !== doc.before)
        rejectHome(doc.path + ' 已变化，请重新预览。')
      const tmp = join(root, '.material-' + randomBytes(12).toString('hex'))
      const content =
        doc.path === 'yss-project.yaml' ? doc.text : original.replace(/^# __YSS_PROJECT_NAME__/, () => doc.text)
      if (sha256(content) !== doc.after) rejectHome('资料预览已失效，请重新核实。')
      writeFileSync(tmp, content, { flag: 'wx', mode: lstatSync(path).mode & 0o777 })
      try {
        guard()
        if (projectText(root, doc.path) !== original) rejectHome(doc.path + ' 已变化。')
        renameSync(tmp, path)
      } catch (e) {
        unlinkSync(tmp)
        throw e
      }
    }
  }
}
