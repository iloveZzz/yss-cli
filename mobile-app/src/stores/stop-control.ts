import { ref, reactive, type Ref } from 'vue'
import type { MobileHostTunnelClient } from '@yss/mobile-e2ee'
import type { HostRuntimeView, ActiveCockpitState } from './mobile-hub'
import type { useOperations } from './operation-receipts'
import { row, rows, str, errorText, type Row } from './mobile-data'

export function useStopControl(deps: {
  clients: Map<string, MobileHostTunnelClient>
  hosts: Record<string, HostRuntimeView>
  cockpit: ActiveCockpitState
  targetRound: Ref<Row | undefined>
  inFlight: Set<string>
  appLocked: Ref<boolean>
  operations: ReturnType<typeof useOperations>
  current: (id: string, conv: string) => boolean
  failed: (message: string) => void
  showToast: (message: string) => void
  getEpoch: () => number
  draftKey: (id: string, conv: string) => string
  reload: () => Promise<unknown>
  saveDrafts: () => Promise<boolean>
  refreshHostData: (id: string) => Promise<void>
}) {
  const {
    clients,
    hosts,
    cockpit,
    targetRound,
    inFlight,
    appLocked,
    operations,
    current,
    failed,
    showToast,
    getEpoch,
    draftKey,
    reload,
    saveDrafts,
    refreshHostData,
  } = deps
  async function cancelAction(path: string, job: string) {
    const { hostId: id, conversationId: conv } = cockpit
    const client = clients.get(id)
    if (!client || hosts[id]?.state !== 'online' || appLocked.value || inFlight.has(path)) return
    const key = draftKey(id, conv)
    if (stopReceipts[key]?.includes(job)) {
      void reload()
      return failed('原轮已提交停止请求，正在核对结果。')
    }
    inFlight.add(path)
    const previous = stopReceipts[key] ?? []
    stopReceipts[key] = [...previous, job]
    try {
      if (
        !(await saveDrafts()) ||
        !current(id, conv) ||
        targetRound.value?.id !== job ||
        clients.get(id) !== client ||
        appLocked.value
      ) {
        if (hosts[id]) stopReceipts[key] = previous
        void saveDrafts()
        return
      }
      const res = await operations.submit(
        id,
        conv,
        path,
        {
          method: 'POST',
          path,
          body: { conversationId: conv },
          verifyLevel: 'L0',
        },
        [{ id: job, attempt: 1, name: '原轮急停' }],
      )
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && hosts[id]) {
        stopReceipts[key] = previous
        void saveDrafts()
      }
      if (!current(id, conv)) return
      if (res.status >= 400) failed(errorText(res.body, '主机未接受停止请求。'))
      else {
        showToast('已提交停止请求，请核对执行状态。')
        void reload()
      }
    } catch {
      if (current(id, conv)) failed('未确认停止，请刷新或回到主机处理。')
    } finally {
      inFlight.delete(path)
    }
  }
  const stopping = ref<{
    kind: 'branch' | 'conversation'
    target: string
    items: Row[]
    confirmation: string
    changed: boolean
  }>()
  const stopReceipts = reactive<Record<string, string[]>>({})
  function emergencyStopJob(expected: string) {
    if (expected && expected === cockpit.activeJobId && targetRound.value?.id === expected)
      return cancelAction('/api/jobs/' + expected + '/cancel', expected)
    failed('原轮已变化，未提交急停。')
  }
  async function stopScope(kind: 'branch' | 'conversation', target: string, confirm = false) {
    const { hostId: id, conversationId: conv } = cockpit
    const client = clients.get(id),
      host = hosts[id],
      snapshot = stopping.value
    const key = draftKey(id, conv)
    if (
      !client ||
      !current(id, conv) ||
      appLocked.value ||
      host?.state !== 'online' ||
      host.capabilities?.stopScope !== 1 ||
      host.capabilities.stopResults !== 1 ||
      inFlight.has(key) ||
      !target
    )
      return
    if (
      kind === 'conversation'
        ? target !== conv
        : !cockpit.delegations.some((d) => d.canCancel === true && row(d.task).id === target)
    ) {
      stopping.value = undefined
      return failed('当前不可停止，请重新核对范围。')
    }
    if (confirm && (!snapshot?.confirmation || snapshot.target !== target || snapshot.kind !== kind)) return
    const stamp = getEpoch()
    const previous = stopReceipts[key] ?? []
    const scope = confirm ? snapshot!.items.filter((i) => i.included).map((i) => str(i.id)) : []
    const unresolved = Object.values(operations.entries)
      .filter((op) => op.host === id && op.conv === conv)
      .flatMap((op) => op.items)
    if (
      scope.some((x) => {
        if (!previous.includes(x)) return false
        const attempts = unresolved.filter((i) => i.id === x)
        const currentAttempt = Number(snapshot?.items.find((i) => i.id === x)?.attempt ?? 1)
        return (
          !attempts.length ||
          attempts.some(
            (i) =>
              Number(i.attempt ?? 1) === currentAttempt &&
              !['failed', 'ended', 'stopped'].includes(str(i.state)),
          )
        )
      })
    ) {
      stopping.value = undefined
      void reload()
      return failed('范围内已有停止请求，仅核对原结果。')
    }
    inFlight.add(key)
    try {
      if (confirm) {
        stopReceipts[key] = [...previous, ...scope]
        if (
          !(await saveDrafts()) ||
          stamp !== getEpoch() ||
          !current(id, conv) ||
          snapshot !== stopping.value
        ) {
          if (hosts[id]) stopReceipts[key] = previous
          void saveDrafts()
          return
        }
      }
      const input = {
        method: 'POST' as const,
        path: '/api/bots/delegations/conversations/' + encodeURIComponent(conv) + '/stop',
        body: { kind, target, ...(confirm ? { confirmation: snapshot?.confirmation } : {}) },
        verifyLevel: 'L0' as const,
      }
      const res = confirm
        ? await operations.submit(
            id,
            conv,
            key + ':' + kind + ':' + target,
            input,
            snapshot!.items.filter((i) => i.included),
          )
        : await client.request<Row>(input)
      const data = row(res.body)
      if (
        confirm &&
        hosts[id] &&
        (data.changed === true || (res.status >= 400 && res.status < 500 && res.status !== 408))
      ) {
        stopReceipts[key] = previous
        void saveDrafts()
      }
      if (
        !current(id, conv) ||
        stamp !== getEpoch() ||
        client !== clients.get(id) ||
        snapshot !== stopping.value
      )
        return
      if (res.status >= 400) {
        stopping.value = undefined
        failed(errorText(data, '无法核实停止范围，请刷新。'))
      } else if (confirm && data.requested === true) {
        stopping.value = undefined
        showToast(data.partial ? '部分请求未受理，请逐项核对。' : '已提交停止请求，请核对各项结果。')
      } else if (str(data.confirmation) && rows(data.items).some((i) => i.included === true)) {
        stopping.value = {
          kind,
          target,
          items: rows(data.items),
          confirmation: str(data.confirmation),
          changed: !!data.changed,
        }
      } else throw new Error()
    } catch {
      if (current(id, conv)) {
        stopping.value = undefined
        failed(confirm ? '结果待核实，请刷新原记录，勿重复中止。' : '无法预览停止范围，请重试。')
      }
    } finally {
      inFlight.delete(key)
      if (confirm && current(id, conv)) {
        void reload()
        void refreshHostData(id)
      }
    }
  }
  return { stopping, stopReceipts, emergencyStopJob, stopScope }
}
