import { createApp } from 'vue'
import App from './App.vue'
import bot from './bot.svg'
import './style.css'
import './handoff.css'

const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
if (icon) icon.href = bot

createApp(App).mount('#app')
