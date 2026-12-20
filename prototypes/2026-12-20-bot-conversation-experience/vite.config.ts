import { fileURLToPath, URL } from 'node:url'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { workbenchStyles } from '../../ui/workbench-styles.ts'
const local = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const ui = local('../../ui')
const production = local('../../ui/src')

// Compile the same UI components and palette as the current checkout. Do not start App or connect to a host.
export default defineConfig({
  base: './',
  publicDir: false,
  server: { fs: { allow: [local('../../')] } },
  css: { postcss: workbenchStyles },
  build: {
    assetsInlineLimit: 4000000,
    cssCodeSplit: false,
    modulePreload: false,
    chunkSizeWarningLimit: 4500,
    rolldownOptions: { output: { codeSplitting: false } },
  },
  resolve: {
    dedupe: ['vue', '@lucide/vue'],
    alias: {
      '@': production,
      '@yss/protocol': local('../../workbench-node/src/protocol'),
      'vue-router': ui + '/node_modules/vue-router',
      'reka-ui': ui + '/node_modules/reka-ui',
    },
  },
  plugins: [
    {
      name: 'local-workbench-preview',
      enforce: 'pre',
      resolveId(id) {
        if (id === 'workbench-frame.css') return production + '/workbench-frame.css'
      },
      load(id) {
        if (id === production + '/workbench-frame.css') {
          this.addWatchFile(production + '/App.vue')
          return readFileSync(production + '/App.vue', 'utf8')
            .split('<style scoped>')[1]
            .split('.app-shell > .main > .page-footer')[0]
        }
      },
      transform(code, id) {
        // Keep the sidebar preferences local to this standalone demonstration.
        if (id.endsWith('/BotSidebar.vue')) return code.replaceAll("'yss.bot.", "'yss.demo.dialog.bot.")
      },
    },
    vue(),
    tailwindcss(),
    {
      name: 'standalone-preview',
      enforce: 'post',
      apply: 'build',
      generateBundle(_, bundle) {
        const html = bundle['index.html']
        if (!html || html.type !== 'asset') throw new Error('缺少原型入口')
        let page = String(html.source)
        for (const [file, output] of Object.entries(bundle)) {
          if (output.type === 'chunk' && output.isEntry) {
            page = page.replace(/<script type="module"[^>]+><\/script>/, '')
            const js = output.code.replaceAll('__VITE_PRELOAD__', '[]').replace(/<\/script/gi, '<\\/script')
            page = page.replace('</body>', () => '<script type="module">' + js + '</script></body>')
            delete bundle[file]
          } else if (output.type === 'asset' && file.endsWith('.css')) {
            page = page.replace(/<link rel="stylesheet"[^>]+>/, () => '<style>' + output.source + '</style>')
            delete bundle[file]
          }
        }
        html.source = page.replace(
          '<head>',
          () =>
            "<head><meta http-equiv=\"Content-Security-Policy\" content=\"connect-src 'none'; img-src data: blob:; font-src data:; object-src 'none'; frame-src 'none'\">",
        )
      },
    },
  ],
})
