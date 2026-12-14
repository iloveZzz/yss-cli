import { createApp } from 'vue'
import './style.css'
import App from './App.vue'
import brand from '@mobile/art/felt/blue.webp'

const icon = document.createElement('link')
icon.rel = 'icon'
icon.href = brand
document.head.append(icon)
createApp(App).mount('#app')
