import {
  getValue, isComponentNode, MessageProcessor, NodeResolver, ResolvedBinding, WritableBinding,
  STRICT_VALIDATION, type ActionPayload, type NodeAction,
} from '@a2ui/web_core'
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1'
import { ActionMessageSchema, AgentToRendererMessageSchema } from '@a2ui/web_core/v1_0'
import { onScopeDispose, ref, shallowRef } from 'vue'

export const taskCatalogId = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'

export type TaskNode =
  | { id: string; kind: 'Card' | 'Column' | 'Row'; children: TaskNode[] }
  | { id: string; kind: 'Text'; text: string }
  | { id: string; kind: 'Button'; label: string; variant: 'default' | 'outline' | 'ghost'; activate: NodeAction }
  | { id: string; kind: 'TextField'; label: string; text: string; change: (value: string) => void }

const supported: Record<string, string[]> = {
  Card: ['child'],
  Column: ['children'],
  Row: ['children'],
  Text: ['text', 'variant'],
  Button: ['child', 'variant', 'action'],
  TextField: ['label', 'value', 'variant'],
}

function stringValue(raw: unknown) {
  const value = raw instanceof ResolvedBinding ? raw.value : raw
  if (typeof value !== 'string') throw new Error('卡片缺少文本数据')
  return value
}

function project(raw: unknown, updateDraft: (text: string) => void): TaskNode {
  if (!isComponentNode(raw) || raw.state !== 'resolved') throw new Error('卡片的组件引用未解析')
  const { componentId: id, type } = raw
  const props = getValue(raw.props)
  switch (type) {
    case 'Card':
      return { id, kind: type, children: [project(props.child, updateDraft)] }
    case 'Column':
    case 'Row':
      if (!Array.isArray(props.children)) throw new Error('卡片缺少子组件')
      return { id, kind: type, children: props.children.map(child => project(child, updateDraft)) }
    case 'Text':
      return { id, kind: type, text: stringValue(props.text) }
    case 'TextField': {
      const field = props.value
      if (!(field instanceof WritableBinding) || field.path !== '/draft' || id !== 'answer_field') {
        throw new Error('答复输入需绑定当前问题的草稿')
      }
      return { id, kind: type, label: stringValue(props.label), text: stringValue(field), change(text) {
        field.set(text)
        updateDraft(text)
      } }
    }
    case 'Button': {
      const caption = project(props.child, updateDraft)
      if (caption.kind !== 'Text' || typeof props.action !== 'function' || !caption.text) throw new Error('按钮缺少名称或动作')
      const variant = props.variant === 'primary' ? 'default' : props.variant === 'borderless' ? 'ghost' : 'outline'
      return { id, kind: type, label: caption.text, variant, activate: props.action as NodeAction }
    }
    default:
      throw new Error('未映射的卡片组件')
  }
}

export function useTaskSurface(surfaceId: string, onAction: (action: ActionPayload) => void, onDraft: (text: string) => void) {
  const root = shallowRef<TaskNode>()
  const error = ref('')
  let active: MessageProcessor | undefined
  let resolver: NodeResolver | undefined

  // Each mock update is a bounded transcript. Replace the visible surface only after validating it end to end.
  function show(messages: readonly unknown[]) {
    const candidate = new MessageProcessor([basicCatalog], action => {
      if (active !== candidate) return
      const result = ActionMessageSchema.safeParse({ version: '1.0', action })
      if (result.success && result.data.action.surfaceId === surfaceId) onAction(result.data.action)
      else error.value = '操作未通过卡片校验'
    }, { version: '1.0', validationConfig: { ...STRICT_VALIDATION, allowOrphanComponents: true } })
    let nextResolver: NodeResolver | undefined
    try {
      for (const message of messages) {
        const packet = AgentToRendererMessageSchema.parse(message)
        const body = 'createSurface' in packet ? packet.createSurface
          : 'updateComponents' in packet ? packet.updateComponents
          : 'updateDataModel' in packet ? packet.updateDataModel : undefined
        if (body?.surfaceId !== surfaceId) throw new Error('卡片更新与原任务不匹配')
        if ('createSurface' in packet && packet.createSurface.catalogId !== taskCatalogId) throw new Error('卡片目录不可用')
        if ('components' in body) {
          for (const node of body.components ?? []) {
            const fields = supported[node.component]
            if (!fields || Object.keys(node).some(key => key !== 'id' && key !== 'component' && !fields.includes(key))) {
              throw new Error('卡片包含当前工作台无法显示的组件')
            }
          }
        }
        if (candidate.processMessagesWithErrors(packet).length) throw new Error('卡片更新校验失败')
      }
      const surface = candidate.model.getSurface(surfaceId)
      if (!surface) throw new Error('找不到任务卡片')
      nextResolver = new NodeResolver(surface)
      const next = project(getValue(nextResolver.rootNode), text => { if (active === candidate) onDraft(text) })
      resolver?.dispose()
      active?.dispose()
      resolver = nextResolver
      active = candidate
      root.value = next
      error.value = ''
    } catch (cause) {
      nextResolver?.dispose()
      candidate.dispose()
      error.value = cause instanceof Error ? cause.message : '卡片更新失败'
    }
  }

  onScopeDispose(() => {
    resolver?.dispose()
    active?.dispose()
    active = undefined
  })
  return { root, error, show }
}
