<script lang="ts">
import { defineAsyncComponent, h, inject, type FunctionalComponent, type InjectionKey } from 'vue'
import { MarkdownRender, setCustomComponents } from 'markstream-vue'
import type { ImageNode, LinkNode, MathInlineNode, MathBlockNode, ParsedNode } from 'stream-markdown-parser'
import { isWebLink } from '@/domains/markdown'
import { citationToken } from '@/domains/markdown'
import { assistantMarkdownScope, citationNumber, type AssistantFenceNode } from '../model/assistant-markdown'
import AssistantCodeBlock from './AssistantCodeBlock.vue'
import AssistantChart from './AssistantChart.vue'
import AssistantCanvasCard from './AssistantCanvasCard.vue'
import AssistantControlledImage from './AssistantControlledImage.vue'
import AssistantMath from './AssistantMath.vue'
import AssistantMarkdownTable from './AssistantMarkdownTable.vue'
import { assistantUiUnavailable } from '../model/assistant-ui-markdown'
import { assistantCanvasContextKey, assistantMediaContextKey } from '../model/assistant-visual-host'
import type { BotCanvasSnapshot } from '@/services/workbench-bots'

export { createAssistantMarkdown } from '../model/assistant-markdown'

const AssistantLink: FunctionalComponent<{ node: LinkNode }> = ({ node }) => {
  const children = node.children.length
    ? h(MarkdownRender, { nodes: node.children, customId: assistantMarkdownScope, renderAsFragment: true, domMode: 'minimal', htmlPolicy: 'escape', typewriter: false })
    : node.text
  const attrs = !node.loading && isWebLink(node.href)
    ? { href: node.href, target: '_blank', rel: 'noopener noreferrer', title: node.title ?? undefined }
    : null
  return h(attrs ? 'a' : 'span', attrs, [children])
}
const AssistantImage: FunctionalComponent<{ node: ImageNode }> = ({ node }) =>
  h(AssistantControlledImage, { node })
const AssistantCitation: FunctionalComponent<{ node: { type: string; meta?: unknown } }> = ({ node }) => {
  const number = citationNumber(node)
  if (number === undefined) return null
  return h('button', {
    type: 'button', class: 'pi-inline-citation', 'data-assistant-citation': number, 'aria-label': `查看来源 ${number}`,
  }, `[${number}]`)
}
const AssistantA2ui = defineAsyncComponent({
  loader: () => import('./AssistantA2ui.vue'),
  errorComponent: { render: () => h('p', { class: 'muted', role: 'status' }, assistantUiUnavailable) },
})
type AssistantUiControls = { enabled: boolean; streaming: boolean; owner?: string; append?: (text: string) => Promise<boolean> }
const assistantUiKey: InjectionKey<AssistantUiControls> = Symbol('assistant-ui')

const AssistantFence: FunctionalComponent<{ node: AssistantFenceNode }> = ({ node }) => {
  if (node.closedRichFence === 'chart') return h(AssistantChart, { code: node.code })
  if (node.canvasFence) {
    return h(AssistantCanvasCard, { code: node.code, meta: node.canvasFence })
  }
  const controls = inject(assistantUiKey)
  if (controls?.enabled && node.language.trim().toLowerCase() === 'a2ui') {
    if (node.closedRichFence === 'a2ui' || (node.assistantUiClosesAtEof && !controls.streaming)) {
      const start = node.sourceMap?.startLine
      const selectionKey = controls.owner && start !== undefined ? `${controls.owner}:${start}` : undefined
      return h(AssistantA2ui, { content: node.code, interactive: !!controls.append, append: controls.append, selectionKey })
    }
    return h('p', { class: 'muted', role: 'status' }, controls.streaming ? '正在接收卡片…' : assistantUiUnavailable)
  }
  return h(AssistantCodeBlock, { code: node.code, language: node.language, diagram: node.closedRichFence === 'mermaid' })
}
const AssistantFormula: FunctionalComponent<{ node: MathInlineNode | MathBlockNode }> = ({ node }) => {
  const delimiter = node.type === 'math_block' ? '$$' : '$'
  if (node.markup !== delimiter) return node.raw
  if (node.loading) return node.raw.endsWith(delimiter) ? node.raw.slice(0, -delimiter.length) : node.raw
  return h(AssistantMath, { expression: node.content, raw: node.raw, display: node.type === 'math_block' })
}

setCustomComponents(assistantMarkdownScope, {
  [citationToken]: AssistantCitation,
  code_block: AssistantFence,
  mermaid: AssistantFence,
  chart: AssistantFence,
  math_inline: AssistantFormula,
  math_block: AssistantFormula,
  table: AssistantMarkdownTable,
  link: AssistantLink,
  image: AssistantImage,
})
</script>

<script setup lang="ts">
import { computed, provide, shallowRef, watch } from 'vue'
import DeferredMarkdownBlock from './DeferredMarkdownBlock.vue'
import type { ListNode, TextNode } from 'stream-markdown-parser'
import { splitFadeTailTokens } from '../model/paced-text'

const props = defineProps<{
  nodes: ParsedNode[]
  botHistory?: boolean
  sourceLength?: number
  streaming?: boolean
  /** Length of the freshly revealed tail slice eligible for gentle CSS fade-in. */
  fadeTailLength?: number
  assistantUi?: boolean
  assistantUiOwner?: string
  appendAssistantUi?: (text: string) => Promise<boolean>
  allowCanvas?: boolean
  conversationId?: string
  readOnlyDsh?: boolean
  roundId?: string
  assistantName?: string
  roundCanvases?: readonly BotCanvasSnapshot[]
  latestVersionByLogical?: Readonly<Record<string, number>>
}>()

// Keep the live blocks mounted through completion so a focused card stays usable.
const liveBlocks = shallowRef(props.streaming === true)
watch(() => props.streaming, (streaming) => { if (streaming) liveBlocks.value = true })
const singleNodes = new WeakMap<ParsedNode, ParsedNode[]>()
const history = computed(() => props.botHistory && !liveBlocks.value)
const batch = computed(() => history.value && ((props.sourceLength ?? 0) > 8000 || props.nodes.length > 80))
type Block = { nodes?: ParsedNode[]; text?: string; fence?: AssistantFenceNode; defer?: boolean }
const historyBlocks = computed<Block[]>(() => {
  if (!history.value) return [{ nodes: props.nodes }]
  const chunks: Block[] = []
  let group: ParsedNode[] = []
  const flush = () => {
    if (group.length) chunks.push({ nodes: group })
    group = []
  }
  for (const node of props.nodes) {
    if (node.type === 'list' && 'items' in node && Array.isArray(node.items) && node.items.length > 64) {
      flush()
      const list = node as ListNode
      for (let i = 0; i < list.items.length; i += 32) {
        const part = { ...list, items: list.items.slice(i, i + 32) }
        if (part.ordered) part.start = (list.start ?? 1) + i
        chunks.push({ nodes: [part] })
      }
    } else if ((node.type === 'code_block' || node.type === 'table') && node.raw.length > 2000) {
      flush()
      chunks.push({ nodes: [node], defer: true })
    } else {
      group.push(node)
    }
  }
  flush()
  return chunks
})
const shown = shallowRef(1)
watch(historyBlocks, (chunks, _, cleanup) => {
  shown.value = 1
  if (chunks.length < 2) return
  let frame = requestAnimationFrame(advance)
  function advance() {
    shown.value++
    if (shown.value < chunks.length) frame = requestAnimationFrame(advance)
  }
  cleanup(() => cancelAnimationFrame(frame))
}, { immediate: true })
const blocks = computed<Block[]>(() => {
  if (!liveBlocks.value) return historyBlocks.value.slice(0, shown.value)
  return props.nodes.map((node) => {
    if (node.type === 'code_block' || node.type === 'mermaid' || node.type === 'chart') {
      return { fence: node as AssistantFenceNode }
    }
    // Plain paragraphs update directly with Vue and receive gentle tail fade + inline caret.
    if (node.type === 'paragraph' && !('maybeCheckbox' in node && node.maybeCheckbox) && Array.isArray(node.children) &&
        node.children.every(child => child.type === 'text' && !child.center && typeof child.content === 'string')) {
      return { text: (node.children as TextNode[]).map(child => child.content).join('') }
    }
    let nodes = singleNodes.get(node)
    if (!nodes) {
      nodes = [node]
      singleNodes.set(node, nodes)
    }
    return { nodes }
  })
})

function tailTokens(text: string) {
  if (!props.streaming) return { stable: text, tokens: [] }
  return splitFadeTailTokens(text, props.fadeTailLength ?? 0)
}

provide(assistantUiKey, {
  get enabled() { return props.assistantUi === true },
  get streaming() { return props.streaming === true },
  get owner() { return props.assistantUiOwner },
  get append() { return props.appendAssistantUi },
})
provide(assistantCanvasContextKey, {
  get enabled() { return props.allowCanvas === true },
  get streaming() { return props.streaming === true },
  get roundId() { return props.roundId },
  get assistantName() { return props.assistantName },
  get roundCanvases() { return props.roundCanvases ?? [] },
  get latestVersionByLogical() { return props.latestVersionByLogical ?? {} },
})
provide(assistantMediaContextKey, {
  get conversationId() { return props.conversationId },
  get roundId() { return props.roundId },
  get readOnlyDsh() { return props.readOnlyDsh === true },
})
</script>

<template>
  <div :class="[liveBlocks ? 'markstream-vue' : undefined, streaming ? 'assistant-markdown-streaming' : undefined]">
    <template v-for="(block, index) in blocks" :key="index">
      <p v-if="block.text !== undefined" class="paragraph-node">
        <template v-if="streaming && index === blocks.length - 1">
          <template v-if="tailTokens(block.text).tokens.length">
            {{ tailTokens(block.text).stable }}<span
              v-for="token in tailTokens(block.text).tokens"
              :key="token.key"
              class="assistant-fade-word"
            >{{ token.text }}</span>
          </template>
          <template v-else>{{ block.text }}</template>
          <span class="assistant-stream-caret" aria-hidden="true" />
        </template>
        <template v-else>{{ block.text }}</template>
      </p>
      <AssistantFence v-else-if="block.fence" :node="block.fence" />
      <component
        :is="block.defer ? DeferredMarkdownBlock : 'div'"
        v-else
        class="assistant-markdown-block"
        :class="streaming && index === blocks.length - 1 ? 'assistant-markdown-tail-block' : undefined"
      >
        <MarkdownRender
          :nodes="block.nodes"
          :custom-id="assistantMarkdownScope"
          :final="!streaming"
          mode="chat"
          dom-mode="minimal"
          html-policy="escape"
          :typewriter="false"
          :smooth-streaming="false"
          :render-as-fragment="liveBlocks"
          :index-key="liveBlocks ? `${assistantUiOwner ?? 'reply'}:${index}` : undefined"
          :batch-rendering="batch"
          :initial-render-batch-size="12"
          :render-batch-size="12"
          :render-batch-budget-ms="6"
          :defer-nodes-until-visible="false"
          :node-virtual="false"
          :max-live-nodes="0"
          :fade="false"
          :show-tooltips="false"
        />
      </component>
    </template>
  </div>
</template>

<style scoped>
.assistant-markdown-block {
  min-width: 0;
}

.assistant-fade-word {
  display: inline;
  animation: assistant-word-in 240ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.assistant-stream-caret {
  display: inline-block;
  width: 2px;
  height: 1em;
  margin-inline-start: 2px;
  vertical-align: -0.14em;
  border-radius: 1px;
  background: var(--primary);
  opacity: 0.9;
  animation: assistant-caret-pulse 1s ease-in-out infinite;
}

.assistant-markdown-tail-block :deep(p:last-of-type::after),
.assistant-markdown-tail-block :deep(li:last-of-type::after) {
  content: '';
  display: inline-block;
  width: 2px;
  height: 1em;
  margin-inline-start: 3px;
  vertical-align: -0.14em;
  border-radius: 1px;
  background: var(--primary);
  animation: assistant-caret-pulse 1s ease-in-out infinite;
}

@keyframes assistant-word-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes assistant-caret-pulse {
  0%, 42% {
    opacity: 0.92;
  }
  58%, 100% {
    opacity: 0.16;
  }
}

@media (prefers-reduced-motion: reduce) {
  .assistant-fade-word {
    animation: none;
  }
  .assistant-stream-caret,
  .assistant-markdown-tail-block :deep(p:last-of-type::after),
  .assistant-markdown-tail-block :deep(li:last-of-type::after) {
    animation: none;
    opacity: 0.5;
  }
}
</style>
