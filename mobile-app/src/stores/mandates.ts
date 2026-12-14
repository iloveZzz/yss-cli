import { reactive } from 'vue'
import { randomHex, type MobileHostTunnelClient } from '@yss/mobile-e2ee'
import type { HostRuntimeView } from './mobile-hub'
import { row, rows, str, errorText, type Row } from './mobile-data'

type Target = { version?: string; host: string; id: string; kind: 'draft' | 'mandate'; deliveryId: string }
function blank() {
  return {
    target: null as Target | null,
    draft: {} as Row,
    mandate: {} as Row,
    cycle: {} as Row,
    choices: [] as Row[],
    selected: [] as string[],
    answer: '',
    rounds: 0,
    busy: false,
    notice: '',
    error: '',
    verified: false,
  }
}
export function useMandates(hooks: {
  submit: ReturnType<typeof import('./operation-receipts').useOperations>['submit']
  hosts: Record<string, HostRuntimeView>
  clients: Map<string, MobileHostTunnelClient>
  unlock: (host: string, title: string) => Promise<boolean>
  available: (host: string) => boolean
  refresh: (host: string) => Promise<void>
}) {
  const state = reactive(blank())
  let generation = 0
  function close() {
    generation++
    Object.assign(state, blank())
  }
  async function open(target: Target) {
    close()
    state.target = target
    await process(false)
  }
  async function process(submit: boolean) {
    const target = state.target
    if (!target || state.busy || (submit && !state.verified)) return
    const { host, id, kind, deliveryId } = target
    const h = hooks.hosts[host],
      client = hooks.clients.get(host)
    if (!client || !hooks.available(host)) {
      state.error = '请先恢复主机连接。'
      return
    }
    const authority = h.authority,
      stamp = ++generation
    const guard = () => {
      if (
        stamp !== generation ||
        !hooks.available(host) ||
        client !== hooks.clients.get(host) ||
        h.authority !== authority
      )
        throw new Error('权限或连接变化，请刷新后再核对。')
    }
    const base = '/api/' + (kind === 'draft' ? 'l1-drafts/' : 'mandates/') + encodeURIComponent(id)
    async function get(path: string) {
      guard()
      const result = await client!.request<Row>({ path, method: 'GET' })
      guard()
      if (result.status !== 200) throw new Error(errorText(result.body, '暂时无法取得授权信息。'))
      return row(result.body)
    }
    state.busy = true
    state.error = ''
    let sent = false
    try {
      const current = await get(base)
      const issue = kind === 'draft',
        item = issue ? current : row(current.mandate)
      if (
        (target.version && String(item.version) !== target.version) ||
        item.id !== id ||
        (deliveryId && item.deliveryId !== deliveryId)
      )
        throw new Error('授权目标已改变，请返回原卡。')
      if (!submit) {
        state.notice = ''
        state.selected = []
        state.draft = issue ? current : {}
        state.mandate = row(current.mandate)
        state.cycle = row(current.cycle)
        state.verified = true
        return
      }
      const cycle = row(current.cycle)
      if (
        issue ||
        h.capabilities?.collaboration !== 1 ||
        item.status !== 'suspended' ||
        JSON.stringify(item) !== JSON.stringify(state.mandate) ||
        !Number.isInteger(item.version) ||
        cycle.externalModificationDetected ||
        cycle.suspendedCategory !== 'business_question' ||
        JSON.stringify(cycle.pendingQuestion) !== JSON.stringify(state.cycle.pendingQuestion) ||
        !row(cycle.pendingQuestion).prompt ||
        !state.answer.trim()
      )
        throw new Error('无法核实为纯业务挂起，请在桌面核对。')
      const requestId = randomHex(16)
      const body = {
        action: 'answer_question',
        requestId,
        version: item.version,
        answer: state.answer.trim(),
      }
      if (!(await hooks.unlock(host, '提交业务答复并恢复'))) return
      guard()
      if (Number(h.l2WindowExpiresAt) <= Date.now()) throw new Error('授权窗口已结束，请重新核验。')
      sent = true
      state.verified = false
      const res = await hooks.submit(host, deliveryId, host + ':mandate:' + id + ':' + item.version, {
        method: 'POST',
        path: base + '/resolve',
        body,
        requestId,
        verifyLevel: 'L2',
        verifyMethod: 'biometric_l2_window',
      })
      guard()
      if (res.status >= 400) throw new Error(errorText(res.body, '请刷新核对办理结果。'))
      const updated = row(res.body)
      {
        const m = row(updated.mandate)
        if (!m.id || m.deliveryId !== deliveryId || (m.id !== id && m.parentMandateId !== id))
          throw new Error('请核对原授权记录。')
        state.mandate = m
        state.cycle = row(updated.cycle)
        state.notice = '主机已记录 · 版本 ' + m.revisionNo
      }
      void hooks.refresh(host)
    } catch (e) {
      if (stamp === generation)
        state.error = sent
          ? '请先核对主机记录，勿重复提交。' + (e instanceof Error ? e.message : '')
          : e instanceof Error
            ? e.message
            : '连接中断，请刷新。'
    } finally {
      if (stamp === generation) state.busy = false
    }
  }
  return { state, open, close, refresh: () => process(false), submit: () => process(true) }
}
