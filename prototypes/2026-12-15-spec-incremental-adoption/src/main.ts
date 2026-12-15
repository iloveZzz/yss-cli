import { createApp } from 'vue'
import { RouterView, createRouter, createWebHashHistory } from 'vue-router'
import { vScrollEdges } from '@/directives/scrollEdges'
import App from './App.vue'
import './style.css'

const router = createRouter({
  history:createWebHashHistory(),
  routes:[{path:'/:page(.*)*',component:App}],
})
router.beforeEach((to, from) => {
  const demo = to.query.demo || from.query.demo || 'change'
  if (to.path === '/' || /^\/(first|change|verify|done)$/.test(to.path)) {
    const key = to.path.slice(1) || demo
    return {path:'/specs/patient',query:{demo:key, tab:key==='change'?'content':key==='verify'?'lifecycle':'overview'},replace:true}
  }
  if ((to.query.tab==='lifecycle'||to.path.startsWith('/specs/team/')) && !to.query.round)
    return {path:to.path,query:{...to.query,demo,round:'1'},replace:true}
  if (!to.query.demo) return {path:to.path,query:{...to.query,demo}}
})
createApp(RouterView).use(router).directive('scroll-edges',vScrollEdges).mount('#app')
