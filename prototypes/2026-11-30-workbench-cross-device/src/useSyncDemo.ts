import { computed, reactive, shallowRef } from 'vue'
import { demo, initialReports, type Decision, type DecisionRecord, type Device, type ProgressRecord } from './demo'

export type SyncScenario = 'normal' | 'writeDenied' | 'readDenied' | 'lostReply' | 'bindingAmbiguous' | 'newRound'

interface LocalWorkspace {
  bound: boolean
  online: boolean
  checkout: string
  seenRevision: number | null
  round: string | null
  known: ProgressRecord[]
  pending: ProgressRecord[]
  unknownResult: boolean
  feedback: string
  feedbackTone: 'info' | 'error' | 'success'
}

function workspace(isMac: boolean): LocalWorkspace {
  return {
    bound: isMac, online: true, checkout: demo.checkout,
    seenRevision: isMac ? 7 : null, round: isMac ? demo.round : null,
    known: isMac ? [...initialReports] : [], pending: [], unknownResult: false,
    feedback: '', feedbackTone: 'info',
  }
}

export function useSyncDemo() {
  const device = shallowRef<Device>('mac')
  const scenario = shallowRef<SyncScenario>('normal')
  const current = reactive({ mac: workspace(true), windows: workspace(false) })
  const remote = reactive<{ revision: number; round: string; records: ProgressRecord[] }>({
    revision: 7, round: demo.round, records: [...initialReports],
  })
  const local = computed(() => current[device.value])
  const matchingCheckout = computed(() => local.value.checkout === demo.checkout)
  let nextId = 2

  const conflict = computed(() => {
    for (const pending of local.value.pending) {
      if (pending.kind !== 'decision' || pending.round !== local.value.round) continue
      const prior = [...local.value.known].reverse().find((record): record is DecisionRecord =>
        record.kind === 'decision' && record.round === pending.round && record.basedOn === pending.basedOn)
      if (prior && prior.decision !== pending.decision) return { pending, shared: prior }
    }
    return null
  })
  const publishable = computed(() => local.value.pending.filter((record) => {
    if (record.kind === 'report') return true
    return matchingCheckout.value && record.round === local.value.round && record.id !== conflict.value?.pending.id
  }))

  function announce(message: string, tone: LocalWorkspace['feedbackTone'] = 'info') {
    local.value.feedback = message
    local.value.feedbackTone = tone
  }

  function adoptRestored(olderCheckout: boolean) {
    const win = current.windows
    if (win.seenRevision === null) {
      win.round = demo.round
      win.known = [...initialReports]
    }
    win.checkout = olderCheckout ? demo.oldCheckout : demo.checkout
    device.value = 'windows'
  }

  function setScenario(value: SyncScenario) {
    scenario.value = value
    if (value === 'newRound' && remote.round !== demo.nextRound) {
      remote.round = demo.nextRound
      remote.revision++
    }
  }

  function bind() {
    if (scenario.value === 'bindingAmbiguous') {
      announce('发现两条同名本机登记。请先核对仓库与主 Spec 相对路径，再绑定。', 'error')
      return false
    }
    local.value.bound = true
    announce('已绑定此 Spec 与同步分支。拉取进度后可查看共享版本。', 'success')
    return true
  }

  function receive() {
    const acknowledged = new Set(remote.records.map((record) => record.id))
    local.value.known = [...remote.records]
    local.value.pending = local.value.pending.filter((event) => !acknowledged.has(event.id))
    local.value.seenRevision = remote.revision
    local.value.round = remote.round
    local.value.unknownResult = false
  }

  function pull() {
    if (!local.value.online) {
      announce('当前离线。保留上次读取和本机待发布记录，联网后可重试。', 'error')
      return
    }
    if (scenario.value === 'readDenied') {
      announce('当前无法读取同步分支。请核对仓库读权限后重试。', 'error')
      return
    }
    const checkingResult = local.value.unknownResult
    const pendingBefore = local.value.pending.length
    receive()
    if (conflict.value) announce('已读取共享进度。验证阶段的两条决定需要处理。')
    else if (checkingResult && local.value.pending.length < pendingBefore) announce('共享版本已收录原记录，发布结果已核对。', 'success')
    else announce('已读取共享进度。本机待发布记录仍可继续处理。', 'success')
  }

  function context(summary: string) {
    return {
      id: `record-${nextId++}`,
      device: device.value,
      round: local.value.round ?? demo.round,
      basedOn: local.value.seenRevision ?? 7,
      summary,
    }
  }

  function saveReport(summary: string) {
    local.value.pending.push({ ...context(summary), kind: 'report' })
    announce('进展已保存到本机，等待发布。', 'success')
  }

  function saveDecision(decision: Decision, summary: string) {
    local.value.pending.push({ ...context(summary), kind: 'decision', decision })
    announce('验收决定已保存到本机，等待发布。', 'success')
  }

  function resolveConflict(choice: 'shared' | 'pending') {
    const pair = conflict.value
    if (!pair || !matchingCheckout.value || local.value.seenRevision !== remote.revision) {
      announce('当前证据或共享版本已变化。重新核实后再处理决定。', 'error')
      return false
    }
    const chosen = pair[choice]
    local.value.pending = local.value.pending.filter((record) => record.id !== pair.pending.id)
    local.value.pending.push({
      ...context(`采用${chosen.device === 'mac' ? ' Mac' : ' Windows'}的「${chosen.decision}」决定。`),
      kind: 'resolution', decision: chosen.decision, candidates: [pair.shared, pair.pending],
    })
    announce('处理结果已保存到本机。发布后另一台设备可读取。', 'success')
    return true
  }

  function publish(recordIds: string[], reviewedRevision: number | null) {
    if (!local.value.online || scenario.value === 'writeDenied' || scenario.value === 'readDenied') {
      announce(local.value.online ? '当前没有发布所需的分支权限。已保留待发布内容。' : '当前离线。已保留待发布内容。', 'error')
      return
    }
    if (local.value.unknownResult) {
      pull()
      return
    }
    if (reviewedRevision !== remote.revision || local.value.seenRevision !== reviewedRevision) {
      announce('共享版本已更新。请先拉取并核对，本机待发布记录已保留。', 'error')
      return
    }
    const existing = new Set(remote.records.map((record) => record.id))
    const records = publishable.value.filter((record) => recordIds.includes(record.id) && !existing.has(record.id))
    if (records.length === 0) {
      announce('当前预览中的记录已变化，请重新核对可发布内容。', 'error')
      return
    }
    remote.records.push(...records)
    remote.revision++
    if (scenario.value === 'lostReply') {
      local.value.unknownResult = true
      announce('发布结果待核对。请回读共享版本，确认远端是否已收录。')
      return
    }
    receive()
    const retained = local.value.pending.length
    announce(retained
      ? `已共享 ${records.length} 条记录。另有 ${retained} 条保留在本机。`
      : `已共享 ${records.length} 条记录。可在另一台设备拉取。`, 'success')
  }

  return { device, scenario, local, matchingCheckout, conflict, publishable, adoptRestored,
    setScenario, bind, pull, saveReport, saveDecision, resolveConflict, publish }
}
