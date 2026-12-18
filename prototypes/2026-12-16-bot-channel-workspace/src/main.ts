import { createApp } from 'vue'
import App from './App.vue'
import bot from './bot.svg'
import './style.css'
import './handoff.css'
import '../../2026-12-02-workbench-motion/src/press-feedback.css'

const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
if (icon) icon.href = bot

createApp(App).mount('#app')
