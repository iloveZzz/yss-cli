import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'

const { name } = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'))

await Promise.all([
  build({
    entryPoints: ['src/host.ts'],
    outfile: 'lib/host.js',
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
  }),
  build({
    entryPoints: ['src/client.tsx'],
    outfile: 'lib/client.js',
    bundle: true,
    format: 'cjs',
    jsx: 'automatic',
    jsxImportSource: 'react',
    external: ['react', 'react/jsx-runtime'],
    banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(name)}, factory: (require) => { const module = { exports: {} }; const exports = module.exports;` },
    footer: { js: 'return module.exports; } });' },
  }),
])
