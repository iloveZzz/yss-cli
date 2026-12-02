import type { AgentToRendererMessage } from '@a2ui/web_core/v1_0'
import { roundIsActive, type PlanStep, type Round } from './model'
import { taskCatalogId } from './taskSurface'

type Node = NonNullable<Extract<AgentToRendererMessage, { updateComponents: unknown }>['updateComponents']['components']>[number]

const ref = (key: string) => ({ '@path': '/' + key })
const stepLabels: Record<PlanStep['status'], string> = {
  done: '已完成', running: '进行中', waiting: '待答复', pending: '待开始', unfinished: '未完成',
}

function nextAction(round: Round) {
  if (round.status === 'stopped' || round.status === 'interrupted' || round.status === 'failed') {
    return '回看已完成项与证据，核对后可发送下一项任务。'
  }
  if (round.file === 'denied' || round.file === 'unattributed') return '如需落实改动，为下一轮核对工程并申请编辑。'
  if (round.file === 'outside') return '选择当前工程范围内的资料，再继续核对。'
  if (round.question?.state === 'answered') return '用含成功、重复和失败行的测试批次走一遍导入和重试。'
  if (round.file === 'written') return '展开依据与差异，核对本轮实际改动。'
  return ''
}

export function taskFrames(
  surfaceId: string, conversationId: string, round: Round,
  state: { planOpen: boolean; evidenceOpen: boolean; respondable: boolean; stopping: boolean },
): AgentToRendererMessage[] {
  const nodes: Node[] = []
  const data: Record<string, string> = { conversation: conversationId, round: round.id, question: round.question?.id || '' }
  const sections: string[] = []
  const active = roundIsActive(round)

  function text(id: string, value: string) {
    data[id] = value
    nodes.push({ id, component: 'Text', text: ref(id) })
  }
  function group(id: string, children: string[], component: 'Column' | 'Row' = 'Column') {
    nodes.push({ id, component, children })
  }
  function card(id: string, children: string[]) {
    group(id + '_body', children)
    nodes.push({ id, component: 'Card', child: id + '_body' })
    sections.push(id)
  }
  function button(id: string, label: string, name: string, variant: 'primary' | 'default' | 'borderless', argument = '') {
    text(id + '_label', label)
    const context = { conversation: ref('conversation'), round: ref('round'), question: ref('question'), argument }
    nodes.push({
      id, component: 'Button', child: id + '_label', variant,
      action: { event: { name, context: name === 'submitAnswer' ? { ...context, choice: ref('choice'), draft: ref('draft') } : context } },
    })
  }

  button('trace_open', '查看追踪', 'openTrace', 'borderless')
  if (round.plan?.length) {
    const complete = round.plan.filter(step => step.status === 'done').length
    text('plan_title', '任务计划')
    text('plan_count', complete + ' / ' + round.plan.length + ' 步完成')
    button('plan_toggle', state.planOpen ? '收起步骤' : '展开步骤', 'togglePlan', 'borderless')
    group('plan_header', ['plan_title', 'plan_count', 'plan_toggle', ...(active ? ['trace_open'] : [])], 'Row')
    if (state.planOpen) {
      const steps = round.plan.map((step, index) => {
        text('step_label_' + index, step.label)
        text('step_status_' + index, stepLabels[step.status])
        group('step_' + index, ['step_label_' + index, 'step_status_' + index], 'Row')
        return 'step_' + index
      })
      group('steps', steps)
    }
    card('plan_card', state.planOpen ? ['plan_header', 'steps'] : ['plan_header'])
  } else if (active) sections.push('trace_open')

  const question = round.question
  if (question || active) {
    text('bot_message', question
      ? '我已核对导入规则。有一项会改变验收范围，需要你决定。'
      : state.stopping
        ? '正在核对停止结果。已记录的进度会留在这条任务中。'
        : '我正在核对任务范围，随后会给出结论和需要你关注的事项。')
    sections.push('bot_message')
  }

  if (question) {
    const children = ['question_title', 'question_reason']
    text('question_title', question.prompt)
    text('question_reason', question.reason)
    data.choice = question.selection
    data.draft = question.draft
    if (question.state === 'open' && state.respondable) {
      const options = question.options.map(option => {
        button('choice_' + option.id, option.label, 'chooseAnswer', 'default', option.id)
        text('choice_note_' + option.id, option.detail)
        group('option_' + option.id, ['choice_' + option.id, 'choice_note_' + option.id])
        return 'option_' + option.id
      })
      group('answer_options', options)
      button('choice_custom', '填写自己的答复', 'chooseAnswer', 'borderless', 'custom')
      children.push('answer_options', 'choice_custom')
      if (question.selection === 'custom') {
        nodes.push({ id: 'answer_field', component: 'TextField', label: '你的答复', value: ref('draft'), variant: 'longText' })
        children.push('answer_field')
      }
      if (question.feedback) {
        text('question_feedback', question.feedback)
        children.push('question_feedback')
      }
      button('submit_answer', '提交答复', 'submitAnswer', 'primary')
      children.push('submit_answer')
    } else {
      const receipt = question.state === 'answered' ? '已收到答复 · ' + question.answer
        : question.state === 'closed' ? '任务已停止，此问题已关闭。'
        : state.stopping ? '正在停止，答复入口已关闭。'
        : question.state === 'saving' ? '正在保存答复…' : '回到当前任务后可提交答复。'
      text('question_receipt', receipt)
      children.push('question_receipt')
    }
    card('question_card', children)
  }

  if (question?.state === 'answered' && active && !state.stopping) {
    text('resume_message', '我会沿原任务继续整理方案和验收示例。')
    sections.push('resume_message')
  }

  if (!active) {
    const children = ['result_title', 'result_body']
    text('result_title', '结论总结')
    text('result_body', round.answer || '本轮未生成完整结论。')
    const unfinished = round.plan?.filter(step => step.status !== 'done').map(step => step.label) ?? []
    if (unfinished.length) {
      text('result_remaining', '未完成 · ' + unfinished.join('、'))
      children.push('result_remaining')
    }
    const next = nextAction(round)
    if (next) {
      text('result_next', '下一步 · ' + next)
      children.push('result_next')
    }
    button('evidence_toggle', state.evidenceOpen ? '收起依据与差异' : '展开依据与差异', 'toggleEvidence', 'borderless')
    group('result_actions', ['trace_open', 'evidence_toggle'], 'Row')
    children.push('result_actions')
    card('result_card', children)
  }

  group('root', sections)
  return [
    { version: '1.0', createSurface: { surfaceId, catalogId: taskCatalogId } },
    { version: '1.0', updateDataModel: { surfaceId, path: '/', value: data } },
    { version: '1.0', updateComponents: { surfaceId, components: nodes } },
  ]
}
