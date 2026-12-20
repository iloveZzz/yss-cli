import { createApp } from 'vue'
import { createRouter, createMemoryHistory } from 'vue-router'
import '@/styles/main.css'
import '@/styles/glass.css'
import '@/styles/appearance.css'
import 'workbench-frame.css'
import '@/views/PiWorkspace/workspace.css'
import '@/views/Bots/workspace.css'
import '@/views/Bots/experience.css'
import '@/views/Bots/channel-workspace.css'
import { vScrollEdges } from '@/directives/scrollEdges'
import App from './App.vue'
import './style.css'

import { family, themes } from '@/features/appearance/palettes'
const root = document.documentElement
const [bg, ink, accent, base] = themes[0].light
root.dataset.theme = 'classic'
root.dataset.scheme = 'light'
for (const [key, val] of Object.entries({
  bg,
  ink,
  accent,
  base,
  sans: family('ui', ''),
  mono: family('code', ''),
  terminal: family('term', ''),
  scale: '1',
}))
  root.style.setProperty('--ap-' + key, val)
function updateViewport() {
  root.toggleAttribute('data-ap-tiny', innerWidth < 420)
  root.toggleAttribute('data-ap-narrow', innerWidth < 720)
  root.toggleAttribute('data-ap-short', innerHeight < 385)
}
updateViewport()
addEventListener('resize', updateViewport)
const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
})
createApp(App).use(router).directive('scroll-edges', vScrollEdges).mount('#app')
