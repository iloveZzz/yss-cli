import { createApp } from 'vue'
import { vScrollEdges } from '@/directives/scrollEdges'
import '@/styles/main.css'
import '@/styles/glass.css'
import '@/styles/appearance.css'
import '@/views/PiWorkspace/workspace.css'
import '@/views/Bots/workspace.css'
import '@/views/Bots/experience.css'
import '@/views/Bots/channel-workspace.css'
import Preview from './Preview.vue'

createApp(Preview).directive('scroll-edges', vScrollEdges).mount('#app')
