import { reactive } from 'vue'
import { randomHex, type MobileHostTunnelClient } from '@yss/mobile-e2ee'
import type { HostRuntimeView } from './mobile-hub'
import { row, rows, str, errorText, type Row } from './mobile-data'

type Target = { host: string; id: string; kind: 'draft' | 'mandate'; deliveryId: string }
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
  hosts: Record<string, HostRuntimeView>
  clients: Map<string, MobileHostTunnelClient>
  verify: (host: string, title: string, details: string[]) => Promise<string | null>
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
      if (item.id !== id || (deliveryId && item.deliveryId !== deliveryId))
        throw new Error('授权目标已改变，请返回原卡。')
      const project = str(item.projectId)
      const checks =
        issue && project && item.status === 'pendingReview'
          ? rows((await get('/api/projects/' + encodeURIComponent(project) + '/verifiers')).items).filter(
              (v) => v.enabled === true && str(v.id),
            )
          : []
      if (!submit) {
        state.notice = ''
        state.selected = []
        state.choices = checks
        state.draft = issue ? current : {}
        state.mandate = row(current.mandate)
        state.cycle = row(current.cycle)
        state.verified = true
        return
      }
      if (
        JSON.stringify(item) !== JSON.stringify(issue ? state.draft : state.mandate) ||
        JSON.stringify(checks) !== JSON.stringify(state.choices)
      ) {
        state.verified = false
        throw new Error('授权内容或验证项已变化，请刷新并核对。')
      }
      const question = !issue && state.cycle.suspendedCategory === 'business_question'
      const requestId = randomHex(16)
      let body: Row
      if (issue) {
        if (
          item.status !== 'pendingReview' ||
          !item.deliveryId ||
          item.draftAction === 'new_delivery' ||
          !item.revision ||
          !Array.isArray(item.suggestedAllowedPaths) ||
          !item.suggestedAllowedPaths.length ||
          !row(item.recommendedBudget).maxRounds ||
          !row(item.recommendedBudget).maxActiveDurationMinutes ||
          !state.selected.length ||
          !state.selected.every((v) => checks.some((c) => c.id === v))
        )
          throw new Error('需有有效交付、写入路径、预算和必跑验证项。')
        body = {
          expectedRevision: item.revision,
          mandateIssue: { deliveryId: item.deliveryId, requestId, requiredVerifierIds: [...state.selected] },
        }
      } else {
        const cycle = row(current.cycle)
        if (
          item.status !== 'suspended' ||
          !Number.isInteger(item.version) ||
          cycle.externalModificationDetected ||
          cycle.suspendedCategory !== state.cycle.suspendedCategory ||
          JSON.stringify(cycle.pendingQuestion) !== JSON.stringify(state.cycle.pendingQuestion)
        )
          throw new Error('挂起状态或工作区已变化，请重新核对。')
        if (question) {
          if (!row(cycle.pendingQuestion).prompt || !state.answer.trim()) throw new Error('请填写业务答复。')
          body = { action: 'answer_question', requestId, version: item.version, answer: state.answer.trim() }
        } else {
          if (
            cycle.suspendedCategory !== 'budget_exhausted' ||
            !Number.isInteger(state.rounds) ||
            state.rounds < 1 ||
            state.rounds > 24
          )
            throw new Error('请核对要增加的轮数。其他挂起原因请在工作台处理。')
          body = {
            action: 'revise_and_resume',
            requestId,
            version: item.version,
            additionalRounds: state.rounds,
          }
        }
      }
      const att = question
        ? undefined
        : await hooks.verify(host, issue ? '签发交付授权' : '增加轮次并恢复', [
            issue ? project : '增加 ' + state.rounds + ' 轮',
          ])
      if (att === null || (question && !(await hooks.unlock(host, '提交业务答复并恢复')))) return
      guard()
      if (question && Number(h.l2WindowExpiresAt) <= Date.now()) throw new Error('授权窗口已结束，请重新核验。')
      sent = true
      state.verified = false
      const res = await client.request<Row>({
        method: 'POST',
        path: base + (issue ? '/convert' : '/resolve'),
        body,
        requestId,
        verifyLevel: question ? 'L2' : 'L3',
        verifyMethod: question ? 'biometric_l2_window' : 'biometric_l3_single',
        verifyAttestationId: att,
      })
      guard()
      if (res.status >= 400) throw new Error(errorText(res.body, '请刷新核对办理结果。'))
      const updated = row(res.body)
      if (issue) {
        if (updated.id !== id || updated.status !== 'converted' || !str(updated.convertedMandateId))
          throw new Error('请核对原授权记录。')
        state.draft = updated
        state.notice = '已签发 · ' + updated.convertedMandateId
      } else {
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
