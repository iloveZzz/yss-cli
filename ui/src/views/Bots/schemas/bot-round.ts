import { getValue, isComponentNode, MessageProcessor, NodeResolver, ResolvedBinding, WritableBinding,
  STRICT_VALIDATION, type ActionPayload, type NodeAction } from '@a2ui/web_core'
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1'
import { ActionMessageSchema, AgentToRendererMessageSchema, type AgentToRendererMessage } from '@a2ui/web_core/v1_0'
import type { BotPlanStep, BotQuestion } from '@/services/workbench-bots'
import type { JobActivity } from '@/services/workbench-platform'

type Component = Extract<AgentToRendererMessage, { updateComponents: unknown }>['updateComponents']['components'][number]
export type Published = { kind: 'message'; row: JobActivity } | { kind: 'question'; question: BotQuestion }

export interface RoundSurfaceResult {
  label: string
  final?: JobActivity
  fallback: string
  incomplete: string[]
}

export interface RoundSurfaceInput {
  running: boolean
  plan: BotPlanStep[]
  questions: BotQuestion[]
  result?: RoundSurfaceResult
}

export interface RoundContent {
  running: boolean
  plan: BotPlanStep[]
  published: Published[]
  result?: RoundSurfaceResult
}

interface QuestionControl { label: string; activate: NodeAction }
export interface QuestionControls {
  choices: QuestionControl[]
  submit: QuestionControl
  write: (value: string) => void
  listen: (onAction: (event: ActionPayload) => void) => () => void
}

export interface RoundSurface {
  running: boolean
  plan: BotPlanStep[]
  resolvedQuestions: Map<string, BotQuestion>
  questions: Map<string, QuestionControls>
  result?: RoundSurfaceResult
  openTrace: NodeAction
  dispose: () => void
}

const catalogId = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const field = (id: string) => ({ '@path': '/' + id })
export const questionNodeId = (question: BotQuestion) => 'question_' + question.eventId

/**
 * Stable structural fingerprint for A2UI surface construction.
 * Intentionally excludes streaming message/reasoning text so token deltas
 * never rebuild or dispose the A2UI MessageProcessor or active question drafts.
 */
export function roundSurfaceStructureKey(source: RoundSurfaceInput): string {
  return JSON.stringify({
    running: source.running,
    plan: source.plan.map(step => [step.title, step.status]),
    questions: source.questions.map(q => [
      q.id,
      q.eventId,
      q.state,
      q.prompt,
      q.reason,
      q.answer ?? '',
      q.options.map(o => o.label),
    ]),
    result: source.result
      ? [source.result.label, source.result.fallback, source.result.incomplete]
      : null,
  })
}

function propsOf(node: unknown, type?: string) {
  if (!isComponentNode(node) || node.state !== 'resolved' || type && node.type !== type) throw new Error('本轮组件无法解析')
  return getValue(node.props)
}
function childrenOf(value: Record<string, unknown>) {
  if (!Array.isArray(value.children)) throw new Error('本轮组件缺少内容')
  return new Map(value.children.map(node => {
    if (!isComponentNode(node)) throw new Error('本轮组件无法解析')
    return [node.componentId, node] as const
  }))
}
function resolvedText(value: unknown): string {
  const text = propsOf(value, 'Text').text
  const result = text instanceof ResolvedBinding ? text.value : text
  if (typeof result !== 'string') throw new Error('本轮文字无法解析')
  return result
}
function buttonControl(node: unknown): QuestionControl {
  const button = propsOf(node, 'Button')
  if (typeof button.action !== 'function') throw new Error('本轮动作无法解析')
  return { label: resolvedText(button.child), activate: button.action as NodeAction }
}

export function roundSurface(conversation: string, round: string, source: RoundSurfaceInput, openTrace: () => void): RoundSurface {
  const surfaceId = 'bot_' + round
  const listeners = new Map<string, (event: ActionPayload) => void>()
  const processor = new MessageProcessor([basicCatalog], action => {
    const parsed = ActionMessageSchema.safeParse({ version: '1.0', action })
    if (!parsed.success) return
    const event = parsed.data.action
    if (event.surfaceId !== surfaceId || event.context.round !== round || event.context.conversation !== conversation) return
    if (event.name === 'openTrace' && event.sourceComponentId === 'open_trace') openTrace()
    if (typeof event.context.question === 'string') listeners.get(event.context.question)?.(event)
  }, { version: '1.0', validationConfig: STRICT_VALIDATION })
  let resolver: NodeResolver | undefined
  const dispose = () => { listeners.clear(); resolver?.dispose(); processor.dispose() }
  const data: Record<string, string> = {}
  const components: Component[] = []
  const sections: string[] = []
  function text(id: string, value: string) {
    data[id] = value
    components.push({ id, component: 'Text', text: field(id) })
    return id
  }
  function card(id: string, children: string[]) {
    components.push({ id, component: 'Card', child: id + '_content' }, { id: id + '_content', component: 'Column', children })
    sections.push(id)
  }
  function button(id: string, label: string, name: string, context: Record<string, string | ReturnType<typeof field>> = {}) {
    components.push({ id, component: 'Button', child: text(id + '_label', label), variant: name === 'submit' ? 'primary' : 'default',
      action: { event: { name, context: { round, conversation, ...context } } } })
    return id
  }
  const trace = button('open_trace', '查看追踪', 'openTrace')
  if (source.plan.length || source.running) {
    card('plan', [...source.plan.map((step, index) => text('step_' + index, step.title)), ...(source.running ? [trace] : [])])
  }
  for (const question of source.questions) {
    const id = questionNodeId(question)
    const children = [text(id + '_title', question.prompt), text(id + '_reason', question.reason)]
    if (question.state === 'open' && source.running) {
      const draft = id + '_draft'
      const context = { question: question.id, draft: field(draft) }
      data[draft] = ''
      children.push(...question.options.map((option, index) => button(id + '_choice_' + index, option.label, 'choose', { ...context, argument: String(index) })))
      components.push({ id: id + '_reply', component: 'TextField', label: '你的答复', variant: 'longText', value: field(draft) })
      children.push(id + '_reply', button(id + '_submit', '提交答复', 'submit', context))
    } else {
      children.push(text(id + '_receipt', question.answer ?? ''))
    }
    card(id, children)
  }
  if (source.result) {
    card('result', [text('result_title', source.result.label), text('result_body', source.result.final?.text ?? source.result.fallback),
      ...source.result.incomplete.map((step, index) => text('remaining_' + index, step)), trace])
  }
  if (!sections.length) {
    sections.push(trace)
  }
  components.push({ id: 'root', component: 'Column', children: sections })

  try {
    const frames: AgentToRendererMessage[] = [
      { version: '1.0', createSurface: { surfaceId, catalogId } },
      { version: '1.0', updateDataModel: { surfaceId, path: '/', value: data } },
      { version: '1.0', updateComponents: { surfaceId, components } }
    ]
    for (const frame of frames) {
      if (processor.processMessagesWithErrors(AgentToRendererMessageSchema.parse(frame)).length) throw new Error('A2UI 校验失败')
    }
    const surface = processor.model.getSurface(surfaceId)
    if (!surface) throw new Error('本轮卡片不存在')
    resolver = new NodeResolver(surface)
    const root = childrenOf(propsOf(getValue(resolver.rootNode), 'Column'))
    const parts = (id: string) => childrenOf(propsOf(propsOf(root.get(id), 'Card').child, 'Column'))
    const plan = source.plan.length ? parts('plan') : undefined
    const questions = new Map<string, QuestionControls>()
    const resolvedQuestions = new Map<string, BotQuestion>()
    for (const item of source.questions) {
      const id = questionNodeId(item)
      const values = parts(id)
      const question = { ...item, prompt: resolvedText(values.get(id + '_title')), reason: resolvedText(values.get(id + '_reason')) }
      if (question.state === 'open' && source.running) {
        const answer = propsOf(values.get(id + '_reply'), 'TextField').value
        if (!(answer instanceof WritableBinding) || answer.path !== '/' + id + '_draft') throw new Error('答复绑定无效')
        questions.set(question.id, {
          choices: question.options.map((_, index) => buttonControl(values.get(id + '_choice_' + index))),
          submit: buttonControl(values.get(id + '_submit')),
          write: value => answer.set(value),
          listen(listener) { listeners.set(question.id, listener); return () => { listeners.delete(question.id) } }
        })
      } else if (question.state === 'answered') question.answer = resolvedText(values.get(id + '_receipt'))
      resolvedQuestions.set(question.id, question)
    }
    const result = source.result && parts('result')
    const resultText = result ? resolvedText(result.get('result_body')) : undefined
    const openTraceNode = result ? result.get('open_trace') : plan ? plan.get('open_trace') : root.get('open_trace')
    return {
      running: source.running,
      plan: plan ? source.plan.map((step, index) => ({ ...step, title: resolvedText(plan.get('step_' + index)) })) : [],
      resolvedQuestions,
      questions,
      result: result && source.result && resultText !== undefined ? {
        label: resolvedText(result.get('result_title')),
        final: source.result.final && { ...source.result.final, text: resultText },
        fallback: source.result.final ? '' : resultText,
        incomplete: source.result.incomplete.map((_, index) => resolvedText(result.get('remaining_' + index)))
      } : undefined,
      openTrace: openTraceNode ? buttonControl(openTraceNode).activate : () => Promise.resolve(openTrace()),
      dispose
    }
  } catch (cause) {
    dispose()
    throw cause
  }
}
