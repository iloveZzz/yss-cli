<script setup lang="ts">
import { onScopeDispose, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { currentSessionToken, expired } from '@/services/workbench'
import { recoverPrivateDrafts } from '@/services/spec-reader'

type Drafts = Awaited<ReturnType<typeof recoverPrivateDrafts>>['items']
// Keep original drafts in component memory only. No shared snapshot, route,
// autosave, or prefetch should carry them into another session.
const drafts = shallowRef<Drafts>()
const loading = shallowRef(false)
const error = shallowRef(false)
let request: AbortController | undefined
function clear() {
  request?.abort()
  request = undefined
  drafts.value = undefined
  loading.value = false
  error.value = false
}
async function recover() {
  if (expired.value || loading.value) return
  clear()
  const owner = currentSessionToken()
  const controller = new AbortController()
  request = controller
  loading.value = true
  try {
    const result = await recoverPrivateDrafts(controller.signal)
    if (!controller.signal.aborted && owner === currentSessionToken() && !expired.value) drafts.value = result.items
  } catch {
    if (!controller.signal.aborted) error.value = true
  } finally {
    if (request === controller) loading.value = false
  }
}
useRealtimeTopic('team', clear, { includeResync: true })
useEventListener(window, 'offline', clear)
useEventListener(window, 'pagehide', clear)
useEventListener(document, 'visibilitychange', () => { if (document.hidden) clear() })
watch(expired, clear, { flush: 'sync' })
onScopeDispose(clear)
</script>

<template>
  <Card class="platform-section block gap-0 py-0 shadow-none" :aria-busy="loading">
    <div class="section-heading">
      <h2>取回个人旧稿</h2>
      <Button v-if="drafts || loading" variant="outline" type="button" @click="clear">
        {{ loading ? '取消' : '收起' }}
      </Button>
      <Button v-else type="button" variant="outline" :disabled="expired" @click="recover">{{ error ? '重试取回' : '验证身份并取回' }}</Button>
    </div>
    <p class="muted">仅本人可读取和复制能核实归属的旧稿。取回不会修改原稿或规格正文。缺少内容时，请恢复原工程和连接后重试。</p>
    <p v-if="loading" role="status"><LoadingIndicator active />正在核对身份并读取…</p>
    <p v-else-if="error" class="notice warning" role="alert">本次未能取回。请核对身份和连接后重试。</p>
    <p v-else-if="drafts && !drafts.length" role="status" class="mt-2">当前身份下没有可取回的内容。</p>
    <article v-for="draft in drafts" :key="draft.specId" class="mt-3 min-w-0 space-y-1.5 border-t pt-3">
      <h3 class="wrap-anywhere">{{ draft.title || draft.sourcePath || draft.specId }}</h3>
      <p class="text-xs text-muted-foreground wrap-anywhere">{{ draft.sourcePath }} · 规格 {{ draft.specId }} · 修订 {{ draft.revision }}</p>
      <p v-if="draft.base" class="text-xs wrap-anywhere">起草依据 · {{ draft.base }}</p>
      <pre tabindex="0" class="max-h-80 select-text overflow-auto rounded-md bg-muted p-3 font-sans whitespace-pre-wrap wrap-anywhere">{{ draft.text }}</pre>
    </article>
  </Card>
</template>
