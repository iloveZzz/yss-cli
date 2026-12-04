<script setup lang="ts">
import { shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowLeft } from '@lucide/vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { homeManagementLink, useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'
import { useVerifiedWorkbenchRefresh } from '@/hooks/useWorkbenchVerification'
import { useAgentScope } from './useAgentScope'
import PiFeltAvatar from './components/PiFeltAvatar.vue'
import './workspace.css'

const router = useRouter()
const route = useRoute()
const { catalog, catalogLoading, catalogError, refreshCatalog } = useWorkbenchCatalog()
const { preferredSpecId, scopeReady, scopeError } = useAgentScope()
const { selectedHomeId, activeHome, homeLabel, homeIssue, loading: homesLoading, error: homesError, refreshHomes } = useWorkbenchHomes()
const resolving = shallowRef(true)
const catalogVerified = shallowRef(false)
let currentRead = 0

async function refreshEntry() {
  const read = ++currentRead
  resolving.value = true
  catalogVerified.value = false
  const [ok] = await Promise.all([refreshCatalog(), selectedHomeId.value ? refreshHomes() : undefined])
  if (currentRead !== read) return
  catalogVerified.value = ok
  resolving.value = false
}
const { refresh: retryScope, refreshing: scopeRefreshing, refreshError: scopeRefreshError } = useVerifiedWorkbenchRefresh(refreshEntry)

watch(selectedHomeId, refreshEntry, { immediate: true })
watch([preferredSpecId, catalogVerified, homesLoading], ([specId, verified, loadingHomes]) => {
  if (!specId || !verified || (selectedHomeId.value && (loadingHomes || homesError.value))) return
  void router.replace({
    name: 'agent-workbench', params: { specId },
    query: { ...route.query, homeScope: selectedHomeId.value || undefined }
  })
})
</script>

<template>
  <div class="pi-workspace" data-history="false">
    <div class="pi-stage">
      <header class="pi-bar">
        <Button variant="ghost" size="icon" as-child>
          <RouterLink to="/workbench" aria-label="返回工作台" title="返回工作台"><ArrowLeft :size="17" /></RouterLink>
        </Button>
        <div class="pi-bar-identity"><PiFeltAvatar :size="34" /><h1>{{ homeLabel ? 'AI Agent · ' + homeLabel : 'AI Agent' }}</h1></div>
      </header>
      <div class="pi-entry-status">
        <LoadingSkeleton v-if="resolving || (selectedHomeId && homesLoading) || (preferredSpecId && catalogVerified && !homesError) || (!catalog && !catalogError)" variant="text" :rows="3" label="正在打开 Agent 工作台" />
        <Alert v-else-if="homeIssue" class="notice warning" role="status">
        {{ homeIssue }}
        <Button v-if="activeHome" as-child variant="outline"><RouterLink :to="homeManagementLink(activeHome.id)">检查 Home 绑定</RouterLink></Button>
        <Button v-else type="button" variant="outline" @click="refreshEntry()">重试</Button>
      </Alert>
      <Alert v-else-if="catalogError" class="notice error" role="alert">
          {{ catalogError }}
          <Button variant="outline" :disabled="catalogLoading" @click="refreshEntry()">重试</Button>
        </Alert>
        <Alert v-else-if="!scopeReady && (scopeRefreshError || scopeError)" class="notice error" role="alert">
          {{ scopeRefreshError || scopeError }}
          <Button variant="outline" :disabled="scopeRefreshing" @click="retryScope()">重试</Button>
        </Alert>
        <LoadingSkeleton v-else-if="!scopeReady" variant="text" :rows="3" label="正在读取 Spec 进度" />
        <Empty v-else>
          <EmptyHeader>
            <div class="pi-welcome-icon"><PiFeltAvatar :size="66" /></div>
            <EmptyTitle><h2>{{ homeLabel ? homeLabel + '暂无进行中的 Spec' : '暂无进行中的 Spec' }}</h2></EmptyTitle>
            <EmptyDescription>可从规格管理打开指定 Spec 的 Agent 工作区。</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button as-child variant="outline"><RouterLink to="/specs">打开规格管理</RouterLink></Button>
          </EmptyContent>
        </Empty>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pi-entry-status {
  width: min(480px, calc(100% - 32px));
  margin: clamp(24px, 10vh, 90px) auto 0;
}
</style>
