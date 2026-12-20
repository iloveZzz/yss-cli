import { build } from 'esbuild'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const manifest = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))
const licenseFile = new URL('../../LICENSE', import.meta.url)
const workbenchIcon = new URL('../../workbench-node/src/entrypoints/desktop/assets/64x64.png', import.meta.url)

async function buildPlugin(directory, name, forInstallation = false) {
  await Promise.all([
    build({
      entryPoints: ['src/host.ts'],
      outfile: join(directory, 'host.js'),
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node24',
      define: { YSS_DSH_FOR_INSTALLATION: JSON.stringify(forInstallation) },
    }),
    build({
      entryPoints: ['src/client.tsx'],
      outfile: join(directory, 'client.js'),
      bundle: true,
      format: 'cjs',
      jsx: 'automatic',
      jsxImportSource: 'react',
      external: ['react', 'react/jsx-runtime'],
      banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(name)}, factory: (require) => { const module = { exports: {} }; const exports = module.exports;` },
      footer: { js: 'return module.exports; } });' },
    }),
  ])
  await cp(workbenchIcon, join(directory, 'icon.png'))
  await cp(licenseFile, join(directory, 'LICENSE'))
}

async function buildInstallation(output) {
  const { name, version, license, description, engines } = manifest
  const runtimeName = name + '-runtime'
  const patchPath = manifest.dsh.bundle.patch
  const patch = await readFile(new URL(patchPath, import.meta.url), 'utf8')
  const originalRow = `      name: ${name}\n`
  if (patch.split(originalRow).length !== 2) throw new Error('YSS bundle must declare one workbench row')

  const runtimeDirectory = join(output, 'node_modules', runtimeName)
  await mkdir(output)
  await mkdir(runtimeDirectory, { recursive: true })
  await buildPlugin(join(runtimeDirectory, 'lib'), runtimeName, true)
  await mkdir(join(output, 'lib'))
  await Promise.all([
    cp(new URL('./locale', import.meta.url), join(runtimeDirectory, 'locale'), { recursive: true }),
    cp(new URL('./locale', import.meta.url), join(output, 'locale'), { recursive: true }),
    cp(workbenchIcon, join(output, manifest.icon)),
    cp(licenseFile, join(output, 'lib', 'LICENSE')),
  ])

  const runtime = {
    name: runtimeName,
    version,
    license,
    description,
    icon: manifest.icon,
    type: manifest.type,
    main: manifest.main,
    exports: manifest.exports,
    engines,
    files: ['lib/', 'locale/*.json'],
    dsh: { client: manifest.dsh.client },
  }
  const bundle = {
    name,
    version,
    license,
    description,
    icon: manifest.icon,
    engines,
    exports: {
      './package.json': manifest.exports['./package.json'],
      './locale/*.json': manifest.exports['./locale/*.json'],
    },
    files: [patchPath, manifest.icon, 'lib/LICENSE', 'locale/*.json'],
    dependencies: { [runtimeName]: version },
    bundledDependencies: [runtimeName],
    dsh: { bundle: manifest.dsh.bundle },
  }
  await Promise.all([
    writeFile(join(runtimeDirectory, 'package.json'), JSON.stringify(runtime, null, 2) + '\n'),
    writeFile(join(output, 'package.json'), JSON.stringify(bundle, null, 2) + '\n'),
    writeFile(join(output, patchPath), patch.replace(originalRow, `      name: ${runtimeName}\n`)),
  ])
}

const [mode, output, ...extra] = process.argv.slice(2)
if (mode === undefined) {
  await buildPlugin('lib', manifest.name)
} else if (mode === '--installation' && output && extra.length === 0) {
  await buildInstallation(resolve(output))
} else {
  throw new Error('Usage: node build.mjs [--installation NEW_DIRECTORY]')
}
