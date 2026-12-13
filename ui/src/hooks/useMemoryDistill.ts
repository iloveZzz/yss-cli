import { computed, shallowReactive, watch } from 'vue'
import { ApiError, errorMessage } from '@/services/workbench'
import { getMemoryDistill, runMemoryDistill, stopMemoryDistill, type BotDistillRunItem } from '@/services/workbench-bots'

interface Task {
  run: BotDistillRunItem | null
  busy: boolean
  stopping: boolean
  error: string
  notice: string
}

function resultNotice(run: BotDistillRunItem) {
  const lines = [run.notice || `已提炼 ${run.generatedCount} 条候选，跳过重复 ${run.skippedDuplicateCount} 条，过滤临时状态 ${run.skippedLiveStateCount} 条，拦截敏感信息 ${run.blockedSecretCount} 条。`]
  const model = run.analysis
  if (model) lines.push(`本次提炼由 ${model.host} · ${model.provider} / ${model.model} 完成。`)
  const coverage = run.coverage
  if (coverage) {
    for (const kind of ['excerpt', 'omitted'] as const) {
      const numbers = coverage.sources.filter(source => source.kind === kind).map(source => source.number)
      if (numbers.length) lines.push(`${kind === 'excerpt' ? '仅摘录' : '已省略'}来源 #${numbers.slice(0, 12).join('、#') + (numbers.length > 12 ? '等' : '')}。`)
    }
    if (coverage.requiresReview) lines.push('请核对来源后确认。')
  }
  if (!run.notice && run.invalidSourceCount) lines.push(`已忽略 ${run.invalidSourceCount} 条来源无效的候选。`)
  return lines.join(' ')
}

// Keep results and stop handles attached to their source when the user switches views.
export function useMemoryDistill(kind: BotDistillRunItem['targetKind'], target: () => string | undefined, completed?: () => void) {
  const tasks = shallowReactive(new Map<string, Task>())
  const current = computed(() => tasks.get(target() ?? ''))
  const distillBusy = computed(() => !!current.value?.busy)
  const distillRun = computed(() => current.value?.run ?? null)
  const distillError = computed(() => current.value?.error ?? '')
  const distillNotice = computed(() => current.value?.notice ?? '')

  function receive(task: Task, run: BotDistillRunItem, stopped?: string | null) {
    task.run = run
    task.busy = run.status === 'distilling'
    task.error = ''
    if (task.busy) return
    if (run.status === 'failed') {
      if (stopped !== undefined) task.notice = stopped || run.failureReason || '已停止提炼。'
      else task.error = run.failureReason || run.notice || '提炼失败。'
    } else {
      task.notice = resultNotice(run)
      completed?.()
    }
  }

  watch([current, () => current.value?.run?.id, () => current.value?.stopping], ([task], _, cleanup) => {
    const id = task?.run?.id
    if (!task?.busy || !id || task.stopping) return
    const controller = new AbortController()
    let delay = 750
    let timer: ReturnType<typeof setTimeout>
    cleanup(() => {
      controller.abort()
      clearTimeout(timer)
    })
    async function poll() {
      if (!task || !id || controller.signal.aborted) return
      try {
        const { run } = await getMemoryDistill(id, controller.signal)
        if (controller.signal.aborted || task.stopping || !task.busy) return
        receive(task, run)
        delay = 1000
      } catch (err) {
        if (controller.signal.aborted) return
        task.error = errorMessage(err)
        if (err instanceof ApiError && [401, 403, 404].includes(err.status)) task.busy = false
        else delay = Math.min(delay * 2, 8000)
      }
      if (task.busy) timer = setTimeout(poll, delay)
    }
    timer = setTimeout(poll, delay)
  })

  async function startDistill() {
    const id = target()
    if (!id || distillBusy.value) return
    const task = shallowReactive<Task>({ run: null, busy: true, stopping: false, notice: '', error: '' })
    tasks.set(id, task)
    try {
      const { run } = await runMemoryDistill(kind, id)
      receive(task, run)
    } catch (err) {
      task.error = errorMessage(err)
      task.busy = false
    }
  }

  async function stopDistill() {
    const task = current.value
    if (!task?.run || !task.busy || task.stopping) return
    task.stopping = true
    try {
      const { run, stalledNotice } = await stopMemoryDistill(task.run.id)
      receive(task, run, stalledNotice)
    } catch (err) {
      task.error = errorMessage(err)
    } finally {
      task.stopping = false
    }
  }

  function clearDistill() {
    const task = current.value
    if (!task) return
    task.error = ''
    task.notice = ''
  }
  return { distillBusy, distillRun, distillError, distillNotice, startDistill, stopDistill, clearDistill }
}
