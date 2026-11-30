<script setup lang="ts">
import { FileText, RotateCcw, Settings } from '@lucide/vue'
import { nextTick, onMounted, onUnmounted, shallowRef } from 'vue'
import RestoreView from '@/components/RestoreView.vue'
import SyncView from '@/components/SyncView.vue'
import { Button } from '@/components/ui/button'
import type { RestoredWorkspace } from '@/demo'

type View = 'restore' | 'sync' | 'unknown'

function readView(): View {
  if (!location.hash || location.hash === '#restore') return 'restore'
  if (location.hash === '#sync') return 'sync'
  return 'unknown'
}

const view = shallowRef<View>(readView())
const version = shallowRef(0)
const restored = shallowRef<RestoredWorkspace | null>(null)

function readLocation() {
  view.value = readView()
}
onMounted(() => window.addEventListener('hashchange', readLocation))
onUnmounted(() => window.removeEventListener('hashchange', readLocation))

function show(next: 'restore' | 'sync') {
  view.value = next
  history.replaceState(null, '', `#${next}`)
  window.scrollTo(0, 0)
}

function openRestored(workspace: RestoredWorkspace) {
  restored.value = workspace
  show('sync')
  void nextTick(() => document.getElementById('sync-heading')?.focus())
}

function reset() {
  restored.value = null
  version.value++
  show('restore')
}
</script>

<template>
  <div class="workbench-shell">
    <aside class="nav-rail" aria-label="YSS 工作台导航">
      <div class="brand-mark" aria-label="YSS 工作台">Y</div>
      <nav class="rail-actions" aria-label="原型页面">
        <Button type="button" variant="ghost" class="rail-button" :aria-current="view === 'sync' ? 'page' : undefined" aria-label="规格管理 · 生命周期" @click="show('sync')"><FileText aria-hidden="true" /></Button>
        <Button type="button" variant="ghost" class="rail-button" :aria-current="view === 'restore' ? 'page' : undefined" aria-label="本机设置 · 备份与恢复" @click="show('restore')"><Settings aria-hidden="true" /></Button>
      </nav>
    </aside>
    <div class="workbench-content">
      <div class="topbar">
        <nav class="topbar-nav" aria-label="工作台场景">
          <Button type="button" variant="ghost" class="topbar-option" :aria-current="view === 'restore' ? 'page' : undefined" @click="show('restore')">备份与恢复</Button>
          <Button type="button" variant="ghost" class="topbar-option" :aria-current="view === 'sync' ? 'page' : undefined" @click="show('sync')">生命周期</Button>
        </nav>
        <div class="prototype-actions">
          <span class="prototype-indicator"><span></span> 原型 · 模拟数据</span>
          <Button type="button" variant="ghost" class="reset-button" @click="reset"><RotateCcw aria-hidden="true" /> 重置</Button>
        </div>
      </div>
      <main class="page" :key="version">
        <div v-show="view === 'restore'"><RestoreView @open="openRestored" /></div>
        <div v-show="view === 'sync'"><SyncView :restored="restored" /></div>
        <section v-if="view === 'unknown'" class="panel empty-panel" role="alert">
          <h1>原型入口无法识别</h1>
          <p>可通过页面上方切换到备份恢复或生命周期。</p>
        </section>
      </main>
    </div>
  </div>
</template>
