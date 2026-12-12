import { clock, type Task } from './model'
import { online, scene } from './offline'
import { canActOnPhone } from './devices'

// 模拟原请求的回执。离开话题时不取消请求，也不把迟到结果写进别的轮次。
function settle(task: Task, allow: boolean, phone = false, conflict = false) {
  const manual = task.type === 'window' && scene === 'manual'
  const write = task.type === 'write'
  const [decision, detail] = manual
    ? allow
      ? ['已接管完成（继续执行）', '已交还助手，继续核对打印结果。']
      : ['已放弃接管（转替代方案）', '助手改用已有记录核对。']
    : write
      ? allow
        ? ['已允许本轮写入', '正在修改库存扣减逻辑，测试结果尚未返回。']
        : ['本轮继续只读', '已拒绝写入，助手将继续只读分析。']
      : allow
        ? ['已批准（单次切前台）', '正在核对打印预览的末页布局。']
        : ['已拒绝（保持后台）', '窗口保持在后台，助手将继续后台检查。']
  task.time = clock()
  task.writeGranted = write && allow
  task.request = undefined
  task.phase = task.stopped ? 'finished' : 'running'
  task.summary = task.stopped ? '已停止，以上为停止前提交的决定。' : detail
  task.receipt = {
    decision,
    detail: task.stopped
      ? task.summary
      : write && allow
        ? '授权仅限上方目录，本轮结束后失效。'
        : allow && !manual
          ? '仅对上方窗口生效一次。'
          : detail,
    time: task.time,
    actor: phone ? '手机端 · A71C' : '桌面端',
    clash: conflict ? '本次拒绝未生效，以手机上的决定为准。' : undefined,
    tone: conflict ? 'conflict' : allow && !task.stopped ? 'success' : 'neutral',
  }
}
export function reconcile(task: Task) {
  const request = task.request
  if (!online.value || !request || task.phase !== 'unknown') return
  settle(task, request.allow)
}
export function decide(task: Task, allow: boolean) {
  if (!online.value || task.stopped || !['review', 'handoff'].includes(task.phase)) return
  if (task.type === 'write' && scene === 'race' && canActOnPhone()) {
    settle(task, true, true, !allow)
  } else if (task.type === 'write' && scene === 'delay') {
    task.phase = 'unknown'
    task.request = { allow }
    const original = task.request
    window.setTimeout(() => {
      if (original === task.request) reconcile(task)
    }, 3200)
  } else settle(task, allow)
}
