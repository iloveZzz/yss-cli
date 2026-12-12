<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { Maximize2, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'

const props = defineProps<{
  title: string
  jobTitle: string
  locked: boolean
  available: boolean
}>()
const open = defineModel<boolean>({ required: true })
const body = useTemplateRef<HTMLElement>('body')
const actions = useTemplateRef<HTMLElement>('actions')

function setOpen(next: boolean) {
  if (!props.locked && (!next || props.available)) open.value = next
}
</script>

<template>
  <section class="platform-section">
    <Dialog :open="open" @update:open="setOpen">
      <div class="section-heading">
        <h2>{{ title }}</h2>
        <div class="inline-actions">
          <slot v-if="!open" name="refresh" />
          <DialogTrigger as-child>
            <Button type="button" variant="outline" :disabled="!available || locked">
              <Maximize2 aria-hidden="true" />全屏审阅
            </Button>
          </DialogTrigger>
        </div>
      </div>
      <DialogContent class="job-review" :show-close-button="false" @interact-outside.prevent>
        <header>
          <div>
            <DialogTitle>审阅成果 · {{ jobTitle }}</DialogTitle>
            <DialogDescription><slot name="context">{{ title }}</slot></DialogDescription>
          </div>
          <div class="review-tools">
            <slot name="refresh" />
            <Button type="button" variant="ghost" size="icon" aria-label="关闭审阅" :disabled="locked" @click="setOpen(false)">
              <X aria-hidden="true" />
            </Button>
          </div>
        </header>
        <div ref="body" class="review-body" role="region" aria-label="文件与接收结果" tabindex="0" />
        <footer>
          <Button type="button" variant="outline" :disabled="locked" @click="setOpen(false)">关闭</Button>
          <div ref="actions" class="review-actions" />
        </footer>
      </DialogContent>
    </Dialog>
    <!-- Move the live controls, preserving the review token, receipt and rebind form. -->
    <Teleport :to="body ?? 'body'" :disabled="!open || !body">
      <slot />
    </Teleport>
    <Teleport :to="actions ?? 'body'" :disabled="!open || !actions">
      <slot name="actions" />
    </Teleport>
  </section>
</template>

<style scoped>
:global(.job-review[data-slot='dialog-content']) {
  --review-gutter: clamp(12px, 2vw, 16px);
  inset: 0;
  translate: none;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
  width: 100%;
  height: 100dvh;
  max-width: none;
  padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  border: 0;
  border-radius: 0;
  background: var(--workbench-glass-pane);
  box-shadow: none;
  overflow: hidden;
}
.job-review header, .job-review footer {
  padding: 12px var(--review-gutter);
  max-height: 25dvh;
  overflow: auto;
  overflow-wrap: anywhere;
}
.job-review header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.job-review header > div { min-width: 0; }
.review-tools {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}
.review-tools :deep(svg) { width: 15px; height: 15px; }
.job-review footer {
  border-top: 1px solid var(--yss-colors-border);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}
.review-actions:empty { display: none; }
.review-actions :deep(.form-actions) { padding: 0; border: 0; }
.review-body {
  min-width: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0 var(--review-gutter) 16px;
  scroll-padding: 16px;
}
.review-body:focus-visible { outline-offset: -2px; }
@media (width < 720px), (pointer: coarse) {
  .job-review :is(footer, .review-tools) :deep(button) { min-block-size: 44px; min-inline-size: 44px; }
}
</style>
