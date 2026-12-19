import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { parse } from '@vue/compiler-sfc'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { workbenchStyles } from '../../ui/workbench-styles.ts'

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url))
const ui = path('../../ui/src')
const protocol = path('../../workbench-node/src/protocol')

// Share the shell's styles without booting the desktop app, router or service clients.
const chrome = [
  'App',
  'components/WorkbenchTopBar',
  'components/WorkbenchRail',
  'views/Settings/index',
  'components/WorkbenchBreadcrumb',
  'views/Bots/components/BotContextStatus',
  'views/Bots/components/BotReminders',
  'views/Bots/components/BotComposerInput',
]
export default defineConfig({
  base: './',
  plugins: [
    {
      name: 'workbench-shell-css',
      resolveId(id) {
        if (id === 'workbench-shell.css') return path('./src/workbench-shell.css')
      },
      load(id) {
        if (id !== path('./src/workbench-shell.css')) return
        return chrome
          .map((name) => {
            const filename = ui + '/' + name + '.vue'
            this.addWatchFile(filename)
            const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename })
            return descriptor.styles
              .map((style) => style.content.replace(/:(?:deep|global)\(([^)]+)\)/g, '$1'))
              .join('\n')
          })
          .join('\n')
      },
    },
    {
      name: 'separate-demo-preferences',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/views/Bots/components/BotSidebar.vue')) {
          return code.replaceAll("'yss.bot.", "'demo.20261219.bot.")
        }
      },
    },
    vue(),
    tailwindcss(),
    viteSingleFile(),
  ],
  server: { fs: { allow: [path('.'), path('../../ui'), protocol] } },
  css: { postcss: workbenchStyles },
  resolve: {
    dedupe: ['vue', 'reka-ui', '@vueuse/core', '@lucide/vue'],
    alias: [
      { find: '@/registry/new-york-v4/ui', replacement: path('./src/components/ui') },
      { find: /^@\/features\/appearance$/, replacement: ui + '/features/appearance/motion.ts' },
      { find: '@/services/workbench-bots', replacement: path('./src/portrait.ts') },
      { find: '@yss/protocol', replacement: protocol },
      { find: '@', replacement: ui },
    ],
  },
})
