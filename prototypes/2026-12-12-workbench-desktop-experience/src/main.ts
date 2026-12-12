import { createApp } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { vScrollEdges } from '@/directives/scrollEdges'
import App from './App.vue'
import { go, routes } from './state'
import './style.css'
import './sections.css'

// Keep native RouterLink behaviour inside embedded pages without taking over the file URL.
const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: '/:all(.*)*', component: {} }],
})
router.beforeEach((to) => {
  if (to.path === '/') return
  const [, page, id] = to.path.split('/')
  const target = routes.find(([key]) => key === page)
  if (target) {
    const record = id === undefined ? -1 : Number(id)
    const scope =
      to.query.project === undefined
        ? ['projects', 'wiki'].includes(page)
          ? record
          : -1
        : Number(to.query.project)
    go(target[0], record, to.query.tab === 'lifecycle' ? '生命周期' : '', scope)
  }
  return false
})
createApp(App).use(router).directive('scroll-edges', vScrollEdges).mount('#app')
