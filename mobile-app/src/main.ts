import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import brand from './ui/art/felt/blue.webp'
const favicon = document.createElement('link')
favicon.rel = 'icon'
favicon.href = brand
document.head.append(favicon)

const app = createApp(App)
app.use(createPinia())
app.mount('#app')
