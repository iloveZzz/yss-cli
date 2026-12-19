import { vScrollEdges } from '@/directives/scrollEdges'
import { createApp, watchEffect } from 'vue'
import { themes, family } from '@/features/appearance/palettes'
import { reduced } from '@/features/appearance/motion'
import { useWindowSize } from '@vueuse/core'
import '@/styles/main.css'
import '@/styles/glass.css'
import '@/styles/appearance.css'
import 'workbench-shell.css'
import '@/views/PiWorkspace/workspace.css'
import '@/views/Bots/workspace.css'
import '@/views/Bots/experience.css'
import '@/views/Bots/channel-workspace.css'
import App from './App.vue'
import bot from './bot.svg'
import { prefs } from './shell'
import './style.css'

const root = document.documentElement
const { width, height } = useWindowSize()
const theme = themes.find((t) => t.id === 'vercel')!
watchEffect(() => {
  const [bg, ink, accent, base] = prefs.dark ? theme.dark : theme.light
  root.dataset.theme = theme.id
  root.dataset.scheme = prefs.dark ? 'dark' : 'light'
  root.toggleAttribute('data-tinted', true)
  root.toggleAttribute('data-reduced', reduced.value)
  root.toggleAttribute('data-ap-short', height.value < 385)
  root.toggleAttribute('data-ap-tiny', width.value < 420)
  root.toggleAttribute('data-ap-narrow', width.value < 720)
  const vars = {
    bg,
    ink,
    accent,
    base,
    scale: '1',
    sans: family('ui', ''),
    mono: family('code', ''),
    terminal: family('term', ''),
  }
  for (const [key, value] of Object.entries(vars)) root.style.setProperty('--ap-' + key, value)
})
document.querySelector<HTMLLinkElement>('link[rel=icon]')!.href = bot
createApp(App).directive('scroll-edges', vScrollEdges).mount('#app')
