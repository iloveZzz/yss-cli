<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, onBeforeUnmount, reactive, shallowRef } from 'vue'
import {
  ArrowRight,
  ArrowUpRight,
  Calendar,
  Check,
  ChevronRight,
  CircleCheck,
  Copy,
  Eye,
  FileText,
  GitCommitHorizontal,
  MessageSquare,
  User
} from '@lucide/vue'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import type { ChangeEvent, Stage } from '@/services/workbench'
import {
  groupHistoryByDate,
  type HistoryCategory,
  type HistoryEventPresentation,
  type HistoryLinkAction
} from '@/services/workbench-history'

const props = withDefaults(
  defineProps<{
    events: readonly ChangeEvent[]
    emptyText?: string
  }>(),
  {
    emptyText: '暂无个人变更记录，接入前过程尚未记录。'
  }
)

const emit = defineEmits<{
  openQuestion: [questionId: string]
  openConfirmation: []
  openLifecycle: [stage?: Stage | null]
}>()

const specEvents = computed(() => props.events.filter((event) => !event.taskId))
const dateGroups = computed(() => groupHistoryByDate(specEvents.value))

const expandedTexts = reactive<Record<string, boolean>>({})
const expandedRaw = reactive<Record<string, boolean>>({})
const copiedKey = shallowRef('')
let copiedTimer: ReturnType<typeof setTimeout> | undefined

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})

function isLongText(text: string): boolean {
  return text.length > 120 || text.split('\n').length > 2
}

function toggleText(id: string) {
  expandedTexts[id] = !expandedTexts[id]
}

function toggleRaw(id: string) {
  expandedRaw[id] = !expandedRaw[id]
}

async function copyBadgeValue(key: string, value: string) {
  try {
    await navigator.clipboard.writeText(value)
    copiedKey.value = key
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = ''
    }, 1600)
  } catch {
    // Clipboard access may be unavailable in restricted contexts.
  }
}

function triggerLink(action: HistoryLinkAction) {
  if (action.kind === 'question') emit('openQuestion', action.questionId)
  else if (action.kind === 'confirmation') emit('openConfirmation')
  else emit('openLifecycle', action.stage)
}

function hasCardBody(event: HistoryEventPresentation): boolean {
  return Boolean(event.primaryText || event.metaItems.length || event.diffs.length)
}

function categoryIcon(category: HistoryCategory) {
  if (category === 'confirmation') return CircleCheck
  if (category === 'question') return MessageSquare
  if (category === 'lifecycle') return GitCommitHorizontal
  if (category === 'visit') return Eye
  return FileText
}
</script>

<template>
  <div v-if="dateGroups.length" class="history-timeline">
    <section
      v-for="group in dateGroups"
      :key="group.key"
      class="history-day-group"
      :aria-label="group.label"
    >
      <header class="history-day-header">
        <span class="history-day-pill">
          <Calendar class="size-3.5 shrink-0" aria-hidden="true" />
          <span>{{ group.label }}</span>
          <span class="history-day-count">{{ group.events.length }} 条</span>
        </span>
        <span class="history-day-rule" aria-hidden="true" />
      </header>

      <ol class="history-day-list">
        <li
          v-for="(event, index) in group.events"
          :key="event.id"
          class="history-entry"
          :data-category="event.category"
          :data-last="index === group.events.length - 1 ? 'true' : undefined"
        >
          <div class="history-rail" aria-hidden="true">
            <span class="history-node" :data-tone="event.categoryTone">
              <component :is="categoryIcon(event.category)" class="size-3.5" />
            </span>
            <span v-if="index < group.events.length - 1" class="history-line" />
          </div>

          <article class="history-card" :data-category="event.category">
            <header class="history-card-head">
              <div class="history-card-title-row">
                <strong class="history-card-title">{{ event.title }}</strong>

                <template v-for="(badge, badgeIndex) in event.badges" :key="badgeIndex">
                  <button
                    v-if="badge.copyValue"
                    type="button"
                    class="history-chip history-chip-copy"
                    :data-tone="badge.tone ?? 'neutral'"
                    :title="badge.title"
                    @click="copyBadgeValue(`${event.id}-${badgeIndex}`, badge.copyValue)"
                  >
                    <span v-if="badge.label" class="history-chip-label">{{ badge.label }}</span>
                    <span :class="{ 'history-mono': badge.mono }">{{ badge.value }}</span>
                    <Check
                      v-if="copiedKey === `${event.id}-${badgeIndex}`"
                      class="size-3 shrink-0"
                      aria-hidden="true"
                    />
                    <Copy v-else class="size-3 shrink-0 opacity-75" aria-hidden="true" />
                    <span v-if="copiedKey === `${event.id}-${badgeIndex}`" class="sr-only">
                      已复制
                    </span>
                  </button>
                  <span
                    v-else
                    class="history-chip"
                    :data-tone="badge.tone ?? 'neutral'"
                    :title="badge.title"
                  >
                    <span v-if="badge.label" class="history-chip-label">{{ badge.label }}</span>
                    <span :class="{ 'history-mono': badge.mono }">{{ badge.value }}</span>
                  </span>
                </template>
              </div>

              <div class="history-card-meta-right">
                <span v-if="event.actor" class="history-actor" :title="`操作者：${event.actor}`">
                  <User class="size-3 shrink-0" aria-hidden="true" />
                  <span>{{ event.actor }}</span>
                </span>
                <time class="history-time" :datetime="event.at" :title="event.fullTimeText">
                  {{ event.timeText }}
                </time>
                <button
                  v-if="event.linkAction"
                  type="button"
                  class="history-jump-link"
                  @click="triggerLink(event.linkAction)"
                >
                  <span>{{ event.linkAction.label }}</span>
                  <ArrowUpRight class="size-3 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </header>

            <div v-if="hasCardBody(event)" class="history-card-body">
              <div
                v-if="event.primaryText"
                class="history-callout"
                :data-tone="event.primaryText.tone ?? 'default'"
              >
                <div class="history-callout-head">
                  <span class="history-callout-label">{{ event.primaryText.label }}</span>
                  <button
                    v-if="isLongText(event.primaryText.text)"
                    type="button"
                    class="history-expand-btn"
                    :aria-expanded="Boolean(expandedTexts[event.id])"
                    @click="toggleText(event.id)"
                  >
                    {{ expandedTexts[event.id] ? '收起' : '展开全文' }}
                  </button>
                </div>
                <MarkdownReading
                  v-if="isLongText(event.primaryText.text) && !expandedTexts[event.id]"
                  class="history-callout-text history-clamped" mode="summary" :source="event.primaryText.text"
                />
                <MarkdownReading v-else class="history-callout-text" :source="event.primaryText.text" />
              </div>

              <dl v-if="event.metaItems.length" class="history-meta-grid">
                <div v-for="item in event.metaItems" :key="item.label" class="history-meta-row">
                  <dt>{{ item.label }}</dt>
                  <dd :class="{ 'history-mono': item.mono }">{{ item.value }}</dd>
                </div>
              </dl>

              <ul v-if="event.diffs.length" class="history-diff-list">
                <li v-for="diff in event.diffs" :key="diff.field" class="history-diff-row">
                  <span class="history-diff-label">{{ diff.label }}</span>
                  <div class="history-diff-value">
                    <template v-if="diff.kind === 'status'">
                      <span
                        v-if="!diff.isAdded && diff.before"
                        class="history-status-pill history-status-old"
                        :data-tone="diff.beforeTone ?? 'neutral'"
                      >
                        <span class="history-status-dot" aria-hidden="true" />
                        {{ diff.before }}
                      </span>
                      <ArrowRight
                        v-if="!diff.isAdded && diff.before && !diff.isRemoved && diff.after"
                        class="size-3.5 shrink-0 text-[#8a919e]"
                        aria-label="改为"
                      />
                      <span
                        v-if="!diff.isRemoved && diff.after"
                        class="history-status-pill"
                        :data-tone="diff.afterTone ?? 'neutral'"
                      >
                        <span class="history-status-dot" aria-hidden="true" />
                        {{ diff.after }}
                      </span>
                      <span v-else class="history-diff-cleared">已清空</span>
                    </template>

                    <template v-else>
                      <template v-if="diff.isAdded">
                        <span class="history-diff-added">{{ diff.after }}</span>
                      </template>
                      <template v-else-if="diff.isRemoved">
                        <span class="history-diff-removed">{{ diff.before }}</span>
                        <span class="history-diff-cleared">已清空</span>
                      </template>
                      <template v-else>
                        <span class="history-diff-removed">{{ diff.before }}</span>
                        <ArrowRight class="size-3.5 shrink-0 text-[#8a919e]" aria-label="改为" />
                        <span class="history-diff-added">{{ diff.after }}</span>
                      </template>
                    </template>
                  </div>
                </li>
              </ul>
            </div>

            <footer v-if="event.rawFields.length" class="history-card-foot">
              <button
                type="button"
                class="history-raw-toggle"
                :aria-expanded="Boolean(expandedRaw[event.id])"
                @click="toggleRaw(event.id)"
              >
                <ChevronRight
                  class="size-3.5 shrink-0 transition-transform"
                  :class="{ 'rotate-90': expandedRaw[event.id] }"
                  aria-hidden="true"
                />
                <span>原始字段（{{ event.rawFields.length }} 项）</span>
              </button>

              <dl v-if="expandedRaw[event.id]" class="history-raw-table">
                <div v-for="raw in event.rawFields" :key="raw.field" class="history-raw-row">
                  <dt :title="raw.field">{{ raw.label }}</dt>
                  <dd :class="{ 'history-mono': raw.mono }">
                    <span class="history-raw-before">{{ raw.before }}</span>
                    <span class="history-raw-arrow" aria-label="改为">→</span>
                    <span class="history-raw-after">{{ raw.after }}</span>
                  </dd>
                </div>
              </dl>
            </footer>
          </article>
        </li>
      </ol>
    </section>
  </div>

  <Empty v-else class="border-0 py-10">
    <EmptyDescription>{{ emptyText }}</EmptyDescription>
    <slot name="empty-action" />
  </Empty>
</template>

<style scoped>
.history-timeline {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 18px 22px 22px;
  max-width: 960px;
}

.history-day-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.history-day-header {
  display: flex;
  align-items: center;
  gap: 10px;
}

.history-day-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  background: #f1f4f9;
  border: 1px solid #e3e8f0;
  color: #464e5c;
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}

.history-day-count {
  color: var(--brand-color-text-secondary);
  font-weight: 500;
}

.history-day-rule {
  flex: 1;
  height: 1px;
  background: linear-gradient(90deg, #e7ebf1, transparent);
}

.history-day-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.history-entry {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  gap: 12px;
  padding-bottom: 12px;
}

.history-entry[data-last='true'] {
  padding-bottom: 0;
}

.history-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 10px;
}

.history-node {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 1px solid #dce2ec;
  background: #f7f9fc;
  color: #5b6472;
  flex-shrink: 0;
}

.history-node[data-tone='emerald'] {
  background: #ecfdf5;
  border-color: #bcebd3;
  color: #15803d;
}

.history-node[data-tone='blue'] {
  background: #eff6ff;
  border-color: #c3dcfe;
  color: #2563eb;
}

.history-node[data-tone='violet'] {
  background: #f5f3ff;
  border-color: #dcd4fe;
  color: #6d28d9;
}

.history-node[data-tone='slate'] {
  background: #f4f6fa;
  border-color: #dbe1ea;
  color: #475569;
}

.history-node[data-tone='muted'] {
  background: #f7f8fa;
  border-color: #e4e7ec;
  color: #858d99;
}

.history-line {
  width: 1.5px;
  flex: 1;
  min-height: 16px;
  margin-top: 6px;
  background: #e4e8f0;
}

.history-card {
  min-width: 0;
  border: 1px solid #e6e9ef;
  border-radius: 10px;
  background: var(--workbench-glass-card, #fff);
  padding: 12px 15px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: border-color var(--workbench-motion-fast, 130ms) ease;
}

.history-card:hover {
  border-color: #d2d9e6;
}

.history-card[data-category='visit'] {
  background: #fafbfc;
  border-style: dashed;
  padding: 9px 14px;
  gap: 6px;
}

.history-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
}

.history-card-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}

.history-card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--yss-colors-text-title, #171a20);
  line-height: 1.4;
}

.history-card[data-category='visit'] .history-card-title {
  font-weight: 500;
  color: var(--brand-color-text-secondary);
}

.history-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 6px;
  font-size: 11px;
  line-height: 1.5;
  font-weight: 500;
  border: 1px solid #e2e6ee;
  background: #f5f7fa;
  color: #4b5563;
}

.history-chip[data-tone='emerald'] {
  background: #ecfdf5;
  border-color: #c2edd6;
  color: #166534;
}

.history-chip[data-tone='blue'] {
  background: #eff6ff;
  border-color: #c7defe;
  color: #1d4ed8;
}

.history-chip[data-tone='amber'] {
  background: #fffbeb;
  border-color: #f6dc9f;
  color: #92400e;
}

.history-chip[data-tone='violet'] {
  background: #f5f3ff;
  border-color: #ddd6fe;
  color: #5b21b6;
}

.history-chip[data-tone='rose'] {
  background: #fff1f2;
  border-color: #fecdd3;
  color: #be123c;
}

.history-chip-label {
  opacity: 0.72;
}

.history-chip-copy {
  cursor: pointer;
  transition: filter var(--workbench-motion-fast, 130ms) ease;
}

.history-chip-copy:hover {
  filter: brightness(0.96);
}

.history-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.history-card-meta-right {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
  margin-left: auto;
  font-size: 11.5px;
  color: var(--brand-color-text-secondary);
}

.history-actor {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-time {
  font-variant-numeric: tabular-nums;
  color: #7c8491;
  white-space: nowrap;
}

.history-jump-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 0;
  background: transparent;
  color: var(--yss-color-primary-control, #3e6ae1);
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color var(--workbench-motion-fast, 130ms) ease;
}

.history-jump-link:hover {
  background: var(--yss-colors-primary-bg, #edf2ff);
}

.history-card-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.history-callout {
  border-radius: 8px;
  background: #f7f9fc;
  border: 1px solid #edf0f5;
  padding: 9px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.history-callout[data-tone='amber'] {
  background: #fffcf4;
  border-color: #f3e4c3;
}

.history-callout-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.history-callout-label {
  font-size: 11px;
  font-weight: 600;
  color: #68717f;
}

.history-expand-btn {
  border: 0;
  background: none;
  padding: 0;
  color: var(--yss-color-primary-control, #3e6ae1);
  font-size: 11.5px;
  font-weight: 500;
}

.history-expand-btn:hover {
  text-decoration: underline;
}

.history-callout-text {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: #2b3039;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.history-clamped {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.history-meta-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 6px 16px;
}

.history-meta-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
}

.history-meta-row dt {
  color: var(--brand-color-text-secondary);
  flex-shrink: 0;
}

.history-meta-row dd {
  margin: 0;
  color: var(--brand-color-text);
  overflow-wrap: anywhere;
}

.history-diff-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.history-diff-row {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  align-items: baseline;
  gap: 8px 10px;
  font-size: 12.5px;
}

.history-diff-label {
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}

.history-diff-value {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.history-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  background: #f1f3f7;
  color: #4b5563;
}

.history-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #9ca3af;
}

.history-status-pill[data-tone='emerald'] {
  background: #ecfdf5;
  color: #166534;
}

.history-status-pill[data-tone='emerald'] .history-status-dot {
  background: #22c55e;
}

.history-status-pill[data-tone='blue'] {
  background: #eff6ff;
  color: #1d4ed8;
}

.history-status-pill[data-tone='blue'] .history-status-dot {
  background: #3e6ae1;
}

.history-status-pill[data-tone='amber'] {
  background: #fffbeb;
  color: #92400e;
}

.history-status-pill[data-tone='amber'] .history-status-dot {
  background: #d97706;
}

.history-status-pill[data-tone='violet'] {
  background: #f5f3ff;
  color: #5b21b6;
}

.history-status-pill[data-tone='violet'] .history-status-dot {
  background: #7c3aed;
}

.history-status-pill[data-tone='rose'] {
  background: #fff1f2;
  color: #be123c;
}

.history-status-pill[data-tone='rose'] .history-status-dot {
  background: #e11d48;
}

.history-status-old {
  opacity: 0.72;
}

.history-diff-removed {
  padding: 1px 6px;
  border-radius: 5px;
  background: #f6f7f9;
  color: #7c8491;
  text-decoration: line-through;
  white-space: pre-wrap;
}

.history-diff-added {
  padding: 1px 7px;
  border-radius: 5px;
  background: #eef4ff;
  color: #1e3a8a;
  white-space: pre-wrap;
}

.history-diff-cleared {
  font-size: 11.5px;
  color: #8a919e;
  font-style: italic;
}

.history-card-foot {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid #f0f2f6;
}

.history-raw-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
  border: 0;
  background: none;
  padding: 1px 2px;
  color: #747c8a;
  font-size: 11.5px;
}

.history-raw-toggle:hover {
  color: var(--brand-color-text);
}

.history-raw-table {
  margin: 0;
  padding: 9px 11px;
  border-radius: 8px;
  border: 1px solid #ebeef4;
  background: #f9fafc;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 11.5px;
}

.history-raw-row {
  display: grid;
  grid-template-columns: 108px minmax(0, 1fr);
  gap: 8px;
  align-items: baseline;
}

.history-raw-row dt {
  color: #6b7280;
}

.history-raw-row dd {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.history-raw-before {
  color: #8a919e;
}

.history-raw-arrow {
  margin: 0 5px;
  color: #a1a8b5;
}

.history-raw-after {
  color: #2b3039;
}

@media (max-width: 720px) {
  .history-timeline {
    padding: 14px 12px 18px;
  }

  .history-entry {
    grid-template-columns: 22px minmax(0, 1fr);
    gap: 8px;
  }

  .history-node {
    width: 22px;
    height: 22px;
  }

  .history-diff-row,
  .history-raw-row {
    grid-template-columns: 1fr;
    gap: 3px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .history-card,
  .history-chip-copy,
  .history-jump-link {
    transition: none;
  }
}
</style>
