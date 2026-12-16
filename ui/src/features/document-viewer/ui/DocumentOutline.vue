<script setup lang="ts">
import { layoutRect } from '@/lib/layout-geometry'
import { ChevronDown, List } from '@lucide/vue'
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'

const props = defineProps<{
  headings: { id: string; title: string; level: number }[]
  current: string
}>()
const emit = defineEmits<{ select: [id: string] }>()
const open = shallowRef(false)
const id = useId()
const list = useTemplateRef<HTMLUListElement>('list')
const firstLevel = computed(() => props.headings.reduce((level, heading) => Math.min(level, heading.level), 6))

watch([() => props.current, open], () => {
  const viewport = list.value
  const current = viewport?.querySelector<HTMLElement>('[aria-current="location"]')
  if (!viewport?.clientHeight || !current) return
  const bounds = layoutRect(viewport)
  const item = layoutRect(current)
  if (item.bottom > bounds.bottom) viewport.scrollTop += item.bottom - bounds.bottom + 5
  else if (item.top < bounds.top) viewport.scrollTop += item.top - bounds.top - 5
}, { flush: 'post', immediate: true })

function select(id: string) {
  open.value = false
  emit('select', id)
}
</script>

<template>
  <div class="document-outline">
    <Button
      type="button"
      variant="ghost"
      class="outline-toggle"
      :aria-expanded="open"
      :aria-controls="id"
      @click="open = !open"
    >
      <List :size="15" aria-hidden="true" />
      章节目录
      <ChevronDown :size="14" aria-hidden="true" :class="{ 'rotate-180': open }" />
    </Button>
    <nav :id="id" aria-label="章节目录" class="outline-navigation" :class="{ 'outline-open': open }">
      <p class="outline-title" aria-hidden="true">章节目录</p>
      <ul ref="list" v-scroll-edges class="outline-list scroll-fade-y">
        <li v-for="heading in headings" :key="heading.id">
          <Button
            type="button"
            variant="ghost"
            class="outline-link"
            :data-depth="Math.min(2, heading.level - firstLevel)"
            :aria-current="heading.id === current ? 'location' : undefined"
            @click="select(heading.id)"
          >
            {{ heading.title }}
          </Button>
        </li>
      </ul>
    </nav>
  </div>
</template>

<style scoped>
.document-outline {
  min-inline-size: 0;
  background: var(--brand-color-bg-layout);
  border: 1px solid var(--yss-colors-border);
  border-radius: var(--brand-border-radius);
}
.outline-toggle {
  justify-content: flex-start;
  inline-size: 100%;
  min-block-size: var(--yss-control-min-height);
}
.outline-toggle > :last-child {
  margin-inline-start: auto;
}
.outline-navigation {
  display: none;
}
.outline-open {
  display: block;
}
.outline-title {
  display: none;
}
.outline-list {
  display: grid;
  gap: 2px;
  max-block-size: min(22rem, 50dvh);
  overflow: auto;
  margin: 0;
  padding: 5px;
}
.outline-list > li {
  min-inline-size: 0;
}
.outline-list .outline-link[data-slot='button'] {
  justify-content: flex-start;
  inline-size: 100%;
  height: auto;
  block-size: auto;
  min-height: var(--yss-control-min-height);
  min-block-size: var(--yss-control-min-height);
  padding: 6px 9px;
  color: var(--brand-color-text-secondary);
  line-height: 1.45;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: start;
}
.outline-link[data-depth='1'] { padding-inline-start: 17px; }
.outline-link[data-depth='2'] { padding-inline-start: 25px; }
.outline-link[aria-current='location'] {
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control-active);
  font-weight: 650;
}
.outline-link:focus-visible { outline-offset: -2px; }
@media (prefers-reduced-motion: no-preference) {
  .outline-toggle > :last-child {
    transition: rotate var(--workbench-motion-fast) var(--workbench-motion-ease);
  }
  @container spec-reader (width < 900px) {
    .outline-open {
      animation: workbench-fade-in var(--workbench-motion-fast) var(--workbench-motion-ease);
    }
  }
}
@container spec-reader (width >= 900px) {
  .document-outline {
    align-self: start;
    position: sticky;
    inset-block-start: 16px;
    grid-area: outline;
    border: 0;
    border-inline-start: 1px solid var(--yss-colors-border);
    border-radius: 0;
    background: transparent;
    padding-inline-start: 12px;
  }
  .outline-title {
    display: block;
    margin: 0 0 6px;
    padding-inline-start: 14px;
    color: var(--brand-color-text);
    font-size: 12px;
    font-weight: 650;
  }
  .outline-toggle { display: none; }
  .outline-navigation { display: block; }
  .outline-list { max-block-size: min(33rem, 71dvh); }
  .outline-list .outline-link[data-slot='button'] {
    min-height: 28px;
    min-block-size: 28px;
    padding: 5px 9px;
    font-size: 12px;
  }
}
</style>
