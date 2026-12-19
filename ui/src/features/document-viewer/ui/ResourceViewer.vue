<script setup lang="ts">
import { Alert } from '@/components/ui/alert'
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import DockedModalDialog from '@/components/DockedModalDialog.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import SourcePreview from './SourcePreview.vue'
import { prepareAgentPreview } from '@/services/workbench-agent'
import { errorMessage, preparePreview } from '@/services/workbench'
const props = defineProps<{
  specId: string
  sourcePath: string
  label?: string
  specLayout?: boolean
  runId?: string
  jobId?: string
  refreshKey?: string | number | null
}>()
const body = useTemplateRef<HTMLElement>('body')
const target = defineModel<{ path: string; fragment: string } | null>({ required: true })
const open = computed({
  get: () => !!target.value,
  set: (value) => {
    if (!value) target.value = null
  }
})
const markdown = computed(() => /\.(md|markdown)$/i.test(target.value?.path ?? ''))
const title = computed(() => props.label || target.value?.path.split('/').at(-1) || '关联内容')
const url = shallowRef('')
const error = shallowRef('')
const loading = shallowRef(false)
const frameLoading = shallowRef(false)
const previewLoading = computed(() => loading.value || frameLoading.value)
const retry = shallowRef(0)
watch(
  () => [props.specId, props.runId, props.jobId, props.refreshKey, target.value?.path, target.value?.fragment, retry.value],
  async (_next, _old, cleanup) => {
    url.value = ''
    frameLoading.value = false
    error.value = ''
    loading.value = false
    if (!target.value || markdown.value) return
    const controller = new AbortController()
    cleanup(() => controller.abort())
    loading.value = true
    try {
      const result = props.runId
        ? await prepareAgentPreview(props.runId, props.specId, target.value.path, controller.signal, props.jobId)
        : await preparePreview(props.specId, target.value.path, controller.signal)
      if (!controller.signal.aborted) {
        const parsed = new URL(result.url)
        if (
          parsed.protocol !== 'http:' ||
          parsed.hostname !== '127.0.0.1' ||
          parsed.origin === location.origin ||
          parsed.username ||
          parsed.password
        )
          throw new Error('预览地址没有与工作台隔离，已阻止加载。')
        // The isolated URL identifies the authorized file. Only the HTML
        // fragment is client-side state, e.g. the original demo branch.
        if (target.value?.fragment && /\.html?$/i.test(target.value.path)) parsed.hash = target.value.fragment
        frameLoading.value = true
        url.value = parsed.href
      }
    } catch (e) {
      if (!controller.signal.aborted) error.value = errorMessage(e)
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  },
  { immediate: true }
)

function frameLoaded(event: Event) {
  const frame = event.currentTarget as HTMLIFrameElement
  if (frame.src === url.value) frameLoading.value = false
}
</script>
<template>
  <DockedModalDialog v-model="open" :title="title">
    <div v-if="target" ref="body" class="resource-body" :class="{ 'prototype-body': !markdown && !!url }">
      <SourcePreview
        v-if="markdown"
        :embedded="!specLayout"
        :scroll-container="specLayout ? body : undefined"
        :spec-id="specId"
        :source-path="sourcePath"
        :run-id="runId"
        :job-id="jobId"
        :refresh-key="refreshKey"
        :document-path="target.path"
        :fragment="target.fragment"
        @navigate="(path, fragment) => (target = { path, fragment })"
        @position="
          (fragment) => {
            if (target) target = { ...target, fragment }
          }
        "
      />
      <template v-else>
        <LoadingSkeleton v-if="previewLoading" variant="detail" :rows="4" label="正在加载原型…" class="preview-status" />
        <div v-if="error" class="preview-status">
          <Alert role="alert" class="notice warning">
            <p>{{ error }}</p>
            <Button variant="outline" class="w-fit" :disabled="loading" @click="retry++">重新读取</Button>
          </Alert>
        </div>
        <iframe
          v-if="url"
          :key="url"
          :src="url"
          :class="{ 'frame-loading': frameLoading }"
          :aria-hidden="frameLoading ? true : undefined"
          :tabindex="frameLoading ? -1 : undefined"
          @load="frameLoaded"
          :title="`原型预览：${target.path}`"
          sandbox="allow-scripts allow-same-origin allow-forms allow-modals"
          referrerpolicy="no-referrer"
          class="prototype-frame"
        />
      </template>
    </div>
  </DockedModalDialog>
</template>
<style scoped>
.resource-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  background: white;
}
.prototype-body {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.preview-status {
  padding: 24px;
}
.prototype-frame {
  display: block;
  flex: 1;
  width: 100%;
  height: 100%;
  min-height: 0;
  border: 0;
  background: white;
}
.frame-loading {
  position: absolute;
  visibility: hidden;
  pointer-events: none;
}
</style>
