import { createApp } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import { vScrollEdges } from '@/directives/scrollEdges'
import './style.css'
import App from './App.vue'
import logo from './art/felt/blue.webp'
const favicon = document.createElement('link')
favicon.rel = 'icon'
favicon.href = logo
document.head.append(favicon)

const router = createRouter({
  history: createWebHashHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: App }],
})
createApp(App).use(router).directive('scroll-edges', vScrollEdges).mount('#app')
